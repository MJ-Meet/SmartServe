import { createTenantApiClient } from './tenantApiClient';

const unwrap = (promise) => promise.then((res) => res.data);

export const createMenuService = (clientOrRestaurantId) => {
  const client =
    clientOrRestaurantId && typeof clientOrRestaurantId.get === 'function'
      ? clientOrRestaurantId
      : createTenantApiClient({ restaurantId: clientOrRestaurantId });

  return {
    getSummary: (signal) => unwrap(client.get('/restaurants/menu/summary', { signal })),
    getPreview: (signal) => unwrap(client.get('/restaurants/menu/preview', { signal })),

    listCategories: ({ includeArchived = false, signal } = {}) =>
      unwrap(
        client.get('/restaurants/menu/categories', {
          params: { includeArchived: includeArchived ? 'true' : 'false' },
          signal,
        })
      ),
    createCategory: (payload, signal) =>
      unwrap(client.post('/restaurants/menu/categories', payload, { signal })),
    updateCategory: (categoryId, payload, signal) =>
      unwrap(client.patch(`/restaurants/menu/categories/${categoryId}`, payload, { signal })),
    reorderCategories: (payload, signal) =>
      unwrap(client.post('/restaurants/menu/categories/reorder', payload, { signal })),
    archiveCategory: (categoryId, version, signal) =>
      unwrap(client.post(`/restaurants/menu/categories/${categoryId}/archive`, { version }, { signal })),
    restoreCategory: (categoryId, version, signal) =>
      unwrap(client.post(`/restaurants/menu/categories/${categoryId}/restore`, { version }, { signal })),

    listItems: (params, signal) => unwrap(client.get('/restaurants/menu/items', { params, signal })),
    getItemDetail: (itemId, signal) => unwrap(client.get(`/restaurants/menu/items/${itemId}`, { signal })),
    createItem: (payload, signal) => unwrap(client.post('/restaurants/menu/items', payload, { signal })),
    updateItem: (itemId, payload, signal) =>
      unwrap(client.patch(`/restaurants/menu/items/${itemId}`, payload, { signal })),
    setItemAvailability: (itemId, payload, signal) =>
      unwrap(client.post(`/restaurants/menu/items/${itemId}/availability`, payload, { signal })),
    archiveItem: (itemId, version, signal) =>
      unwrap(client.post(`/restaurants/menu/items/${itemId}/archive`, { version }, { signal })),
    restoreItem: (itemId, version, signal) =>
      unwrap(client.post(`/restaurants/menu/items/${itemId}/restore`, { version }, { signal })),
    bulkUpdateItems: (payload, signal) =>
      unwrap(client.post('/restaurants/menu/items/bulk', payload, { signal })),

    uploadItemImage: (itemId, file, version, signal) => {
      const formData = new FormData();
      formData.append('image', file);
      if (version !== undefined && version !== null) {
        formData.append('version', String(version));
      }
      return unwrap(
        client.post(`/restaurants/menu/items/${itemId}/image`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          signal,
        })
      );
    },
    deleteItemImage: (itemId, version, signal) =>
      unwrap(
        client.delete(`/restaurants/menu/items/${itemId}/image`, {
          data: { version },
          signal,
        })
      ),
  };
};
