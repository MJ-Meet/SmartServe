const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9()\-\s.]{5,30}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

export const PENDING_ONBOARDING_STORAGE_KEY = 'smartserve_pending_onboarding_request';

export const SUBMISSION_STATES = Object.freeze({
  IDLE: 'idle',
  SUBMITTING: 'submitting',
  UNCERTAIN: 'uncertain',
  CONFIRMED_SUCCESS: 'confirmed_success',
  CONFIRMED_REJECTED: 'confirmed_rejected',
});

export const CURRENCY_OPTIONS = Object.freeze([
  { code: 'INR', label: 'INR — Indian Rupee (₹)' },
  { code: 'USD', label: 'USD — US Dollar ($)' },
  { code: 'EUR', label: 'EUR — Euro (€)' },
  { code: 'GBP', label: 'GBP — British Pound (£)' },
  { code: 'AED', label: 'AED — UAE Dirham' },
  { code: 'SGD', label: 'SGD — Singapore Dollar' },
  { code: 'AUD', label: 'AUD — Australian Dollar' },
  { code: 'CAD', label: 'CAD — Canadian Dollar' },
  { code: 'SAR', label: 'SAR — Saudi Riyal' },
  { code: 'MYR', label: 'MYR — Malaysian Ringgit' },
  { code: 'THB', label: 'THB — Thai Baht' },
  { code: 'JPY', label: 'JPY — Japanese Yen' },
]);

export const SUPPORTED_CURRENCIES = Object.freeze(CURRENCY_OPTIONS.map((c) => c.code));
const SUPPORTED_CURRENCY_SET = new Set(SUPPORTED_CURRENCIES);

export const TIMEZONE_OPTIONS = Object.freeze([
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+05:30)' },
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+08:00)' },
  { value: 'Asia/Bangkok', label: 'Asia/Bangkok (ICT, UTC+07:00)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (JST, UTC+09:00)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'Europe/Paris', label: 'Europe/Paris (CET/CEST)' },
  { value: 'America/New_York', label: 'America/New_York (ET)' },
  { value: 'America/Chicago', label: 'America/Chicago (CT)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney (AEST/AEDT)' },
]);

export const COUNTRY_SUGGESTIONS = Object.freeze([
  'India',
  'United States',
  'United Kingdom',
  'United Arab Emirates',
  'Singapore',
  'Australia',
  'Canada',
  'Germany',
  'France',
  'Malaysia',
  'Thailand',
  'Japan',
]);

export const DEFAULT_ONBOARDING_VALUES = Object.freeze({
  ownerFullName: '',
  ownerPhone: '',
  restaurantName: '',
  slug: '',
  description: '',
  contactEmail: '',
  contactPhone: '',
  addressLine1: '',
  addressCity: '',
  addressState: '',
  addressPostalCode: '',
  addressCountry: 'India',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  taxRatePercent: '0',
});

export const generateSlugFromName = (name) =>
  String(name ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);

export const normalizeSlugInput = (raw) =>
  String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');

const trimOpt = (v) => {
  const s = String(v ?? '').trim();
  return s.length > 0 ? s : null;
};

export const isValidIanaTimezone = (tz) => {
  if (typeof tz !== 'string' || tz.trim().length === 0 || tz.trim().length > 64) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
};

export const buildNormalizedOnboardingRequest = (values) => {
  const parsedTax =
    values.taxRatePercent === '' || values.taxRatePercent === null || values.taxRatePercent === undefined
      ? 0
      : Number(values.taxRatePercent);
  const roundedTax = Number.isFinite(parsedTax) ? Math.round(parsedTax * 100) / 100 : 0;

  return {
    ownerFullName: String(values.ownerFullName ?? '').trim(),
    ownerPhone: trimOpt(values.ownerPhone),
    restaurantName: String(values.restaurantName ?? '').trim(),
    slug: normalizeSlugInput(values.slug),
    description: trimOpt(values.description),
    contactEmail: trimOpt(values.contactEmail)?.toLowerCase() || null,
    contactPhone: trimOpt(values.contactPhone),
    address: {
      line1: trimOpt(values.addressLine1),
      city: trimOpt(values.addressCity),
      state: trimOpt(values.addressState),
      postalCode: trimOpt(values.addressPostalCode),
      country: trimOpt(values.addressCountry),
    },
    currency: (trimOpt(values.currency) || 'INR').toUpperCase(),
    timezone: trimOpt(values.timezone) || 'Asia/Kolkata',
    taxRatePercent: roundedTax,
  };
};

// Pure-JS RFC 6234 SHA-256 fallback used ONLY when Web Crypto `crypto.subtle` is unavailable.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const sha256HexFallback = (bytes) => {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
};

