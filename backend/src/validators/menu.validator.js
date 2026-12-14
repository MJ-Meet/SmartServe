import { AppError } from '../utils/AppError.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DIETARY_TYPES = Object.freeze(['veg', 'non_veg', 'vegan', 'egg', 'unspecified']);
const DIETARY_SET = new Set(DIETARY_TYPES);

export const AVAILABILITY_STATUSES = Object.freeze(['available', 'unavailable']);
const AVAILABILITY_SET = new Set(AVAILABILITY_STATUSES);

export const APPROVED_ALLERGENS = Object.freeze([
  'dairy',
  'nuts',
  'peanuts',
  'gluten',
  'soy',
  'eggs',
  'shellfish',
  'fish',
  'sesame',
  'mustard',
  'sulfites',
  'celery',
]);
const ALLERGEN_SET = new Set(APPROVED_ALLERGENS);

export const BULK_MENU_ACTIONS = Object.freeze([
  'mark_available',
  'mark_unavailable',
  'move_category',
  'archive',
]);
const BULK_ACTION_SET = new Set(BULK_MENU_ACTIONS);

export const MENU_SORT_FIELDS = Object.freeze(['sort_order', 'name', 'base_price', 'updated_at']);
const SORT_FIELD_SET = new Set(MENU_SORT_FIELDS);

export const getCurrencyDecimalScale = (currency) =>
  String(currency || '').toUpperCase() === 'JPY' ? 0 : 2;

const assertObject = (body, msg = 'A valid JSON object is required') => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(msg, 400, 'VALIDATION_ERROR');
  }
};

const assertAllowedKeys = (obj, allowedSet, context) => {
  const unknown = Object.keys(obj).filter((k) => !allowedSet.has(k));
  if (unknown.length > 0) {
    throw new AppError(
      `Unsupported or forbidden ${context} field(s): ${unknown.join(', ')}`,
      400,
      'FORBIDDEN_MENU_FIELD',
      { forbiddenFields: unknown }
    );
  }
};

export const assertUuid = (value, label = 'identifier') => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(`Invalid ${label} UUID`, 400, 'INVALID_IDENTIFIER');
  }
  return value.trim().toLowerCase();
};

export const parseVersionInt = (value, fieldName = 'version') => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new AppError(`A valid ${fieldName} integer is required`, 400, 'VALIDATION_ERROR', {
      fields: { [fieldName]: 'A valid positive version integer is required.' },
    });
  }
  return n;
};

export const normalizeMonetaryPrice = (raw, currency, fieldLabel = 'price') => {
  if (raw === null || raw === undefined || raw === '') {
    throw new AppError(`${fieldLabel} is required`, 400, 'VALIDATION_ERROR');
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 9999999.99) {
    throw new AppError(`${fieldLabel} must be a non-negative monetary amount`, 400, 'VALIDATION_ERROR');
  }
  const scale = getCurrencyDecimalScale(currency);
  const rounded = Math.round(num * 100) / 100;
  if (scale === 0 && Math.trunc(rounded) !== rounded) {
    throw new AppError(
      `Currency ${currency} does not support fractional decimal places`,
      400,
      'INVALID_CURRENCY_PRECISION'
    );
  }
  return Number(rounded.toFixed(scale));
};

const ALLOWED_CAT_KEYS = new Set(['name', 'description', 'isVisible', 'version']);

export const validateCategoryCreatePayload = (body) => {
  assertObject(body);
  assertAllowedKeys(body, new Set(['name', 'description', 'isVisible']), 'category');

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 80) {
    throw new AppError('Category name must be between 1 and 80 characters', 400, 'VALIDATION_ERROR', {
      fields: { name: 'Category name must be between 1 and 80 characters.' },
    });
  }

  const description =
    body.description === null || body.description === undefined
      ? null
      : String(body.description).trim() || null;
  if (description && description.length > 300) {
    throw new AppError('Category description cannot exceed 300 characters', 400, 'VALIDATION_ERROR', {
      fields: { description: 'Category description cannot exceed 300 characters.' },
    });
  }

  const isVisible = body.isVisible === undefined ? true : Boolean(body.isVisible);
  return { name, description, isVisible };
};

export const validateCategoryUpdatePayload = (body) => {
  assertObject(body);
  assertAllowedKeys(body, ALLOWED_CAT_KEYS, 'category');
  const version = parseVersionInt(body.version, 'version');
  const base = validateCategoryCreatePayload({
    name: body.name,
    description: body.description,
    isVisible: body.isVisible,
  });
  return { ...base, version };
};

