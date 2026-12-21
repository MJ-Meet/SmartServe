import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createMediaPublisherClient } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';

export const MENU_IMAGES_BUCKET = 'menu-images';
export const MAX_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_DECODED_DIMENSION = 4096;
export const MAX_DECODED_PIXELS = 16_000_000;
export const OUTPUT_MAX_WIDTH = 1200;
export const OUTPUT_MAX_HEIGHT = 900;
export const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes
export const SIGNED_URL_BATCH_CHUNK_SIZE = 100;
export const ABANDONED_MEDIA_CLEANUP_BATCH_LIMIT = 25;
export const OPPORTUNISTIC_CLEANUP_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes

const lastOpportunisticCleanupByRestaurant = new Map();

const ALLOWED_SIGNATURES = [
  {
    type: 'jpeg',
    check: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  {
    type: 'png',
    check: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a,
  },
  {
    type: 'webp',
    check: (buf) =>
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP',
  },
];

const detectImageSignature = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return null;
  }
  const headText = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.includes('<script')) {
    return null;
  }
  const match = ALLOWED_SIGNATURES.find((sig) => sig.check(buffer));
  return match ? match.type : null;
};

/**
 * Validates raw file magic bytes, decodes with sharp (pixel-bomb protected),
 * strips all EXIF/GPS metadata, normalizes orientation, resizes proportionally,
 * and encodes a compact WebP buffer.
 */
export const validateAndOptimizeMenuImage = async (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('An image file is required.', 400, 'INVALID_IMAGE');
  }
  if (buffer.length > MAX_SOURCE_IMAGE_BYTES) {
    throw new AppError('Image exceeds the 5 MB maximum upload size.', 413, 'IMAGE_TOO_LARGE');
  }

  const signature = detectImageSignature(buffer);
  if (!signature) {
    throw new AppError(
      'Unsupported image format. Only JPEG, PNG, and WebP raster images are permitted.',
      400,
      'UNSUPPORTED_IMAGE_FORMAT'
    );
  }

  let metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: MAX_DECODED_PIXELS }).metadata();
  } catch {
    throw new AppError('The uploaded file is corrupted or not a valid image.', 400, 'MALFORMED_IMAGE');
  }

  if (
    !metadata ||
    !['jpeg', 'png', 'webp'].includes(metadata.format) ||
    !Number.isInteger(metadata.width) ||
    !Number.isInteger(metadata.height) ||
    metadata.width < 1 ||
    metadata.height < 1 ||
    metadata.width > MAX_DECODED_DIMENSION ||
    metadata.height > MAX_DECODED_DIMENSION
  ) {
    throw new AppError(
      `Image dimensions must be valid and at most ${MAX_DECODED_DIMENSION}x${MAX_DECODED_DIMENSION}px.`,
      400,
      'INVALID_IMAGE_DIMENSIONS'
    );
  }

  try {
    const { data, info } = await sharp(buffer, { limitInputPixels: MAX_DECODED_PIXELS })
      .rotate() // Apply EXIF orientation and drop all EXIF/GPS metadata by default
      .resize(OUTPUT_MAX_WIDTH, OUTPUT_MAX_HEIGHT, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });

    if (!data || data.length === 0 || data.length > MAX_SOURCE_IMAGE_BYTES) {
      throw new AppError('Processed image exceeds allowed limits.', 400, 'IMAGE_TOO_LARGE');
    }

    return {
      buffer: data,
      byteSize: data.length,
      width: info.width,
      height: info.height,
      mimeType: 'image/webp',
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('Unable to decode and optimize the uploaded image.', 400, 'MALFORMED_IMAGE');
  }
};

export const createSignedMenuImageUrl = async (supabase, objectPath) => {
  if (!objectPath) return null;
  try {
    const { data, error } = await supabase.storage
      .from(MENU_IMAGES_BUCKET)
      .createSignedUrl(objectPath, SIGNED_URL_TTL_SECONDS);

    if (error || !data?.signedUrl) {
      return null;
    }
    return data.signedUrl;
  } catch {
    return null;
  }
};

/**
 * Generates short-lived (300s) signed URLs for verified guest QR menu responses.
 * Strictly requires a non-empty restaurantId and refuses any path outside
 * `<restaurantId>/...`. Called ONLY after Express validates the guest QR/session
 * token and PostgreSQL returns active, visible, attached dish image paths.
 */
