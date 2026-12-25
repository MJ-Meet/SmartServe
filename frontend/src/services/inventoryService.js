import { apiClient } from './apiClient';
export {
  INVENTORY_UNIT_OPTIONS,
  MOVEMENT_TYPE_META,
  STOCK_STATUS_META,
  formatInventoryMoney,
  formatStockQuantity,
  getCompatibleUnits,
  makeInventoryUuid,
} from '../utils/inventoryUtils';

const resolveClient = (tenantClientOrId) => {
  if (tenantClientOrId && typeof tenantClientOrId.get === 'function') {
    return tenantClientOrId;
  }
  return apiClient;
};

export const createInventoryService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    getSummary: async (signal) => {
      const res = await client.get('/restaurants/inventory/summary', { signal });
      return res.data?.data;
    },
    listItems: async ({ search = '', stockStatus = 'all', includeArchived = false } = {}, signal) => {
      const params = {};
      if (search.trim()) params.search = search.trim();
      if (stockStatus && stockStatus !== 'all') params.stockStatus = stockStatus;
      if (includeArchived || stockStatus === 'archived') params.includeArchived = 'true';
      const res = await client.get('/restaurants/inventory/items', { params, signal });
      return res.data?.data?.items || [];
    },
    createItem: async (payload) => {
      const res = await client.post('/restaurants/inventory/items', payload);
      return res.data?.data?.item;
    },
    updateItem: async (itemId, payload) => {
      const res = await client.patch(`/restaurants/inventory/items/${itemId}`, payload);
      return res.data?.data?.item;
    },
    archiveItem: async (itemId, { expectedVersion, archived }) => {
      const res = await client.post(`/restaurants/inventory/items/${itemId}/archive`, {
        expectedVersion,
        archived,
      });
      return res.data?.data?.item;
    },
    recordMovement: async (itemId, payload) => {
      const res = await client.post(`/restaurants/inventory/items/${itemId}/movements`, payload);
      return res.data?.data;
    },
    listMovements: async ({ inventoryItemId = '', movementType = 'all', limit = 50 } = {}, signal) => {
      const params = { limit };
      if (inventoryItemId) params.inventoryItemId = inventoryItemId;
      if (movementType && movementType !== 'all') params.movementType = movementType;
      const res = await client.get('/restaurants/inventory/movements', { params, signal });
      return res.data?.data?.movements || [];
    },
    getRecipe: async (menuItemId, signal) => {
      const res = await client.get(`/restaurants/inventory/recipes/${menuItemId}`, { signal });
      return res.data?.data;
    },
    saveRecipe: async (menuItemId, ingredients) => {
      const res = await client.put(`/restaurants/inventory/recipes/${menuItemId}`, { ingredients });
      return res.data?.data;
    },
  };
};
