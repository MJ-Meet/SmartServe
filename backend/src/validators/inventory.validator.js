import { AppError } from '../utils/AppError.js';
import { INVENTORY_UNITS } from '../utils/inventoryUnits.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MANUAL_MOVEMENT_TYPES = Object.freeze([
  'restock',
  'manual_adjustment',
  'wastage',
  'spoilage',
  'correction',
]);

export const ALL_MOVEMENT_TYPES = Object.freeze([
  ...MANUAL_MOVEMENT_TYPES,
  'order_deduction',
  'order_reversal',
]);

export const STOCK_STATUS_FILTERS = Object.freeze([
  'all',
  'healthy',
  'low_stock',
  'out_of_stock',
  'archived',
]);

export const assertInventoryUuidParam = (value, label = 'Inventory Item ID') => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(`${label} must be a valid UUID.`, 400, 'INVALID_IDENTIFIER');
  }
  return value.trim();
};

const parseNonNegativeNumber = (value, label, decimals = 3, max = 10_000_000) => {
  if (value === undefined || value === null || value === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > max) {
    throw new AppError(`${label} must be between 0 and ${max}.`, 400, 'INVALID_INVENTORY_QUANTITY');
  }
  return Number(num.toFixed(decimals));
};

export const validateCreateInventoryItemPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    throw new AppError('Inventory item name must be between 1 and 120 characters.', 400, 'INVALID_INVENTORY_NAME');
  }
  const unit = typeof body.unit === 'string' ? body.unit.trim().toLowerCase() : '';
  if (!INVENTORY_UNITS.includes(unit)) {
    throw new AppError(
      `Unit must be one of: ${INVENTORY_UNITS.join(', ')}.`,
      400,
      'INVALID_INVENTORY_UNIT'
    );
  }
  const sku = typeof body.sku === 'string' && body.sku.trim() ? body.sku.trim().slice(0, 40) : null;
  const category =
    typeof body.category === 'string' && body.category.trim()
      ? body.category.trim().slice(0, 60)
      : 'General';
  const supplierName =
    typeof body.supplierName === 'string' && body.supplierName.trim()
      ? body.supplierName.trim().slice(0, 120)
      : null;
  const supplierContact =
    typeof body.supplierContact === 'string' && body.supplierContact.trim()
      ? body.supplierContact.trim().slice(0, 120)
      : null;

  return {
    name,
    sku,
    category,
    unit,
    initialQuantity: parseNonNegativeNumber(body.initialQuantity, 'Initial quantity', 3),
    minStockLevel: parseNonNegativeNumber(body.minStockLevel, 'Minimum stock level', 3),
    unitCost: parseNonNegativeNumber(body.unitCost, 'Unit cost', 2),
    supplierName,
    supplierContact,
    allowNegativeStock: Boolean(body.allowNegativeStock),
  };
};

export const validateUpdateInventoryItemPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const expectedVersion = Number(body.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new AppError('Expected version must be a positive integer.', 400, 'INVALID_VERSION');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    throw new AppError('Inventory item name must be between 1 and 120 characters.', 400, 'INVALID_INVENTORY_NAME');
  }
  const sku = typeof body.sku === 'string' && body.sku.trim() ? body.sku.trim().slice(0, 40) : null;
  const category =
    typeof body.category === 'string' && body.category.trim()
      ? body.category.trim().slice(0, 60)
      : 'General';
  const supplierName =
    typeof body.supplierName === 'string' && body.supplierName.trim()
      ? body.supplierName.trim().slice(0, 120)
      : null;
  const supplierContact =
    typeof body.supplierContact === 'string' && body.supplierContact.trim()
      ? body.supplierContact.trim().slice(0, 120)
      : null;

  return {
    expectedVersion,
    name,
    sku,
    category,
    minStockLevel: parseNonNegativeNumber(body.minStockLevel, 'Minimum stock level', 3),
    unitCost: parseNonNegativeNumber(body.unitCost, 'Unit cost', 2),
    supplierName,
    supplierContact,
    allowNegativeStock: Boolean(body.allowNegativeStock),
  };
};

export const validateArchiveInventoryItemPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const expectedVersion = Number(body.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new AppError('Expected version must be a positive integer.', 400, 'INVALID_VERSION');
  }
  if (typeof body.archived !== 'boolean') {
    throw new AppError('archived must be a boolean.', 400, 'VALIDATION_ERROR');
  }
  return { expectedVersion, archived: body.archived };
};

export const validateRecordMovementPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const idempotencyKey = assertInventoryUuidParam(body.idempotencyKey, 'Idempotency key');
  const movementType =
    typeof body.movementType === 'string' ? body.movementType.trim().toLowerCase() : '';
  if (!MANUAL_MOVEMENT_TYPES.includes(movementType)) {
    throw new AppError(
      `Movement type must be one of: ${MANUAL_MOVEMENT_TYPES.join(', ')}.`,
      400,
      'INVALID_MOVEMENT_TYPE'
    );
  }
  const quantityDelta = Number(body.quantityDelta);
  if (!Number.isFinite(quantityDelta) || quantityDelta === 0 || Math.abs(quantityDelta) > 10_000_000) {
    throw new AppError('Quantity delta must be a non-zero finite number.', 400, 'INVALID_INVENTORY_QUANTITY');
  }
  if (movementType === 'restock' && quantityDelta < 0) {
    throw new AppError('Restock quantity must be positive.', 400, 'INVALID_INVENTORY_QUANTITY');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 2 || reason.length > 250) {
    throw new AppError(
      'Reason is required (2-250 characters) for every stock movement.',
      400,
      'MOVEMENT_REASON_REQUIRED'
    );
  }

  let unitCost = null;
  if (body.unitCost !== undefined && body.unitCost !== null && body.unitCost !== '') {
    unitCost = parseNonNegativeNumber(body.unitCost, 'Unit cost', 2);
  }

  return {
    idempotencyKey,
    movementType,
    quantityDelta: Number(quantityDelta.toFixed(3)),
    reason,
    unitCost,
  };
};

export const validateSaveRecipePayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  if (!Array.isArray(body.ingredients) || body.ingredients.length > 50) {
    throw new AppError('ingredients must be an array of up to 50 items.', 400, 'INVALID_RECIPE_PAYLOAD');
  }
  const seen = new Set();
  const normalized = body.ingredients.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(`Ingredient at index ${idx} is invalid.`, 400, 'INVALID_RECIPE_PAYLOAD');
    }
    const inventoryItemId = assertInventoryUuidParam(entry.inventoryItemId, 'Inventory Item ID');
    if (seen.has(inventoryItemId)) {
      throw new AppError('Duplicate ingredient in recipe.', 400, 'INVALID_RECIPE_PAYLOAD');
    }
    seen.add(inventoryItemId);

    const quantityRequired = Number(entry.quantityRequired);
    if (!Number.isFinite(quantityRequired) || quantityRequired <= 0 || quantityRequired > 1_000_000) {
      throw new AppError('Recipe ingredient quantity must be greater than zero.', 400, 'INVALID_INVENTORY_QUANTITY');
    }
    const unit = typeof entry.unit === 'string' ? entry.unit.trim().toLowerCase() : '';
    if (!INVENTORY_UNITS.includes(unit)) {
      throw new AppError(`Unsupported recipe unit "${unit}".`, 400, 'INVALID_INVENTORY_UNIT');
    }
    const notes =
      typeof entry.notes === 'string' && entry.notes.trim()
        ? entry.notes.trim().slice(0, 200)
        : null;
    return {
      inventoryItemId,
      quantityRequired: Number(quantityRequired.toFixed(3)),
      unit,
      notes,
    };
  });

  return { ingredients: normalized };
};
