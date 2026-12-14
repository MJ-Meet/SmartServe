import {
  COUNTRY_SUGGESTIONS,
  CURRENCY_OPTIONS,
  SUPPORTED_CURRENCIES,
  TIMEZONE_OPTIONS,
  isValidIanaTimezone,
} from './onboardingValidation';

export { COUNTRY_SUGGESTIONS, CURRENCY_OPTIONS, SUPPORTED_CURRENCIES, TIMEZONE_OPTIONS, isValidIanaTimezone };

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9()\-\s.]{5,30}$/;
const SUPPORTED_CURRENCY_SET = new Set(SUPPORTED_CURRENCIES);

const trimOpt = (v) => {
  const s = String(v ?? '').trim();
  return s.length > 0 ? s : null;
};

export const restaurantToSettingsFormValues = (restaurant) => ({
  name: restaurant?.name ?? '',
  description: restaurant?.description ?? '',
  contactEmail: restaurant?.contactEmail ?? '',
  contactPhone: restaurant?.contactPhone ?? '',
  addressLine1: restaurant?.address?.line1 ?? '',
  addressCity: restaurant?.address?.city ?? restaurant?.city ?? '',
  addressState: restaurant?.address?.state ?? restaurant?.state ?? '',
  addressPostalCode: restaurant?.address?.postalCode ?? '',
  addressCountry: restaurant?.address?.country ?? restaurant?.country ?? '',
  currency: (restaurant?.currency || 'INR').toUpperCase(),
  timezone: restaurant?.timezone || 'Asia/Kolkata',
  taxRatePercent:
    restaurant?.taxRatePercent === null || restaurant?.taxRatePercent === undefined
      ? '0'
      : String(restaurant.taxRatePercent),
});

const canonicalizeForCompare = (values) => {
  const parsedTax =
    values.taxRatePercent === '' || values.taxRatePercent === null || values.taxRatePercent === undefined
      ? ''
      : Number.isFinite(Number(values.taxRatePercent))
        ? (Math.round(Number(values.taxRatePercent) * 100) / 100).toFixed(2)
        : String(values.taxRatePercent).trim();

  return JSON.stringify({
    name: String(values.name ?? '').trim(),
    description: trimOpt(values.description) || '',
    contactEmail: (trimOpt(values.contactEmail) || '').toLowerCase(),
    contactPhone: trimOpt(values.contactPhone) || '',
    addressLine1: trimOpt(values.addressLine1) || '',
    addressCity: trimOpt(values.addressCity) || '',
    addressState: trimOpt(values.addressState) || '',
    addressPostalCode: trimOpt(values.addressPostalCode) || '',
    addressCountry: trimOpt(values.addressCountry) || '',
    currency: (trimOpt(values.currency) || '').toUpperCase(),
    timezone: trimOpt(values.timezone) || '',
    taxRatePercent: parsedTax,
  });
};

export const areSettingsValuesEqual = (a, b) => {
  if (!a || !b) return false;
  return canonicalizeForCompare(a) === canonicalizeForCompare(b);
};

export const validateSettingsFormValues = (values) => {
  const errors = {};

  const name = String(values.name ?? '').trim();
  if (name.length < 2) {
    errors.name = 'Enter your restaurant name (at least 2 characters).';
  } else if (name.length > 120) {
    errors.name = 'Restaurant name cannot exceed 120 characters.';
  }

  const description = trimOpt(values.description);
  if (description && description.length > 500) {
    errors.description = 'Description must be 500 characters or fewer.';
  }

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

  const currency = (trimOpt(values.currency) || '').toUpperCase();
  if (!SUPPORTED_CURRENCY_SET.has(currency)) {
    errors.currency = `Select a supported ISO 4217 currency (${SUPPORTED_CURRENCIES.join(', ')}).`;
  }

  const timezone = trimOpt(values.timezone) || '';
  if (!isValidIanaTimezone(timezone)) {
    errors.timezone = 'Select or enter a valid IANA timezone (e.g., Asia/Kolkata, Europe/London).';
  }

  const rawTax = values.taxRatePercent;
  const parsedTax =
    rawTax === '' || rawTax === null || rawTax === undefined ? NaN : Number(rawTax);
  if (!Number.isFinite(parsedTax) || parsedTax < 0 || parsedTax > 100) {
    errors.taxRatePercent = 'Tax rate must be a number between 0 and 100.';
  }

  return errors;
};

export const buildSettingsPatchPayload = (values, settingsVersion) => {
  const parsedTax = Number(values.taxRatePercent);
  return {
    settingsVersion: Number(settingsVersion),
    name: String(values.name ?? '').trim(),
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
    taxRatePercent: Number.isFinite(parsedTax) ? Math.round(parsedTax * 100) / 100 : 0,
  };
};

export const formatRestaurantLocalDate = (timezone, now = new Date()) => {
  const safeTz = isValidIanaTimezone(timezone) ? timezone.trim() : 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(now);
  } catch {
    return now.toDateString();
  }
};