const serializeCanonicalOnboardingPayload = (normalizedPayload) =>
  JSON.stringify({
    address_city: normalizedPayload.address?.city ?? null,
    address_country: normalizedPayload.address?.country ?? null,
    address_line1: normalizedPayload.address?.line1 ?? null,
    address_postal_code: normalizedPayload.address?.postalCode ?? null,
    address_state: normalizedPayload.address?.state ?? null,
    contact_email: normalizedPayload.contactEmail ?? null,
    contact_phone: normalizedPayload.contactPhone ?? null,
    currency: normalizedPayload.currency ?? 'INR',
    description: normalizedPayload.description ?? null,
    full_name: normalizedPayload.ownerFullName ?? '',
    phone: normalizedPayload.ownerPhone ?? null,
    restaurant_name: normalizedPayload.restaurantName ?? '',
    slug: normalizedPayload.slug ?? '',
    tax_rate_percent: Number(normalizedPayload.taxRatePercent ?? 0).toFixed(2),
    timezone: normalizedPayload.timezone ?? 'Asia/Kolkata',
  });

/**
 * Computes a deterministic 64-char lowercase hex SHA-256 digest of the
 * canonically normalized onboarding payload so NO raw personal or restaurant
 * fields are persisted in sessionStorage.
 *
 * Note: A deterministic hash is an equality/integrity fingerprint, NOT
 * cryptographic anonymization against offline guessing.
 */
export const computePayloadFingerprint = async (normalizedPayload) => {
  const canonical = serializeCanonicalOnboardingPayload(normalizedPayload);
  const bytes = new TextEncoder().encode(canonical);

  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  return sha256HexFallback(bytes);
};

export const isSha256HexDigest = (value) =>
  typeof value === 'string' && SHA256_HEX_REGEX.test(value);

export const validateStep1 = (values) => {
  const errors = {};
  const ownerFullName = String(values.ownerFullName ?? '').trim();
  if (ownerFullName.length < 2) {
    errors.ownerFullName = 'Enter the owner full name (at least 2 characters).';
  } else if (ownerFullName.length > 120) {
    errors.ownerFullName = 'Owner full name cannot exceed 120 characters.';
  }

  const ownerPhone = trimOpt(values.ownerPhone);
  if (ownerPhone && !PHONE_REGEX.test(ownerPhone)) {
    errors.ownerPhone = 'Enter a valid phone number (5 to 30 digits/symbols, e.g. +91 98765 43210).';
  }

  const restaurantName = String(values.restaurantName ?? '').trim();
  if (restaurantName.length < 2) {
    errors.restaurantName = 'Enter your restaurant name (at least 2 characters).';
  } else if (restaurantName.length > 120) {
    errors.restaurantName = 'Restaurant name cannot exceed 120 characters.';
  }

  const slug = normalizeSlugInput(values.slug);
  if (slug.length < 3 || slug.length > 63 || !SLUG_REGEX.test(slug)) {
    errors.slug =
      'Use 3 to 63 lowercase letters, numbers, and single hyphens (e.g., saffron-hearth).';
  }

  const description = trimOpt(values.description);
  if (description && description.length > 500) {
    errors.description = 'Description must be 500 characters or fewer.';
  }

  return errors;
};

export const validateStep2 = (values) => {
  const errors = {};
  const contactEmail = trimOpt(values.contactEmail);
  if (contactEmail && (contactEmail.length > 254 || !EMAIL_REGEX.test(contactEmail))) {
    errors.contactEmail = 'Enter a valid business email address.';
  }

  const contactPhone = trimOpt(values.contactPhone);
  if (contactPhone && !PHONE_REGEX.test(contactPhone)) {
    errors.contactPhone = 'Enter a valid business phone number (5 to 30 characters).';
  }

  if (String(values.addressLine1 ?? '').trim().length > 200) {
    errors.addressLine1 = 'Street address cannot exceed 200 characters.';
  }
  if (String(values.addressCity ?? '').trim().length > 100) {
    errors.addressCity = 'City cannot exceed 100 characters.';
  }
  if (String(values.addressState ?? '').trim().length > 100) {
    errors.addressState = 'State or region cannot exceed 100 characters.';
  }
  if (String(values.addressPostalCode ?? '').trim().length > 24) {
    errors.addressPostalCode = 'Postal code cannot exceed 24 characters.';
  }
  if (String(values.addressCountry ?? '').trim().length > 100) {
    errors.addressCountry = 'Country cannot exceed 100 characters.';
  }

  return errors;
};

export const validateStep3 = (values) => {
  const errors = {};
  const currency = (trimOpt(values.currency) || '').toUpperCase();
  if (!SUPPORTED_CURRENCY_SET.has(currency)) {
    errors.currency = `Select a supported ISO 4217 currency (${SUPPORTED_CURRENCIES.join(', ')}).`;
  }

  const timezone = trimOpt(values.timezone) || '';
  if (!isValidIanaTimezone(timezone)) {
    errors.timezone = 'Select a valid IANA timezone (e.g., Asia/Kolkata, Europe/London).';
  }

  if (values.taxRatePercent !== '' && values.taxRatePercent !== null && values.taxRatePercent !== undefined) {
    const num = Number(values.taxRatePercent);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      errors.taxRatePercent = 'Tax rate must be a number between 0 and 100.';
    }
  }

  return errors;
};

