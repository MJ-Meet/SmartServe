import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areUnitsCompatible,
  convertInventoryQuantity,
  deriveStockStatus,
  getUnitFamily,
} from '../src/utils/inventoryUnits.js';
import {
  validateArchiveInventoryItemPayload,
  validateCreateInventoryItemPayload,
  validateRecordMovementPayload,
  validateSaveRecipePayload,
  validateUpdateInventoryItemPayload,
} from '../src/validators/inventory.validator.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

test('inventoryUnits: converts within mass, volume, and count families and rejects cross-family', () => {
  assert.equal(getUnitFamily('kg'), 'mass');
  assert.equal(getUnitFamily('ml'), 'volume');
  assert.equal(getUnitFamily('pcs'), 'count');
  assert.equal(areUnitsCompatible('g', 'kg'), true);
  assert.equal(areUnitsCompatible('ml', 'l'), true);
  assert.equal(areUnitsCompatible('pcs', 'unit'), true);
  assert.equal(areUnitsCompatible('ml', 'kg'), false);

  assert.equal(convertInventoryQuantity(250, 'g', 'kg'), 0.25);
  assert.equal(convertInventoryQuantity(1.5, 'kg', 'g'), 1500);
  assert.equal(convertInventoryQuantity(500, 'ml', 'l'), 0.5);
  assert.equal(convertInventoryQuantity(2, 'pcs', 'unit'), 2);

  assert.throws(
    () => convertInventoryQuantity(100, 'ml', 'kg'),
    (err) => err.code === 'INCOMPATIBLE_INVENTORY_UNIT' && err.statusCode === 400
  );
});

test('inventoryUnits: derives out_of_stock, low_stock, and healthy thresholds accurately', () => {
  assert.equal(deriveStockStatus({ currentQuantity: 0, minStockLevel: 5 }), 'out_of_stock');
  assert.equal(deriveStockStatus({ currentQuantity: -1, minStockLevel: 5 }), 'out_of_stock');
  assert.equal(deriveStockStatus({ currentQuantity: 5, minStockLevel: 5 }), 'low_stock');
  assert.equal(deriveStockStatus({ currentQuantity: 2.5, minStockLevel: 5 }), 'low_stock');
  assert.equal(deriveStockStatus({ currentQuantity: 5.001, minStockLevel: 5 }), 'healthy');
});

test('inventory.validator: validates items, movements, and recipes strictly', () => {
  const created = validateCreateInventoryItemPayload({
    name: 'Fresh Paneer',
    category: 'Dairy',
    unit: 'kg',
    initialQuantity: 5.5,
    minStockLevel: 1.5,
    unitCost: 380,
  });
  assert.equal(created.name, 'Fresh Paneer');
  assert.equal(created.unit, 'kg');
  assert.equal(created.initialQuantity, 5.5);

  assert.throws(
    () => validateCreateInventoryItemPayload({ name: 'Bad', unit: 'gallons' }),
    (err) => err.code === 'INVALID_INVENTORY_UNIT'
  );

  const updated = validateUpdateInventoryItemPayload({
    expectedVersion: 2,
    name: 'Paneer Block',
    minStockLevel: 2,
    unitCost: 400,
  });
  assert.equal(updated.expectedVersion, 2);

  const archived = validateArchiveInventoryItemPayload({ expectedVersion: 2, archived: true });
  assert.equal(archived.archived, true);

  const mov = validateRecordMovementPayload({
    idempotencyKey: UUID_A,
    movementType: 'wastage',
    quantityDelta: 0.25,
    reason: 'Expired batch discarded',
  });
  assert.equal(mov.movementType, 'wastage');

  assert.throws(
    () =>
      validateRecordMovementPayload({
        idempotencyKey: UUID_A,
        movementType: 'restock',
        quantityDelta: 5,
        reason: 'x',
      }),
    (err) => err.code === 'MOVEMENT_REASON_REQUIRED'
  );

  const recipe = validateSaveRecipePayload({
    ingredients: [
      { inventoryItemId: UUID_A, quantityRequired: 200, unit: 'g' },
      { inventoryItemId: UUID_B, quantityRequired: 50, unit: 'ml' },
    ],
  });
  assert.equal(recipe.ingredients.length, 2);

  // Duplicate ingredient in recipe rejected
  assert.throws(
    () =>
      validateSaveRecipePayload({
        ingredients: [
          { inventoryItemId: UUID_A, quantityRequired: 100, unit: 'g' },
          { inventoryItemId: UUID_A, quantityRequired: 50, unit: 'g' },
        ],
      }),
    (err) => err.code === 'INVALID_RECIPE_PAYLOAD'
  );
});