export const validateCategoryReorderPayload = (body) => {
  assertObject(body);
  assertAllowedKeys(body, new Set(['orderedCategoryIds', 'expectedVersions']), 'reorder');

  if (!Array.isArray(body.orderedCategoryIds) || body.orderedCategoryIds.length === 0) {
    throw new AppError('orderedCategoryIds must be a non-empty array', 400, 'INVALID_CATEGORY_ORDER');
  }
  if (body.orderedCategoryIds.length > 200) {
    throw new AppError('Too many categories in reorder payload', 400, 'INVALID_CATEGORY_ORDER');
  }

  const orderedCategoryIds = body.orderedCategoryIds.map((id) => assertUuid(id, 'categoryId'));
  if (new Set(orderedCategoryIds).size !== orderedCategoryIds.length) {
    throw new AppError('Duplicate category IDs are not allowed', 400, 'INVALID_CATEGORY_ORDER');
  }

  let expectedVersions = null;
  if (body.expectedVersions !== undefined && body.expectedVersions !== null) {
    assertObject(body.expectedVersions, 'expectedVersions must be an object');
    expectedVersions = {};
    for (const [k, v] of Object.entries(body.expectedVersions)) {
      expectedVersions[assertUuid(k, 'categoryId')] = parseVersionInt(v, 'version');
    }
  }

  return { orderedCategoryIds, expectedVersions };
};

const validateVariants = (variants, currency) => {
  if (variants === undefined || variants === null) return [];
  if (!Array.isArray(variants) || variants.length > 25) {
    throw new AppError('Variants must be an array of at most 25 entries', 400, 'INVALID_VARIANT_CONFIGURATION');
  }
  const seenLabels = new Set();
  return variants.map((v) => {
    assertObject(v, 'Each variant must be an object');
    assertAllowedKeys(v, new Set(['id', 'label', 'price', 'isAvailable']), 'variant');
    const id = v.id ? assertUuid(v.id, 'variantId') : undefined;
    const label = typeof v.label === 'string' ? v.label.trim() : '';
    if (label.length < 1 || label.length > 60) {
      throw new AppError('Variant label must be 1 to 60 characters', 400, 'INVALID_VARIANT_CONFIGURATION');
    }
    const normLabel = label.toLowerCase();
    if (seenLabels.has(normLabel)) {
      throw new AppError(`Duplicate variant label: ${label}`, 400, 'INVALID_VARIANT_CONFIGURATION');
    }
    seenLabels.add(normLabel);
    const price = normalizeMonetaryPrice(v.price, currency, `variant "${label}" price`);
    return {
      ...(id ? { id } : {}),
      label,
      price,
      isAvailable: v.isAvailable === undefined ? true : Boolean(v.isAvailable),
    };
  });
};