export const validateAllOnboardingSteps = (values) => ({
  ...validateStep1(values),
  ...validateStep2(values),
  ...validateStep3(values),
});

export const generateIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

/**
 * Reads account-scoped pending idempotency metadata from sessionStorage.
 *
 * Security & recovery rules:
 *  - Stores ONLY `{ userId, requestId, payloadFingerprint (SHA-256 hex or null),
 *    state, createdRestaurantId, legacyMigrated }` — NEVER raw PII.
 *  - Legacy records containing raw JSON payloads are immediately scrubbed and
 *    converted into an `uncertain` record preserving `requestId` so the user
 *    is warned and can reconcile via server status lookup rather than silently
 *    losing track of an unresolved submission.
 *  - Restored `submitting` records (after reload/interruption) are automatically
 *    promoted to `uncertain` because the server may have committed.
 *  - Records belonging to a different user are immediately cleared.
 */
export const readPendingOnboardingState = (expectedUserId) => {
  if (!expectedUserId) return null;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(PENDING_ONBOARDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);

    if (
      !parsed ||
      parsed.userId !== expectedUserId ||
      typeof parsed.requestId !== 'string' ||
      !UUID_REGEX.test(parsed.requestId)
    ) {
      window.sessionStorage.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
      return null;
    }

    // Detect legacy raw-JSON fingerprint format -> scrub PII immediately while preserving requestId
    const hasValidDigest = isSha256HexDigest(parsed.payloadFingerprint);
    const hadLegacyRawPayload =
      typeof parsed.payloadFingerprint === 'string' &&
      parsed.payloadFingerprint.length > 0 &&
      !hasValidDigest;

    // Any interrupted in-progress submission (`submitting`) or legacy record becomes `uncertain`
    let restoredState = parsed.state;
    if (!Object.values(SUBMISSION_STATES).includes(restoredState)) {
      restoredState = SUBMISSION_STATES.UNCERTAIN;
    } else if (restoredState === SUBMISSION_STATES.SUBMITTING) {
      restoredState = SUBMISSION_STATES.UNCERTAIN;
    }

    const sanitized = {
      userId: parsed.userId,
      requestId: parsed.requestId.toLowerCase(),
      payloadFingerprint: hasValidDigest ? parsed.payloadFingerprint : null,
      state: hadLegacyRawPayload ? SUBMISSION_STATES.UNCERTAIN : restoredState,
      createdRestaurantId:
        typeof parsed.createdRestaurantId === 'string' && UUID_REGEX.test(parsed.createdRestaurantId)
          ? parsed.createdRestaurantId
          : null,
      legacyMigrated: Boolean(parsed.legacyMigrated || hadLegacyRawPayload),
    };

    if (hadLegacyRawPayload || restoredState !== parsed.state) {
      window.sessionStorage.setItem(PENDING_ONBOARDING_STORAGE_KEY, JSON.stringify(sanitized));
    }

    return sanitized;
  } catch {
    try {
      window?.sessionStorage?.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
    } catch {
      // Ignore
    }
    return null;
  }
};

export const writePendingOnboardingState = (state) => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (!state) {
      window.sessionStorage.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
      return;
    }
    const fingerprint = isSha256HexDigest(state.payloadFingerprint)
      ? state.payloadFingerprint
      : null;

    window.sessionStorage.setItem(
      PENDING_ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        userId: state.userId,
        requestId: String(state.requestId || '').toLowerCase(),
        payloadFingerprint: fingerprint,
        state: Object.values(SUBMISSION_STATES).includes(state.state)
          ? state.state
          : SUBMISSION_STATES.UNCERTAIN,
        createdRestaurantId: state.createdRestaurantId || null,
        legacyMigrated: Boolean(state.legacyMigrated),
      })
    );
  } catch {
    // Ignore storage unavailability
  }
};

/**
 * Clears pending onboarding storage ONLY when it belongs to the specified
 * account (and optionally requestId), preventing stale async handlers from
 * wiping another user's or a newer request's pending state.
 */
export const clearPendingOnboardingState = (expectedUserId = null, expectedRequestId = null) => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (!expectedUserId && !expectedRequestId) {
      window.sessionStorage.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
      return;
    }
    const raw = window.sessionStorage.getItem(PENDING_ONBOARDING_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (expectedUserId && parsed?.userId !== expectedUserId) {
      return;
    }
    if (
      expectedRequestId &&
      String(parsed?.requestId || '').toLowerCase() !== String(expectedRequestId).toLowerCase()
    ) {
      return;
    }
    window.sessionStorage.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
  } catch {
    // Ignore
  }
};

export const formatRetryAfterDuration = (seconds) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'a moment';
  if (seconds < 60) return `${Math.ceil(seconds)} seconds`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const hours = Math.ceil(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
};
