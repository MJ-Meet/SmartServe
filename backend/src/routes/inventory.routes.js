import { Router } from 'express';
import { requireRestaurantRole } from '../middleware/requireRestaurantRole.js';
import {
  archiveInventoryItemHandler,
  createInventoryItemHandler,
  getInventorySummaryHandler,
  getMenuItemRecipeHandler,
  listInventoryItemsHandler,
  listInventoryMovementsHandler,
  recordInventoryMovementHandler,
  saveMenuItemRecipeHandler,
  updateInventoryItemHandler,
} from '../controllers/inventory.controller.js';

const router = Router();
const INVENTORY_ADMIN_ROLES = Object.freeze(['owner', 'manager']);

// All routes mounted here already pass requireAuth -> requireActiveProfile ->
// requireRestaurantRole(['owner', 'manager', 'kitchen']). Waiter is denied 403.
router.get('/items', listInventoryItemsHandler);
router.get('/movements', listInventoryMovementsHandler);
router.get('/recipes/:menuItemId', getMenuItemRecipeHandler);

// Owner & Manager ONLY mutations and valuation summary
router.get('/summary', requireRestaurantRole(INVENTORY_ADMIN_ROLES), getInventorySummaryHandler);
router.post('/items', requireRestaurantRole(INVENTORY_ADMIN_ROLES), createInventoryItemHandler);
router.patch('/items/:itemId', requireRestaurantRole(INVENTORY_ADMIN_ROLES), updateInventoryItemHandler);
router.post('/items/:itemId/archive', requireRestaurantRole(INVENTORY_ADMIN_ROLES), archiveInventoryItemHandler);
router.post('/items/:itemId/movements', requireRestaurantRole(INVENTORY_ADMIN_ROLES), recordInventoryMovementHandler);
router.put('/recipes/:menuItemId', requireRestaurantRole(INVENTORY_ADMIN_ROLES), saveMenuItemRecipeHandler);

export default router;
