const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9()\-\s.]{5,30}$/;
const CURRENCY_REGEX = /^[A-Z]{3}$/;

export const PENDING_ONBOARDING_STORAGE_KEY = 'smartserve_pending_onboarding_request';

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

export const computePayloadFingerprint = (normalizedPayload) =>
  JSON.stringify({
    address: normalizedPayload.address,
    contactEmail: normalizedPayload.contactEmail,
    contactPhone: normalizedPayload.contactPhone,
    currency: normalizedPayload.currency,
    description: normalizedPayload.description,
    ownerFullName: normalizedPayload.ownerFullName,
    ownerPhone: normalizedPayload.ownerPhone,
    restaurantName: normalizedPayload.restaurantName,
    slug: normalizedPayload.slug,
    taxRatePercent: Number(normalizedPayload.taxRatePercent ?? 0).toFixed(2),
    timezone: normalizedPayload.timezone,
  });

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
  if (!CURRENCY_REGEX.test(currency)) {
    errors.currency = 'Select or enter a valid 3-letter ISO currency code (e.g., INR, USD).';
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
  // RFC 4122 v4 fallback for environments without crypto.randomUUID
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

/**
 * Reads account-scoped pending idempotency metadata from sessionStorage.
 * Stores ONLY `{ userId, requestId, payloadFingerprint, uncertainOutcome }` —
 * never stores personal details or long-lived form data.
 */
export const readPendingOnboardingState = (expectedUserId) => {
  if (!expectedUserId) return null;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(PENDING_ONBOARDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.userId === expectedUserId &&
      typeof parsed.requestId === 'string' &&
      typeof parsed.payloadFingerprint === 'string'
    ) {
      return {
        userId: parsed.userId,
        requestId: parsed.requestId,
        payloadFingerprint: parsed.payloadFingerprint,
        uncertainOutcome: Boolean(parsed.uncertainOutcome),
      };
    }
    // Mismatched user identity -> clear immediately
    window.sessionStorage.removeItem(PENDING_ONBOARDING_STORAGE_KEY);
    return null;
  } catch {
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
    window.sessionStorage.setItem(
      PENDING_ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        userId: state.userId,
        requestId: state.requestId,
        payloadFingerprint: state.payloadFingerprint,
        uncertainOutcome: Boolean(state.uncertainOutcome),
      })
    );
  } catch {
    // Ignore storage unavailability
  }
};

export const clearPendingOnboardingState = () => {
  writePendingOnboardingState(null);
};

export const formatRetryAfterDuration = (seconds) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'a moment';
  if (seconds < 60) return `${Math.ceil(seconds)} seconds`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const hours = Math.ceil(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
};
