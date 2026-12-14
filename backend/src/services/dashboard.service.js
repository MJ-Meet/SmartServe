import { AppError } from '../utils/AppError.js';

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

const ALLOWED_TOP_LEVEL_SETTINGS_KEYS = new Set([
  'settingsVersion',
  'name',
  'description',
  'contactEmail',
  'contactPhone',
  'address',
  'currency',
  'timezone',
  'taxRatePercent',
]);

const ALLOWED_ADDRESS_KEYS = new Set(['line1', 'city', 'state', 'postalCode', 'country']);

const trimOpt = (value) => {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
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

/**
 * Computes deterministic business profile completeness and operational readiness
 * strictly from authoritative database fields. Future modules are explicitly
 * marked `upcoming: true` and excluded from the completion percentage so
 * restaurant operators are never penalized for unreleased phases.
 */
export const computeOperationalReadiness = (restaurant, metrics) => {
  const hasName = Boolean(restaurant?.name && restaurant.name.trim().length >= 2);
  const hasDescription = Boolean(restaurant?.description && restaurant.description.trim().length >= 5);
  const hasContactEmail = Boolean(restaurant?.contactEmail);
  const hasContactPhone = Boolean(restaurant?.contactPhone);
  const hasAddressLine = Boolean(restaurant?.address?.line1);
  const hasCityAndCountry = Boolean(restaurant?.address?.city && restaurant?.address?.country);
  const hasCurrency = Boolean(restaurant?.currency && SUPPORTED_CURRENCY_SET.has(restaurant.currency));
  const hasTimezone = Boolean(restaurant?.timezone && isValidIanaTimezone(restaurant.timezone));
  const hasTaxConfigured =
    typeof restaurant?.taxRatePercent === 'number' &&
    Number.isFinite(restaurant.taxRatePercent) &&
    restaurant.taxRatePercent >= 0 &&
    restaurant.taxRatePercent <= 100;

  const profileFields = [
    { key: 'name', filled: hasName },
    { key: 'description', filled: hasDescription },
    { key: 'contactEmail', filled: hasContactEmail },
    { key: 'contactPhone', filled: hasContactPhone },
    { key: 'addressLine1', filled: hasAddressLine },
    { key: 'cityAndCountry', filled: hasCityAndCountry },
    { key: 'preferences', filled: hasCurrency && hasTimezone && hasTaxConfigured },
  ];
  const filledProfileFields = profileFields.filter((f) => f.filled).length;
  const profileCompletenessPercent = Math.round((filledProfileFields / profileFields.length) * 100);

  const activeTeamCount = Number(metrics?.activeTeamCount ?? 0);
  const pendingInvitationsCount = Number(metrics?.pendingInvitationsCount ?? 0);
  const activeCategoriesCount = Number(metrics?.activeCategoriesCount ?? 0);
  const validReadyMenuItemsCount = Number(metrics?.validReadyMenuItemsCount ?? 0);
  const hasMenuReady = activeCategoriesCount >= 1 && validReadyMenuItemsCount >= 1;

  const items = [
    {
      id: 'business_profile',
      title: 'Restaurant profile configured',
      description: 'Add your restaurant name and concise hospitality description.',
      completed: hasName && hasDescription,
      upcoming: false,
      actionType: 'settings_profile',
    },
    {
      id: 'contact_and_address',
      title: 'Business contact & address completed',
      description: 'Provide a business email or phone number along with city and country.',
      completed: (hasContactEmail || hasContactPhone) && hasCityAndCountry,
      upcoming: false,
      actionType: 'settings_profile',
    },
    {
      id: 'operational_preferences',
      title: 'Currency, timezone & tax preferences verified',
      description: 'Confirm your venue currency, local IANA timezone, and default tax rate.',
      completed: hasCurrency && hasTimezone && hasTaxConfigured,
      upcoming: false,
      actionType: 'settings_preferences',
    },
    {
      id: 'team_setup',
      title: 'Team members invited or joined',
      description: 'Invite a manager, kitchen, or waiter teammate to collaborate.',
      completed: activeTeamCount >= 2 || pendingInvitationsCount >= 1,
      upcoming: false,
      actionType: 'team',
    },
    {
      id: 'digital_menu',
      title: 'Digital menu setup',
      description: 'Publish at least one active category and one valid available menu item.',
      completed: hasMenuReady,
      upcoming: false,
      actionType: 'menu',
    },
    {
      id: 'tables_and_qr',
      title: 'Tables & QR stand configuration',
      description: 'Map floor tables and generate verified guest ordering QR stands.',
      completed: false,
      upcoming: true,
      phase: 'Phase 5',
      actionType: null,
    },
    {
      id: 'ordering_activation',
      title: 'Live guest ordering activation',
      description: 'Connect guest table sessions to kitchen and floor service queues.',
      completed: false,
      upcoming: true,
      phase: 'Phase 6–7',
      actionType: null,
    },
  ];

  const actionableItems = items.filter((item) => !item.upcoming);
  const completedActionableCount = actionableItems.filter((item) => item.completed).length;
  const readinessPercent = Math.round((completedActionableCount / actionableItems.length) * 100);

  return {
    profileCompleteness: {
      percent: profileCompletenessPercent,
      completedFields: filledProfileFields,
      totalFields: profileFields.length,
    },
    readiness: {
      percent: readinessPercent,
      completedCount: completedActionableCount,
      actionableTotal: actionableItems.length,
      upcomingCount: items.length - actionableItems.length,
      items,
    },
  };
};

export const validateAndNormalizeSettingsPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('A valid JSON object is required to update restaurant settings', 400, 'VALIDATION_ERROR');
  }

  const unknownKeys = Object.keys(body).filter((key) => !ALLOWED_TOP_LEVEL_SETTINGS_KEYS.has(key));
  if (unknownKeys.length > 0) {
    throw new AppError(
      `Unsupported or immutable settings field(s): ${unknownKeys.join(', ')}`,
      400,
      'FORBIDDEN_SETTINGS_FIELD',
      { forbiddenFields: unknownKeys }
    );
  }

  const addressInput = body.address ?? {};
  if (addressInput !== null && (typeof addressInput !== 'object' || Array.isArray(addressInput))) {
    throw new AppError('Address must be an object', 400, 'VALIDATION_ERROR', {
      fields: { address: 'Address must be an object.' },
    });
  }

  if (addressInput) {
    const unknownAddressKeys = Object.keys(addressInput).filter((k) => !ALLOWED_ADDRESS_KEYS.has(k));
    if (unknownAddressKeys.length > 0) {
      throw new AppError(
        `Unsupported address field(s): ${unknownAddressKeys.join(', ')}`,
        400,
        'FORBIDDEN_SETTINGS_FIELD',
        { forbiddenFields: unknownAddressKeys }
      );
    }
  }

  const fields = {};

  const settingsVersion = Number(body.settingsVersion);
  if (!Number.isInteger(settingsVersion) || settingsVersion < 1) {
    fields.settingsVersion = 'A valid settings version integer is required.';
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2) {
    fields.name = 'Restaurant name must be at least 2 characters.';
  } else if (name.length > 120) {
    fields.name = 'Restaurant name cannot exceed 120 characters.';
  }

  const description = trimOpt(body.description);
  if (description && description.length > 500) {
    fields.description = 'Description must be 500 characters or fewer.';
  }

  const contactEmail = trimOpt(body.contactEmail)?.toLowerCase() || null;
  if (contactEmail && (contactEmail.length > 254 || !EMAIL_REGEX.test(contactEmail))) {
    fields.contactEmail = 'Enter a valid business email address.';
  }

  const contactPhone = trimOpt(body.contactPhone);
  if (contactPhone && !PHONE_REGEX.test(contactPhone)) {
    fields.contactPhone = 'Enter a valid business phone number (5 to 30 characters).';
  }

  const line1 = trimOpt(addressInput?.line1);
  const city = trimOpt(addressInput?.city);
  const state = trimOpt(addressInput?.state);
  const postalCode = trimOpt(addressInput?.postalCode);
  const country = trimOpt(addressInput?.country);

  if (line1 && line1.length > 200) fields.addressLine1 = 'Street address cannot exceed 200 characters.';
  if (city && city.length > 100) fields.addressCity = 'City cannot exceed 100 characters.';
  if (state && state.length > 100) fields.addressState = 'State or region cannot exceed 100 characters.';
  if (postalCode && postalCode.length > 24) fields.addressPostalCode = 'Postal code cannot exceed 24 characters.';
  if (country && country.length > 100) fields.addressCountry = 'Country cannot exceed 100 characters.';

  const currency = (trimOpt(body.currency) || '').toUpperCase();
  if (!SUPPORTED_CURRENCY_SET.has(currency)) {
    fields.currency = `Select a supported currency (${SUPPORTED_CURRENCIES.join(', ')}).`;
  }

  const timezone = trimOpt(body.timezone) || '';
  if (!isValidIanaTimezone(timezone)) {
    fields.timezone = 'Select a valid IANA timezone (e.g., Asia/Kolkata, Europe/London).';
  }

  const rawTax = body.taxRatePercent;
  const parsedTax =
    rawTax === '' || rawTax === null || rawTax === undefined ? NaN : Number(rawTax);
  if (!Number.isFinite(parsedTax) || parsedTax < 0 || parsedTax > 100) {
    fields.taxRatePercent = 'Tax rate must be a number between 0 and 100.';
  }

  if (Object.keys(fields).length > 0) {
    throw new AppError('Restaurant settings validation failed', 400, 'VALIDATION_ERROR', { fields });
  }

  return {
    settingsVersion,
    name,
    description,
    contactEmail,
    contactPhone,
    address: {
      line1,
      city,
      state,
      postalCode,
      country,
    },
    currency,
    timezone,
    taxRatePercent: Math.round(parsedTax * 100) / 100,
  };
};

