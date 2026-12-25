import {
  ALL_MOVEMENT_TYPES,
  STOCK_STATUS_FILTERS,
  assertInventoryUuidParam,
  validateArchiveInventoryItemPayload,
  validateCreateInventoryItemPayload,
  validateRecordMovementPayload,
  validateSaveRecipePayload,
  validateUpdateInventoryItemPayload,
} from '../validators/inventory.validator.js';
import {
  createInventoryItem,
  getInventoryDashboardSummary,
  getMenuItemRecipe,
  listInventoryItems,
  listInventoryMovements,
  recordInventoryMovement,
  saveMenuItemRecipe,
  setInventoryItemArchived,
  updateInventoryItem,
} from '../services/inventory.service.js';

export const getInventorySummaryHandler = async (req, res, next) => {
  try {
    const data = await getInventoryDashboardSummary(req.supabase, req.restaurantId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listInventoryItemsHandler = async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : null;
    const rawStatus =
      typeof req.query.stockStatus === 'string' ? req.query.stockStatus.trim().toLowerCase() : null;
    const stockStatus = rawStatus && STOCK_STATUS_FILTERS.includes(rawStatus) ? rawStatus : null;
    const includeArchived = req.query.includeArchived === 'true' || stockStatus === 'archived';
    const data = await listInventoryItems(req.supabase, req.restaurantId, {
      search,
      stockStatus,
      includeArchived,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const createInventoryItemHandler = async (req, res, next) => {
  try {
    const payload = validateCreateInventoryItemPayload(req.body);
    const data = await createInventoryItem(req.supabase, req.restaurantId, payload);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updateInventoryItemHandler = async (req, res, next) => {
  try {
    const itemId = assertInventoryUuidParam(req.params.itemId, 'Inventory Item ID');
    const payload = validateUpdateInventoryItemPayload(req.body);
    const data = await updateInventoryItem(req.supabase, req.restaurantId, itemId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const archiveInventoryItemHandler = async (req, res, next) => {
  try {
    const itemId = assertInventoryUuidParam(req.params.itemId, 'Inventory Item ID');
    const payload = validateArchiveInventoryItemPayload(req.body);
    const data = await setInventoryItemArchived(req.supabase, req.restaurantId, itemId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const recordInventoryMovementHandler = async (req, res, next) => {
  try {
    const itemId = assertInventoryUuidParam(req.params.itemId, 'Inventory Item ID');
    const payload = validateRecordMovementPayload(req.body);
    const data = await recordInventoryMovement(req.supabase, req.restaurantId, itemId, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listInventoryMovementsHandler = async (req, res, next) => {
  try {
    const inventoryItemId =
      typeof req.query.inventoryItemId === 'string' && req.query.inventoryItemId.trim()
        ? assertInventoryUuidParam(req.query.inventoryItemId, 'Inventory Item ID')
        : null;
    const rawType =
      typeof req.query.movementType === 'string' ? req.query.movementType.trim().toLowerCase() : null;
    const movementType = rawType && ALL_MOVEMENT_TYPES.includes(rawType) ? rawType : null;
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200);
    const data = await listInventoryMovements(req.supabase, req.restaurantId, {
      inventoryItemId,
      movementType,
      limit,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getMenuItemRecipeHandler = async (req, res, next) => {
  try {
    const menuItemId = assertInventoryUuidParam(req.params.menuItemId, 'Menu Item ID');
    const data = await getMenuItemRecipe(req.supabase, req.restaurantId, menuItemId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const saveMenuItemRecipeHandler = async (req, res, next) => {
  try {
    const menuItemId = assertInventoryUuidParam(req.params.menuItemId, 'Menu Item ID');
    const { ingredients } = validateSaveRecipePayload(req.body);
    const data = await saveMenuItemRecipe(req.supabase, req.restaurantId, menuItemId, ingredients);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