export const createGuestMenuImageUrls = async (objectPaths, { restaurantId } = {}) => {
  if (typeof restaurantId !== 'string' || !restaurantId.trim()) {
    return new Map();
  }
  if (!Array.isArray(objectPaths) || objectPaths.length === 0) {
    return new Map();
  }
  try {
    const publisher = createMediaPublisherClient();
    return await createSignedMenuImageUrls(publisher, objectPaths, {
      restaurantId: restaurantId.trim(),
    });
  } catch {
    return new Map();
  }
};

/**
 * Generates short-lived (300s) private signed URLs in batches via Supabase Storage's
 * `createSignedUrls(paths, expiresIn)` API using the caller's user-scoped client.
 *
 * Guarantees:
 *  - Filters paths to `<restaurantId>/...` when restaurantId is provided (zero cross-tenant signing).
 *  - Deduplicates paths and chunks large menus cleanly (default 100 paths per batch).
 *  - Handles empty lists, missing objects, partial errors, and Storage outages safely without throwing.
 */
export const createSignedMenuImageUrls = async (
  supabase,
  objectPaths,
  { restaurantId = null, chunkSize = SIGNED_URL_BATCH_CHUNK_SIZE } = {}
) => {
  const signedMap = new Map();
  if (!supabase?.storage || !Array.isArray(objectPaths) || objectPaths.length === 0) {
    return signedMap;
  }

  const requiredPrefix =
    typeof restaurantId === 'string' && restaurantId.trim().length > 0
      ? `${restaurantId.trim()}/`
      : null;

  const uniquePaths = [];
  const seen = new Set();
  for (const rawPath of objectPaths) {
    if (typeof rawPath !== 'string') continue;
    const trimmed = rawPath.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (requiredPrefix && !trimmed.startsWith(requiredPrefix)) continue;
    seen.add(trimmed);
    uniquePaths.push(trimmed);
  }

  if (uniquePaths.length === 0) {
    return signedMap;
  }

  const safeChunkSize =
    Number.isInteger(chunkSize) && chunkSize >= 1 ? Math.min(chunkSize, 500) : SIGNED_URL_BATCH_CHUNK_SIZE;
  const bucket = supabase.storage.from(MENU_IMAGES_BUCKET);

  for (let i = 0; i < uniquePaths.length; i += safeChunkSize) {
    const chunk = uniquePaths.slice(i, i + safeChunkSize);
    try {
      if (typeof bucket.createSignedUrls === 'function') {
        const { data, error } = await bucket.createSignedUrls(chunk, SIGNED_URL_TTL_SECONDS);
        if (error || !Array.isArray(data)) {
          continue;
        }
        for (const entry of data) {
          if (
            entry &&
            typeof entry.path === 'string' &&
            typeof entry.signedUrl === 'string' &&
            entry.signedUrl.length > 0 &&
            !entry.error
          ) {
            signedMap.set(entry.path, entry.signedUrl);
          }
        }
      } else {
        // Fallback for minimal mock storage clients that only implement createSignedUrl
        await Promise.all(
          chunk.map(async (objectPath) => {
            const url = await createSignedMenuImageUrl(supabase, objectPath);
            if (url) signedMap.set(objectPath, url);
          })
        );
      }
    } catch {
      // Preserve partial batch results; failed chunks resolve to null URLs safely
    }
  }

  return signedMap;
};

const safeMarkCleanupState = async (supabase, params) => {
  try {
    const { error } = await supabase.rpc('mark_menu_item_media_cleanup_state', params);
    return !error;
  } catch {
    return false;
  }
};

/**
 * Safely and idempotently cleans up abandoned media reservations and failed/pending
 * deletions for a single restaurant using the isolated server-side publisher client.
 *
 * Strict safety invariants:
 *  - Scoped strictly to `restaurantId` (both in SQL predicate and `<restaurantId>/` path check).
 *  - NEVER deletes `'attached'`, `'uploaded'`, or unexpired active `'reserved'` rows.
 *  - Only marks `'deleted'` after Storage removal succeeds and `mark_menu_item_media_cleanup_state`
 *    confirms physical absence in `storage.objects` and recomputes storage quotas.
 *  - Transient Storage failures keep rows in `'failed'` state for safe future retries.
 */
