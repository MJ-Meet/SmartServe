import { AppError } from '../utils/AppError.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9()\-\s.]{5,30}$/;

export const SUPPORTED_CURRENCIES = Object.freeze([
  'INR',
  'USD',
  'EUR',
  'GBP',
  'AED',
  'SGD',
  'AUD',
  'CAD',
  'SAR',
  'MYR',
  'THB',
  'JPY',
]);

const SUPPORTED_CURRENCY_SET = new Set(SUPPORTED_CURRENCIES);

export const validateOnboardingRequestId = (rawRequestId) => {
  const cleaned = typeof rawRequestId === 'string' ? rawRequestId.trim().toLowerCase() : '';
  if (!cleaned || !UUID_REGEX.test(cleaned)) {
    throw new AppError('A valid UUID requestId is required', 400, 'INVALID_REQUEST_ID');
  }
  return cleaned;
};

export const normalizeSlugInput = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');

const trimOptional = (value) => {
  if (value === undefined || value === null) return null;
  const cleaned = String(value).trim();
  return cleaned.length > 0 ? cleaned : null;
};

const isValidIanaTimezone = (tz) => {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/**
 * Validates and normalizes the POST /api/restaurants/onboard payload and
 * client-generated UUID idempotency identifier.
 *
 * Accepts requestId either in `body.requestId` or via the `Idempotency-Key`
 * header (if both are supplied, they must match).
 */
export const validateOnboardingPayload = (body, headers = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }

  const fieldErrors = {};

  const bodyRequestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  const headerRaw = headers['idempotency-key'] ?? headers['Idempotency-Key'] ?? '';
  const headerRequestId = typeof headerRaw === 'string' ? headerRaw.trim() : '';

  if (bodyRequestId && headerRequestId && bodyRequestId.toLowerCase() !== headerRequestId.toLowerCase()) {
    fieldErrors.requestId = 'Idempotency-Key header and body requestId must match';
  }

  const requestId = (bodyRequestId || headerRequestId).toLowerCase();
  if (!requestId || !UUID_REGEX.test(requestId)) {
    fieldErrors.requestId = 'A valid UUID requestId is required for idempotent onboarding';
  }

  const ownerFullName = String(body.ownerFullName ?? '').trim();
  if (ownerFullName.length < 2 || ownerFullName.length > 120) {
    fieldErrors.ownerFullName = 'Owner full name must be between 2 and 120 characters';
  }

  const ownerPhone = trimOptional(body.ownerPhone);
  if (ownerPhone && !PHONE_REGEX.test(ownerPhone)) {
    fieldErrors.ownerPhone = 'Enter a valid international phone number (5 to 30 characters)';
  }

  const restaurantName = String(body.restaurantName ?? '').trim();
  if (restaurantName.length < 2 || restaurantName.length > 120) {
    fieldErrors.restaurantName = 'Restaurant name must be between 2 and 120 characters';
  }

  const slug = normalizeSlugInput(body.slug);
  if (slug.length < 3 || slug.length > 63 || !SLUG_REGEX.test(slug)) {
    fieldErrors.slug =
      'Slug must be 3 to 63 lowercase letters, numbers, and single hyphens (no leading or trailing hyphens)';
  }

  const description = trimOptional(body.description);
  if (description && description.length > 500) {
    fieldErrors.description = 'Description cannot exceed 500 characters';
  }

  const rawContactEmail = trimOptional(body.contactEmail);
  const contactEmail = rawContactEmail ? rawContactEmail.toLowerCase() : null;
  if (contactEmail && (contactEmail.length > 254 || !EMAIL_REGEX.test(contactEmail))) {
    fieldErrors.contactEmail = 'Enter a valid business email address';
  }

  const contactPhone = trimOptional(body.contactPhone);
  if (contactPhone && !PHONE_REGEX.test(contactPhone)) {
    fieldErrors.contactPhone = 'Enter a valid business phone number (5 to 30 characters)';
  }

  const rawAddress =
    body.address && typeof body.address === 'object' && !Array.isArray(body.address)
      ? body.address
      : {};

  const addressLine1 = trimOptional(rawAddress.line1 ?? body.addressLine1);
  if (addressLine1 && addressLine1.length > 200) {
    fieldErrors.addressLine1 = 'Street address cannot exceed 200 characters';
  }

  const addressCity = trimOptional(rawAddress.city ?? body.addressCity);
  if (addressCity && addressCity.length > 100) {
    fieldErrors.addressCity = 'City cannot exceed 100 characters';
  }

  const addressState = trimOptional(rawAddress.state ?? body.addressState);
  if (addressState && addressState.length > 100) {
    fieldErrors.addressState = 'State or region cannot exceed 100 characters';
  }

  const addressPostalCode = trimOptional(rawAddress.postalCode ?? body.addressPostalCode);
  if (addressPostalCode && addressPostalCode.length > 24) {
    fieldErrors.addressPostalCode = 'Postal code cannot exceed 24 characters';
  }

  const addressCountry = trimOptional(rawAddress.country ?? body.addressCountry);
  if (addressCountry && addressCountry.length > 100) {
    fieldErrors.addressCountry = 'Country cannot exceed 100 characters';
  }

  const currency = (trimOptional(body.currency) || 'INR').toUpperCase();
  if (!SUPPORTED_CURRENCY_SET.has(currency)) {
    fieldErrors.currency = `Currency must be one of SmartServe supported ISO 4217 codes (${SUPPORTED_CURRENCIES.join(', ')})`;
  }

  const timezone = trimOptional(body.timezone) || 'Asia/Kolkata';
  if (!isValidIanaTimezone(timezone)) {
    fieldErrors.timezone = 'Select a valid IANA timezone (e.g., Asia/Kolkata, America/New_York)';
  }

  let taxRatePercent = 0;
  if (body.taxRatePercent !== undefined && body.taxRatePercent !== null && body.taxRatePercent !== '') {
    const parsedTax = Number(body.taxRatePercent);
    if (!Number.isFinite(parsedTax) || parsedTax < 0 || parsedTax > 100) {
      fieldErrors.taxRatePercent = 'Tax rate must be a number between 0 and 100';
    } else {
      taxRatePercent = Math.round(parsedTax * 100) / 100;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new AppError(
      'Please review the highlighted onboarding fields and try again',
      400,
      'VALIDATION_ERROR',
      { fields: fieldErrors }
    );
  }

  return {
    requestId,
    ownerFullName,
    ownerPhone,
    restaurantName,
    slug,
    description,
    contactEmail,
    contactPhone,
    addressLine1,
    addressCity,
    addressState,
    addressPostalCode,
    addressCountry,
    currency,
    timezone,
    taxRatePercent,
  };
};