export const getRestaurantLocalGreeting = (timezone, now = new Date()) => {
  const safeTz = isValidIanaTimezone(timezone) ? timezone.trim() : 'UTC';
  try {
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      hour: 'numeric',
      hour12: false,
    }).format(now);
    const hour = Number.parseInt(hourStr, 10);
    if (hour >= 5 && hour < 12) return 'Good morning';
    if (hour >= 12 && hour < 17) return 'Good afternoon';
    return 'Good evening';
  } catch {
    return 'Welcome back';
  }
};

export const formatAuditActivityEntry = (entry) => {
  if (!entry) return { title: 'Administrative event', detail: '' };
  const actor = entry.actorName || 'Administrator';
  const target = entry.targetName || 'team member';

  switch (entry.action) {
    case 'invitation_created':
      return {
        title: `Invited a ${entry.newRole || 'staff'} member`,
        detail: `Issued by ${actor}`,
      };
    case 'invitation_replaced':
      return {
        title: `Replaced a ${entry.newRole || 'staff'} invitation link`,
        detail: `Updated by ${actor}`,
      };
    case 'invitation_revoked':
      return {
        title: `Revoked a ${entry.previousRole || 'staff'} invitation`,
        detail: `Revoked by ${actor}`,
      };
    case 'invitation_accepted':
      return {
        title: `${target} joined as ${entry.newRole || 'staff'}`,
        detail: 'Invitation accepted',
      };
    case 'member_role_changed':
      return {
        title: `Updated ${target} from ${entry.previousRole || 'staff'} to ${entry.newRole || 'staff'}`,
        detail: `Changed by ${actor}`,
      };
    case 'member_revoked':
      return {
        title: `Revoked ${target}'s ${entry.previousRole || 'staff'} access`,
        detail: `Revoked by ${actor}`,
      };
    case 'restaurant_settings_updated':
      return {
        title: 'Updated restaurant business profile & settings',
        detail: `Saved by ${actor}`,
      };
    default:
      return {
        title: 'Workspace administration update',
        detail: actor,
      };
  }
};

/**
 * Strictly validates an authoritative positive-integer `settingsVersion`.
 * Never fabricates `1` for missing, null, boolean, negative, or non-integer values.
 */
export const parseStrictSettingsVersion = (value) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : null;
};

/**
 * Strictly validates authoritative dashboard counts.
 * Never converts missing, null, or malformed metrics into fabricated zero values.
 */
export const parseStrictDashboardMetrics = (metrics) => {
  if (!metrics || typeof metrics !== 'object') return null;
  const parseNonNeg = (v) => {
    if (typeof v === 'boolean' || v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  const activeTeamCount = parseNonNeg(metrics.activeTeamCount);
  const ownerCount = parseNonNeg(metrics.ownerCount);
  const managerCount = parseNonNeg(metrics.managerCount);
  const kitchenCount = parseNonNeg(metrics.kitchenCount);
  const waiterCount = parseNonNeg(metrics.waiterCount);
  const pendingInvitationsCount = parseNonNeg(metrics.pendingInvitationsCount);

  return {
    activeTeamCount,
    ownerCount,
    managerCount,
    kitchenCount,
    waiterCount,
    pendingInvitationsCount,
    hasCompleteTeamBreakdown:
      ownerCount !== null && managerCount !== null && kitchenCount !== null && waiterCount !== null,
  };
};

const SETTINGS_FIELD_LABELS = [
  ['name', 'Restaurant name'],
  ['description', 'Description'],
  ['contactEmail', 'Business email'],
  ['contactPhone', 'Business phone'],
  ['addressLine1', 'Street address'],
  ['addressCity', 'City'],
  ['addressState', 'State / Region'],
  ['addressPostalCode', 'Postal code'],
  ['addressCountry', 'Country'],
  ['currency', 'Currency'],
  ['timezone', 'Timezone'],
  ['taxRatePercent', 'Default tax rate (%)'],
];

const normalizeFieldForDiff = (key, raw) => {
  if (key === 'taxRatePercent') {
    const num = Number(raw);
    return Number.isFinite(num) ? (Math.round(num * 100) / 100).toFixed(2) : String(raw ?? '').trim();
  }
  if (key === 'currency') return String(raw ?? '').trim().toUpperCase();
  if (key === 'contactEmail') return String(raw ?? '').trim().toLowerCase();
  return String(raw ?? '').trim();
};

const displayFieldForDiff = (key, raw) => {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 'Empty';
  if (key === 'taxRatePercent') return `${trimmed}%`;
  return trimmed;
};

/**
 * Produces a human-readable list of field differences between the owner's draft
 * and the latest verified server record during conflict reconciliation.
 */
export const diffSettingsValues = (draftValues, serverValues) => {
  if (!draftValues || !serverValues) return [];
  const diffs = [];
  for (const [key, label] of SETTINGS_FIELD_LABELS) {
    if (normalizeFieldForDiff(key, draftValues[key]) !== normalizeFieldForDiff(key, serverValues[key])) {
      diffs.push({
        key,
        label,
        draftDisplay: displayFieldForDiff(key, draftValues[key]),
        serverDisplay: displayFieldForDiff(key, serverValues[key]),
      });
    }
  }
  return diffs;
};