const validateModifierGroups = (groups, currency) => {
  if (groups === undefined || groups === null) return [];
  if (!Array.isArray(groups) || groups.length > 20) {
    throw new AppError(
      'Modifier groups must be an array of at most 20 groups',
      400,
      'INVALID_MODIFIER_CONFIGURATION'
    );
  }
  const seenNames = new Set();
  return groups.map((g) => {
    assertObject(g, 'Each modifier group must be an object');
    assertAllowedKeys(
      g,
      new Set(['id', 'name', 'isRequired', 'minSelections', 'maxSelections', 'isAvailable', 'options']),
      'modifier group'
    );
    const id = g.id ? assertUuid(g.id, 'modifierGroupId') : undefined;
    const name = typeof g.name === 'string' ? g.name.trim() : '';
    if (name.length < 1 || name.length > 80) {
      throw new AppError('Modifier group name must be 1 to 80 characters', 400, 'INVALID_MODIFIER_CONFIGURATION');
    }
    const normGroup = name.toLowerCase();
    if (seenNames.has(normGroup)) {
      throw new AppError(`Duplicate modifier group name: ${name}`, 400, 'INVALID_MODIFIER_CONFIGURATION');
    }
    seenNames.add(normGroup);

    const isRequired = Boolean(g.isRequired);
    const minSelections =
      g.minSelections === undefined ? (isRequired ? 1 : 0) : Number(g.minSelections);
    const maxSelections = g.maxSelections === undefined ? 1 : Number(g.maxSelections);

    if (
      !Number.isInteger(minSelections) ||
      !Number.isInteger(maxSelections) ||
      minSelections < 0 ||
      maxSelections < 1 ||
      maxSelections < minSelections ||
      (!isRequired && minSelections !== 0) ||
      (isRequired && minSelections < 1)
    ) {
      throw new AppError(
        `Invalid selection bounds for modifier group "${name}"`,
        400,
        'INVALID_MODIFIER_CONFIGURATION'
      );
    }

    if (!Array.isArray(g.options) || g.options.length === 0 || g.options.length > 30) {
      throw new AppError(
        `Modifier group "${name}" must have between 1 and 30 options`,
        400,
        'INVALID_MODIFIER_CONFIGURATION'
      );
    }

    const seenOpts = new Set();
    const options = g.options.map((o) => {
      assertObject(o, 'Each modifier option must be an object');
      assertAllowedKeys(o, new Set(['id', 'name', 'additionalPrice', 'isAvailable']), 'modifier option');
      const optId = o.id ? assertUuid(o.id, 'modifierOptionId') : undefined;
      const optName = typeof o.name === 'string' ? o.name.trim() : '';
      if (optName.length < 1 || optName.length > 80) {
        throw new AppError('Modifier option name must be 1 to 80 characters', 400, 'INVALID_MODIFIER_CONFIGURATION');
      }
      const normOpt = optName.toLowerCase();
      if (seenOpts.has(normOpt)) {
        throw new AppError(
          `Duplicate option "${optName}" in modifier group "${name}"`,
          400,
          'INVALID_MODIFIER_CONFIGURATION'
        );
      }
      seenOpts.add(normOpt);
      const additionalPrice = normalizeMonetaryPrice(
        o.additionalPrice === undefined ? 0 : o.additionalPrice,
        currency,
        `option "${optName}" price`
      );
      return {
        ...(optId ? { id: optId } : {}),
        name: optName,
        additionalPrice,
        isAvailable: o.isAvailable === undefined ? true : Boolean(o.isAvailable),
      };
    });

    const availableOptionCount = options.filter((o) => o.isAvailable).length;
    if (isRequired && availableOptionCount < minSelections) {
      throw new AppError(
        `Required modifier group "${name}" must have at least ${minSelections} available option(s)`,
        400,
        'INVALID_MODIFIER_CONFIGURATION'
      );
    }

    return {
      ...(id ? { id } : {}),
      name,
      isRequired,
      minSelections,
      maxSelections,
      isAvailable: g.isAvailable === undefined ? true : Boolean(g.isAvailable),
      options,
    };
  });
};

const ALLOWED_ITEM_KEYS = new Set([
  'categoryId',
  'name',
  'description',
  'basePrice',
  'dietaryType',
  'allergens',
  'prepTimeMinutes',
  'itemNotes',
  'availabilityStatus',
  'isVisible',
  'variants',
  'modifierGroups',
]);