export const cleanupAbandonedRestaurantMedia = async ({
  restaurantId,
  maxBatch = ABANDONED_MEDIA_CLEANUP_BATCH_LIMIT,
  mediaPublisherClient = null,
  nowIso = null,
} = {}) => {
  if (typeof restaurantId !== 'string' || restaurantId.trim().length === 0) {
    throw new AppError('A valid restaurantId is required for abandoned media cleanup.', 400, 'VALIDATION_ERROR');
  }

  const cleanRestId = restaurantId.trim();
  const safeLimit = Number.isInteger(maxBatch) && maxBatch >= 1 ? Math.min(maxBatch, 100) : ABANDONED_MEDIA_CLEANUP_BATCH_LIMIT;
  const cutoffIso = nowIso || new Date().toISOString();
  const cutoffMs = Date.parse(cutoffIso);
  const publisher = mediaPublisherClient || createMediaPublisherClient();

  const { data: candidates, error: queryErr } = await publisher
    .from('menu_item_media')
    .select('id, restaurant_id, object_path, status, expires_at')
    .eq('restaurant_id', cleanRestId)
    .or(`status.in.(expired,deletion_pending,failed),and(status.eq.reserved,expires_at.lte.${cutoffIso})`)
    .order('updated_at', { ascending: true })
    .limit(safeLimit);

  if (queryErr) {
    throw queryErr;
  }

  const rows = Array.isArray(candidates) ? candidates : [];
  const summary = {
    scannedCount: rows.length,
    deletedCount: 0,
    failedCount: 0,
    skippedCount: 0,
  };

  for (const row of rows) {
    const isTerminalEligibleStatus =
      row?.status === 'expired' || row?.status === 'deletion_pending' || row?.status === 'failed';
    const isExpiredReservation =
      row?.status === 'reserved' &&
      row?.expires_at &&
      Number.isFinite(Date.parse(row.expires_at)) &&
      Date.parse(row.expires_at) <= cutoffMs;

    if (
      !row?.id ||
      row.restaurant_id !== cleanRestId ||
      typeof row.object_path !== 'string' ||
      !row.object_path.startsWith(`${cleanRestId}/`) ||
      (!isTerminalEligibleStatus && !isExpiredReservation)
    ) {
      summary.skippedCount += 1;
      continue;
    }

    let removeErr = null;
    try {
      const removeRes = await publisher.storage.from(MENU_IMAGES_BUCKET).remove([row.object_path]);
      removeErr = removeRes?.error || null;
    } catch (err) {
      removeErr = err;
    }

    if (removeErr) {
      await safeMarkCleanupState(publisher, {
        p_restaurant_id: cleanRestId,
        p_media_id: row.id,
        p_new_status: 'failed',
        p_failure_reason: removeErr?.message || 'Abandoned media storage removal failed',
      });
      summary.failedCount += 1;
      continue;
    }

    const markedDeleted = await safeMarkCleanupState(publisher, {
      p_restaurant_id: cleanRestId,
      p_media_id: row.id,
      p_new_status: 'deleted',
      p_failure_reason: null,
    });

    if (markedDeleted) {
      summary.deletedCount += 1;
    } else {
      summary.failedCount += 1;
    }
  }

  return summary;
};

/**
 * Throttled, non-blocking per-restaurant abandoned media cleanup triggered after
 * authorized Owner/Manager media mutations (zero external scheduler or paid service).
 */
export const triggerOpportunisticAbandonedMediaCleanup = ({
  restaurantId,
  throttleMs = OPPORTUNISTIC_CLEANUP_THROTTLE_MS,
  nowMs = Date.now(),
} = {}) => {
  if (typeof restaurantId !== 'string' || restaurantId.trim().length === 0) return false;
  const cleanRestId = restaurantId.trim();
  const lastRun = lastOpportunisticCleanupByRestaurant.get(cleanRestId) || 0;
  if (nowMs - lastRun < throttleMs) {
    return false;
  }

  if (lastOpportunisticCleanupByRestaurant.size > 1000) {
    lastOpportunisticCleanupByRestaurant.clear();
  }
  lastOpportunisticCleanupByRestaurant.set(cleanRestId, nowMs);

  void cleanupAbandonedRestaurantMedia({
    restaurantId: cleanRestId,
    maxBatch: 10,
  }).catch(() => {
    // Non-blocking best-effort maintenance sweep
  });

  return true;
};