const assertPositiveInteger = (value, fieldName) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    throw new AppError(`Authoritative ${fieldName} is missing from database response`, 502, 'INVALID_DATABASE_RESPONSE');
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1) {
    throw new AppError(`Authoritative ${fieldName} is invalid`, 502, 'INVALID_DATABASE_RESPONSE');
  }
  return num;
};

const assertNonNegativeInteger = (value, fieldName) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    throw new AppError(`Authoritative ${fieldName} metric is missing from database response`, 502, 'INVALID_DATABASE_RESPONSE');
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new AppError(`Authoritative ${fieldName} metric is invalid`, 502, 'INVALID_DATABASE_RESPONSE');
  }
  return num;
};

const assertValidTaxRate = (value) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    throw new AppError('Authoritative taxRatePercent is missing from database response', 502, 'INVALID_DATABASE_RESPONSE');
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new AppError('Authoritative taxRatePercent is invalid', 502, 'INVALID_DATABASE_RESPONSE');
  }
  return num;
};

export const getRestaurantDashboard = async ({ supabase, restaurantId }) => {
  const { data, error } = await supabase.rpc('get_restaurant_dashboard_summary', {
    p_restaurant_id: restaurantId,
  });

  if (error) {
    throw error;
  }

  if (!data || typeof data !== 'object' || !data.restaurant || data.restaurant.id !== restaurantId) {
    throw new AppError('Verified restaurant dashboard payload did not match the requested workspace', 502, 'INVALID_DATABASE_RESPONSE');
  }

  const restaurant = {
    id: data.restaurant.id,
    name: data.restaurant.name,
    slug: data.restaurant.slug,
    description: data.restaurant.description ?? null,
    contactEmail: data.restaurant.contactEmail ?? null,
    contactPhone: data.restaurant.contactPhone ?? null,
    address: {
      line1: data.restaurant.address?.line1 ?? null,
      city: data.restaurant.address?.city ?? null,
      state: data.restaurant.address?.state ?? null,
      postalCode: data.restaurant.address?.postalCode ?? null,
      country: data.restaurant.address?.country ?? null,
    },
    currency: data.restaurant.currency,
    timezone: data.restaurant.timezone,
    taxRatePercent: assertValidTaxRate(data.restaurant.taxRatePercent),
    isActive: Boolean(data.restaurant.isActive),
    settingsVersion: assertPositiveInteger(data.restaurant.settingsVersion, 'settingsVersion'),
    createdAt: data.restaurant.createdAt ?? null,
    updatedAt: data.restaurant.updatedAt ?? null,
  };

  if (!data.metrics || typeof data.metrics !== 'object') {
    throw new AppError('Authoritative dashboard metrics are missing from database response', 502, 'INVALID_DATABASE_RESPONSE');
  }

  const metrics = {
    activeTeamCount: assertNonNegativeInteger(data.metrics.activeTeamCount, 'activeTeamCount'),
    ownerCount: assertNonNegativeInteger(data.metrics.ownerCount, 'ownerCount'),
    managerCount: assertNonNegativeInteger(data.metrics.managerCount, 'managerCount'),
    kitchenCount: assertNonNegativeInteger(data.metrics.kitchenCount, 'kitchenCount'),
    waiterCount: assertNonNegativeInteger(data.metrics.waiterCount, 'waiterCount'),
    revokedMemberCount: assertNonNegativeInteger(data.metrics.revokedMemberCount, 'revokedMemberCount'),
    pendingInvitationsCount: assertNonNegativeInteger(data.metrics.pendingInvitationsCount, 'pendingInvitationsCount'),
    activeCategoriesCount:
      data.metrics.activeCategoriesCount !== undefined
        ? assertNonNegativeInteger(data.metrics.activeCategoriesCount, 'activeCategoriesCount')
        : 0,
    activeMenuItemsCount:
      data.metrics.activeMenuItemsCount !== undefined
        ? assertNonNegativeInteger(data.metrics.activeMenuItemsCount, 'activeMenuItemsCount')
        : 0,
    availableMenuItemsCount:
      data.metrics.availableMenuItemsCount !== undefined
        ? assertNonNegativeInteger(data.metrics.availableMenuItemsCount, 'availableMenuItemsCount')
        : 0,
    unavailableMenuItemsCount:
      data.metrics.unavailableMenuItemsCount !== undefined
        ? assertNonNegativeInteger(data.metrics.unavailableMenuItemsCount, 'unavailableMenuItemsCount')
        : 0,
    archivedMenuItemsCount:
      data.metrics.archivedMenuItemsCount !== undefined
        ? assertNonNegativeInteger(data.metrics.archivedMenuItemsCount, 'archivedMenuItemsCount')
        : 0,
    validReadyMenuItemsCount:
      data.metrics.validReadyMenuItemsCount !== undefined
        ? assertNonNegativeInteger(data.metrics.validReadyMenuItemsCount, 'validReadyMenuItemsCount')
        : 0,
  };

  const { profileCompleteness, readiness } = computeOperationalReadiness(restaurant, metrics);

  return {
    callerRole: data.callerRole,
    restaurant,
    metrics: {
      ...metrics,
      profileCompletenessPercent: profileCompleteness.percent,
    },
    profileCompleteness,
    readiness,
    recentActivity: Array.isArray(data.recentActivity) ? data.recentActivity : [],
  };
};

