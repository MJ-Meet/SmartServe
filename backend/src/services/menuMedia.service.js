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
  const { data, error } = await supabase.storage
    .from(MENU_IMAGES_BUCKET)
    .createSignedUrl(objectPath, SIGNED_URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    return null;
  }
  return data.signedUrl;
};

const safeMarkCleanupState = async (supabase, params) => {
  try {
    await supabase.rpc('mark_menu_item_media_cleanup_state', params);
  } catch {
    // Best-effort cleanup status update
  }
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

  return {
    itemId: data.itemId,
    itemVersion: data.itemVersion,
  };
};