export const uploadAndAttachMenuItemImage = async ({
  supabase,
  actorUserId,
  restaurantId,
  itemId,
  fileBuffer,
  expectedItemVersion,
  mediaPublisherClient = null,
}) => {
  if (!Number.isInteger(expectedItemVersion) || expectedItemVersion < 1) {
    throw new AppError('A valid expected item version is required for image upload.', 400, 'INVALID_VERSION');
  }

  const optimized = await validateAndOptimizeMenuImage(fileBuffer);
  const publisher = mediaPublisherClient || createMediaPublisherClient();

  // 1. Reserve media row and enforce restaurant/user quotas via trusted publisher RPC
  const { data: reservation, error: reserveErr } = await publisher.rpc(
    'reserve_menu_item_media_upload',
    {
      p_restaurant_id: restaurantId,
      p_item_id: itemId,
      p_actor_user_id: actorUserId,
      p_byte_size: optimized.byteSize,
      p_width: optimized.width,
      p_height: optimized.height,
      p_content_sha256: optimized.sha256,
    }
  );
  if (reserveErr) throw reserveErr;

  const { mediaId, objectPath } = reservation;

  // 2. Upload sharp-sanitized WebP bytes via trusted server publisher only
  //    (direct authenticated client uploads to 'menu-images' are blocked by Storage RLS).
  const { error: uploadErr } = await publisher.storage
    .from(MENU_IMAGES_BUCKET)
    .upload(objectPath, optimized.buffer, {
      contentType: 'image/webp',
      cacheControl: '3600',
      upsert: false,
    });

  if (uploadErr) {
    await safeMarkCleanupState(publisher, {
      p_restaurant_id: restaurantId,
      p_media_id: mediaId,
      p_new_status: 'failed',
      p_failure_reason: uploadErr.message || 'Storage upload failed',
    });

    throw new AppError(
      'Failed to upload image to secure storage. Your existing menu item was not altered.',
      502,
      'STORAGE_UPLOAD_FAILED'
    );
  }

  // 2b. Read back the stored bytes from Storage and compare SHA-256 + byte length
  //     against optimized.sha256 before committing attachment. This verifies stored
  //     bytes at commit time (proving Storage returned identical bytes to what sharp
  //     produced) without ever leaving corrupted/unverified objects marked attached.
  const cleanupUnverifiedObject = async (failureReason) => {
    let removeOk = false;
    try {
      const { error: cleanupRemoveErr } = await publisher.storage
        .from(MENU_IMAGES_BUCKET)
        .remove([objectPath]);
      removeOk = !cleanupRemoveErr;
    } catch {
      removeOk = false;
    }

    await safeMarkCleanupState(publisher, {
      p_restaurant_id: restaurantId,
      p_media_id: mediaId,
      p_new_status: removeOk ? 'deleted' : 'failed',
      p_failure_reason: failureReason,
    });
  };

  let storedBuffer;
  try {
    const { data: downloadedBlob, error: downloadErr } = await publisher.storage
      .from(MENU_IMAGES_BUCKET)
      .download(objectPath);

    if (downloadErr || !downloadedBlob) {
      await cleanupUnverifiedObject(downloadErr?.message || 'Stored object read-back returned empty');
      throw new AppError(
        'Uploaded image could not be read back from storage for verification. Your existing menu item was not altered.',
        502,
        'STORAGE_VERIFICATION_FAILED'
      );
    }

    if (Buffer.isBuffer(downloadedBlob)) {
      storedBuffer = downloadedBlob;
    } else if (downloadedBlob instanceof Uint8Array) {
      storedBuffer = Buffer.from(downloadedBlob);
    } else if (typeof downloadedBlob.arrayBuffer === 'function') {
      storedBuffer = Buffer.from(await downloadedBlob.arrayBuffer());
    } else {
      throw new Error('Unsupported Storage download payload type');
    }
  } catch (readErr) {
    if (readErr instanceof AppError) throw readErr;
    await cleanupUnverifiedObject(readErr?.message || 'Stored object read-back failed');
    throw new AppError(
      'Uploaded image could not be verified after storage write. Your existing menu item was not altered.',
      502,
      'STORAGE_VERIFICATION_FAILED'
    );
  }

  const storedSha256 = createHash('sha256').update(storedBuffer).digest('hex');
  if (storedBuffer.length !== optimized.byteSize || storedSha256 !== optimized.sha256) {
    await cleanupUnverifiedObject(
      `Stored object digest mismatch (expected ${optimized.sha256}, got ${storedSha256})`
    );
    throw new AppError(
      'Stored image integrity check failed. Your existing menu item was not altered.',
      502,
      'STORAGE_INTEGRITY_MISMATCH'
    );
  }

  // 3. Atomically verify storage.objects metadata + p_verified_sha256, attach new media,
  //    and mark any previous primary image as deletion_pending
  let attachment;
  try {
    const { data: attachData, error: attachErr } = await publisher.rpc(
      'commit_menu_item_media_attachment',
      {
        p_restaurant_id: restaurantId,
        p_item_id: itemId,
        p_media_id: mediaId,
        p_actor_user_id: actorUserId,
        p_expected_item_version: expectedItemVersion,
        p_verified_sha256: storedSha256,
      }
    );
    if (attachErr) throw attachErr;
    attachment = attachData;
  } catch (err) {
    // Roll back uploaded orphan object safely if attachment fails (e.g., version conflict)
    await cleanupUnverifiedObject(err?.message || 'Attachment rejected after upload');
    throw err;
  }

  // 4. Best-effort cleanup of replaced obsolete Storage object (never breaks item state if delete fails)
  if (attachment.previousMediaId && attachment.previousObjectPath) {
    const { error: removePrevErr } = await publisher.storage
      .from(MENU_IMAGES_BUCKET)
      .remove([attachment.previousObjectPath]);
    await safeMarkCleanupState(publisher, {
      p_restaurant_id: restaurantId,
      p_media_id: attachment.previousMediaId,
      p_new_status: removePrevErr ? 'failed' : 'deleted',
      p_failure_reason: removePrevErr ? removePrevErr.message || 'Obsolete object removal failed' : null,
    });
  }

  // Sign URL using caller's user-scoped client under Storage RLS (status = 'attached' only)
  const signedUrl = await createSignedMenuImageUrl(supabase, objectPath);

  // Run throttled non-blocking abandoned media cleanup for this restaurant on real server runs
  if (!mediaPublisherClient) {
    triggerOpportunisticAbandonedMediaCleanup({ restaurantId });
  }

  return {
    itemId: attachment.itemId,
    itemVersion: attachment.itemVersion,
    media: {
      id: mediaId,
      objectPath,
      width: optimized.width,
      height: optimized.height,
      byteSize: optimized.byteSize,
      signedUrl,
      signedUrlTtlSeconds: SIGNED_URL_TTL_SECONDS,
    },
  };
};