export const validateMenuItemPayload = (body, currency, { requireVersion = false } = {}) => {
  assertObject(body);
  const allowed = requireVersion ? new Set([...ALLOWED_ITEM_KEYS, 'version']) : ALLOWED_ITEM_KEYS;
  assertAllowedKeys(body, allowed, 'menu item');

  const version = requireVersion ? parseVersionInt(body.version, 'version') : undefined;
  const categoryId = assertUuid(body.categoryId, 'categoryId');

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 120) {
    throw new AppError('Dish name must be between 1 and 120 characters', 400, 'VALIDATION_ERROR', {
      fields: { name: 'Dish name must be between 1 and 120 characters.' },
    });
  }

  const description =
    body.description === null || body.description === undefined
      ? null
      : String(body.description).trim() || null;
  if (description && description.length > 600) {
    throw new AppError('Dish description cannot exceed 600 characters', 400, 'VALIDATION_ERROR');
  }

  const basePrice = normalizeMonetaryPrice(body.basePrice, currency, 'basePrice');

  const dietaryType = body.dietaryType ?? 'unspecified';
  if (!DIETARY_SET.has(dietaryType)) {
    throw new AppError('Invalid dietary classification', 400, 'VALIDATION_ERROR');
  }

  const rawAllergens = body.allergens ?? [];
  if (!Array.isArray(rawAllergens) || rawAllergens.length > 12) {
    throw new AppError('Allergens must be an array of at most 12 entries', 400, 'VALIDATION_ERROR');
  }
  const allergens = [...new Set(rawAllergens.map((a) => String(a).trim().toLowerCase()))];
  for (const a of allergens) {
    if (!ALLERGEN_SET.has(a)) {
      throw new AppError(`Unsupported allergen value: ${a}`, 400, 'VALIDATION_ERROR');
    }
  }

  let prepTimeMinutes = null;
  if (body.prepTimeMinutes !== undefined && body.prepTimeMinutes !== null && body.prepTimeMinutes !== '') {
    const parsedPrep = Number(body.prepTimeMinutes);
    if (!Number.isInteger(parsedPrep) || parsedPrep < 1 || parsedPrep > 240) {
      throw new AppError('Preparation time must be between 1 and 240 minutes', 400, 'VALIDATION_ERROR');
    }
    prepTimeMinutes = parsedPrep;
  }

  const itemNotes =
    body.itemNotes === null || body.itemNotes === undefined
      ? null
      : String(body.itemNotes).trim() || null;
  if (itemNotes && itemNotes.length > 250) {
    throw new AppError('Item notes cannot exceed 250 characters', 400, 'VALIDATION_ERROR');
  }

  const availabilityStatus = body.availabilityStatus ?? 'available';
  if (!AVAILABILITY_SET.has(availabilityStatus)) {
    throw new AppError('Invalid availability status', 400, 'VALIDATION_ERROR');
  }

  const isVisible = body.isVisible === undefined ? true : Boolean(body.isVisible);
  const variants = validateVariants(body.variants, currency);
  const modifierGroups = validateModifierGroups(body.modifierGroups, currency);

  return {
    ...(version !== undefined ? { version } : {}),
    categoryId,
    name,
    description,
    basePrice,
    dietaryType,
    allergens,
    prepTimeMinutes,
    itemNotes,
    availabilityStatus,
    isVisible,
    variants,
    modifierGroups,
  };
};

export const validateAvailabilityPayload = (body) => {
  assertObject(body);
  assertAllowedKeys(body, new Set(['availabilityStatus', 'version']), 'availability');
  const version = parseVersionInt(body.version, 'version');
  if (!AVAILABILITY_SET.has(body.availabilityStatus)) {
    throw new AppError('availabilityStatus must be "available" or "unavailable"', 400, 'VALIDATION_ERROR');
  }
  return { version, availabilityStatus: body.availabilityStatus };
};

export const validateBulkMenuPayload = (body) => {
  assertObject(body);
  assertAllowedKeys(body, new Set(['itemIds', 'action', 'targetCategoryId']), 'bulk');
  if (!Array.isArray(body.itemIds) || body.itemIds.length === 0 || body.itemIds.length > 100) {
    throw new AppError('itemIds must contain 1 to 100 item UUIDs', 400, 'VALIDATION_ERROR');
  }
  const itemIds = body.itemIds.map((id) => assertUuid(id, 'itemId'));
  if (new Set(itemIds).size !== itemIds.length) {
    throw new AppError('Duplicate item IDs are not permitted in bulk operations', 400, 'VALIDATION_ERROR');
  }
  if (!BULK_ACTION_SET.has(body.action)) {
    throw new AppError('Unsupported bulk menu action', 400, 'VALIDATION_ERROR');
  }
  const targetCategoryId =
    body.action === 'move_category' ? assertUuid(body.targetCategoryId, 'targetCategoryId') : null;
  return { itemIds, action: body.action, targetCategoryId };
};

export const validateMenuListQuery = (query = {}) => {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  const categoryId = query.categoryId ? assertUuid(query.categoryId, 'categoryId') : null;
  const availability =
    query.availability && AVAILABILITY_SET.has(query.availability) ? query.availability : null;
  const dietaryType =
    query.dietaryType && DIETARY_SET.has(query.dietaryType) ? query.dietaryType : null;
  const archived = query.archived === 'true' || query.archived === true;
  const sortBy = SORT_FIELD_SET.has(query.sortBy) ? query.sortBy : 'sort_order';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  const pageRaw = Number.parseInt(query.page ?? '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.min(pageRaw, 500) : 1;

  const pageSizeRaw = Number.parseInt(query.pageSize ?? '20', 10);
  const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1 ? Math.min(pageSizeRaw, 100) : 20;

  return {
    search,
    categoryId,
    availability,
    dietaryType,
    archived,
    sortBy,
    sortDir,
    page,
    pageSize,
  };
};