export const updateRestaurantSettings = async ({ supabase, restaurantId, payload }) => {
  const normalized = validateAndNormalizeSettingsPayload(payload);

  const { data, error } = await supabase.rpc('update_restaurant_settings', {
    p_restaurant_id: restaurantId,
    p_expected_settings_version: normalized.settingsVersion,
    p_name: normalized.name,
    p_description: normalized.description,
    p_contact_email: normalized.contactEmail,
    p_contact_phone: normalized.contactPhone,
    p_address_line1: normalized.address.line1,
    p_address_city: normalized.address.city,
    p_address_state: normalized.address.state,
    p_address_postal_code: normalized.address.postalCode,
    p_address_country: normalized.address.country,
    p_currency: normalized.currency,
    p_timezone: normalized.timezone,
    p_tax_rate_percent: normalized.taxRatePercent,
  });

  if (error) {
    throw error;
  }

  if (!data || typeof data !== 'object' || data.id !== restaurantId) {
    throw new AppError('Updated restaurant settings payload did not match the requested workspace', 502, 'INVALID_DATABASE_RESPONSE');
  }

  return {
    restaurant: {
      id: data.id,
      name: data.name,
      slug: data.slug,
      description: data.description ?? null,
      contactEmail: data.contactEmail ?? null,
      contactPhone: data.contactPhone ?? null,
      address: {
        line1: data.address?.line1 ?? null,
        city: data.address?.city ?? null,
        state: data.address?.state ?? null,
        postalCode: data.address?.postalCode ?? null,
        country: data.address?.country ?? null,
      },
      currency: data.currency,
      timezone: data.timezone,
      taxRatePercent: assertValidTaxRate(data.taxRatePercent),
      isActive: Boolean(data.isActive),
      settingsVersion: assertPositiveInteger(data.settingsVersion, 'settingsVersion'),
      createdAt: data.createdAt ?? null,
      updatedAt: data.updatedAt ?? null,
    },
  };
};