export const removeMenuItemImage = async ({
  actorUserId,
  restaurantId,
  itemId,
  expectedItemVersion,
  mediaPublisherClient = null,
}) => {
  if (!Number.isInteger(expectedItemVersion) || expectedItemVersion < 1) {
    throw new AppError('A valid expected item version is required to remove an image.', 400, 'INVALID_VERSION');
  }

  const publisher = mediaPublisherClient || createMediaPublisherClient();
  const { data, error } = await publisher.rpc('detach_menu_item_media', {
    p_restaurant_id: restaurantId,
    p_item_id: itemId,
    p_actor_user_id: actorUserId,
    p_expected_item_version: expectedItemVersion,
  });
  if (error) throw error;

  if (data?.previousMediaId && data?.previousObjectPath) {
    const { error: removeErr } = await publisher.storage
      .from(MENU_IMAGES_BUCKET)
      .remove([data.previousObjectPath]);
    await safeMarkCleanupState(publisher, {
      p_restaurant_id: restaurantId,
      p_media_id: data.previousMediaId,
      p_new_status: removeErr ? 'failed' : 'deleted',
      p_failure_reason: removeErr ? removeErr.message || 'Image removal from storage failed' : null,
    });
  }

  if (!mediaPublisherClient) {
    triggerOpportunisticAbandonedMediaCleanup({ restaurantId });
  }

  return {
    itemId: data.itemId,
    itemVersion: data.itemVersion,
  };
};
