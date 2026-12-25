export const getInventoryDashboardSummary = async (userSupabase, restaurantId) => {
  const { data, error } = await userSupabase.rpc('get_inventory_dashboard_summary', {
    p_restaurant_id: restaurantId,
  });
  if (error) throw error;
  return data;
};

export const listInventoryItems = async (
  userSupabase,
  restaurantId,
  { search = null, stockStatus = null, includeArchived = false } = {}
) => {
  const { data, error } = await userSupabase.rpc('list_inventory_items', {
    p_restaurant_id: restaurantId,
    p_search: search,
    p_stock_status: stockStatus,
    p_include_archived: includeArchived,
  });
  if (error) throw error;
  return data;
};

export const createInventoryItem = async (userSupabase, restaurantId, payload) => {
  const { data, error } = await userSupabase.rpc('create_inventory_item', {
    p_restaurant_id: restaurantId,
    p_name: payload.name,
    p_sku: payload.sku,
    p_category: payload.category,
    p_unit: payload.unit,
    p_initial_quantity: payload.initialQuantity,
    p_min_stock_level: payload.minStockLevel,
    p_unit_cost: payload.unitCost,
    p_supplier_name: payload.supplierName,
    p_supplier_contact: payload.supplierContact,
    p_allow_negative_stock: payload.allowNegativeStock,
  });
  if (error) throw error;
  return data;
};

export const updateInventoryItem = async (userSupabase, restaurantId, itemId, payload) => {
  const { data, error } = await userSupabase.rpc('update_inventory_item', {
    p_restaurant_id: restaurantId,
    p_item_id: itemId,
    p_expected_version: payload.expectedVersion,
    p_name: payload.name,
    p_sku: payload.sku,
    p_category: payload.category,
    p_min_stock_level: payload.minStockLevel,
    p_unit_cost: payload.unitCost,
    p_supplier_name: payload.supplierName,
    p_supplier_contact: payload.supplierContact,
    p_allow_negative_stock: payload.allowNegativeStock,
  });
  if (error) throw error;
  return data;
};

export const setInventoryItemArchived = async (userSupabase, restaurantId, itemId, payload) => {
  const { data, error } = await userSupabase.rpc('set_inventory_item_archived', {
    p_restaurant_id: restaurantId,
    p_item_id: itemId,
    p_expected_version: payload.expectedVersion,
    p_archived: payload.archived,
  });
  if (error) throw error;
  return data;
};

export const recordInventoryMovement = async (userSupabase, restaurantId, itemId, payload) => {
  const { data, error } = await userSupabase.rpc('record_inventory_movement', {
    p_restaurant_id: restaurantId,
    p_item_id: itemId,
    p_idempotency_key: payload.idempotencyKey,
    p_movement_type: payload.movementType,
    p_quantity_delta: payload.quantityDelta,
    p_reason: payload.reason,
    p_unit_cost: payload.unitCost,
  });
  if (error) throw error;
  return data;
};

export const listInventoryMovements = async (
  userSupabase,
  restaurantId,
  { inventoryItemId = null, movementType = null, limit = 50 } = {}
) => {
  const { data, error } = await userSupabase.rpc('list_inventory_movements', {
    p_restaurant_id: restaurantId,
    p_inventory_item_id: inventoryItemId,
    p_movement_type: movementType,
    p_limit: limit,
  });
  if (error) throw error;
  return data;
};

export const getMenuItemRecipe = async (userSupabase, restaurantId, menuItemId) => {
  const { data, error } = await userSupabase.rpc('get_menu_item_recipe', {
    p_restaurant_id: restaurantId,
    p_menu_item_id: menuItemId,
  });
  if (error) throw error;
  return data;
};

export const saveMenuItemRecipe = async (userSupabase, restaurantId, menuItemId, ingredients) => {
  const { data, error } = await userSupabase.rpc('save_menu_item_recipe', {
    p_restaurant_id: restaurantId,
    p_menu_item_id: menuItemId,
    p_ingredients: ingredients,
  });
  if (error) throw error;
  return data;
};
