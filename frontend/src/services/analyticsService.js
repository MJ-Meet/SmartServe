import { apiClient } from './apiClient';

const resolveClient = (tenantClientOrId) => {
  if (tenantClientOrId && typeof tenantClientOrId.get === 'function') {
    return tenantClientOrId;
  }
  return apiClient;
};

const triggerBlobDownload = (blobData, filename) => {
  const blob = blobData instanceof Blob ? blobData : new Blob([blobData], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const createAnalyticsService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);

  return {
    getOverview: async ({ startDate, endDate, compareMode = 'previous_period' }, signal) => {
      const res = await client.get('/restaurants/analytics/overview', {
        params: { startDate, endDate, compareMode },
        signal,
      });
      return res.data?.data;
    },
    getSales: async ({ startDate, endDate, granularity = 'day' }, signal) => {
      const res = await client.get('/restaurants/analytics/sales', {
        params: { startDate, endDate, granularity },
        signal,
      });
      return res.data?.data;
    },
    getOrders: async ({ startDate, endDate }, signal) => {
      const res = await client.get('/restaurants/analytics/orders', {
        params: { startDate, endDate },
        signal,
      });
      return res.data?.data;
    },
    getMenu: async ({ startDate, endDate, categoryId = null }, signal) => {
      const params = { startDate, endDate };
      if (categoryId) params.categoryId = categoryId;
      const res = await client.get('/restaurants/analytics/menu', { params, signal });
      return res.data?.data;
    },
    getSessionsAndService: async ({ startDate, endDate }, signal) => {
      const res = await client.get('/restaurants/analytics/sessions', {
        params: { startDate, endDate },
        signal,
      });
      return res.data?.data;
    },
    getReportOrders: async (params, signal) => {
      const res = await client.get('/restaurants/analytics/reports/orders', { params, signal });
      return res.data?.data;
    },
    exportCsv: async (reportType, params) => {
      const pathMap = {
        sales: '/restaurants/analytics/reports/sales/export.csv',
        orders: '/restaurants/analytics/reports/orders/export.csv',
        menu: '/restaurants/analytics/reports/menu/export.csv',
      };
      const endpoint = pathMap[reportType];
      if (!endpoint) throw new Error('Unsupported report type');
      const res = await client.get(endpoint, { params, responseType: 'blob' });
      const filename = `smartserve-${reportType}-${params.startDate}-to-${params.endDate}.csv`;
      triggerBlobDownload(res.data, filename);
    },
  };
};
