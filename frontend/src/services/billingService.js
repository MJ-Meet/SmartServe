import { apiClient } from './apiClient';
export {
  BILL_STATUS_META,
  PAYMENT_METHOD_LABELS,
  buildPrintableInvoiceHtml,
  escapePrintHtml,
  formatBillingMoney,
  makeBillingUuid,
  validatePaymentInput,
} from '../utils/billingUtils';

const resolveClient = (tenantClientOrId) => {
  if (tenantClientOrId && typeof tenantClientOrId.get === 'function') {
    return tenantClientOrId;
  }
  return apiClient;
};

export const createBillingService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    listUnbilledSessions: async (signal) => {
      const res = await client.get('/restaurants/billing/unbilled-sessions', { signal });
      return res.data?.data?.sessions || [];
    },
    listBills: async (status = 'all', signal) => {
      const params = status && status !== 'all' ? { status } : undefined;
      const res = await client.get('/restaurants/billing/bills', { params, signal });
      return res.data?.data?.bills || [];
    },
    generateBill: async (payload) => {
      const res = await client.post('/restaurants/billing/bills', payload);
      return res.data?.data;
    },
    getBillDetail: async (billId, signal) => {
      const res = await client.get(`/restaurants/billing/bills/${billId}`, { signal });
      return res.data?.data;
    },
    cancelBill: async (billId, { expectedVersion, reason }) => {
      const res = await client.post(`/restaurants/billing/bills/${billId}/cancel`, {
        expectedVersion,
        reason,
      });
      return res.data?.data;
    },
    recordManualPayment: async (billId, payload) => {
      const res = await client.post(`/restaurants/billing/bills/${billId}/payments/manual`, payload);
      return res.data?.data;
    },
    initiateOnlinePayment: async (billId, payload) => {
      const res = await client.post(`/restaurants/billing/bills/${billId}/payments/online`, payload);
      return res.data?.data;
    },
    createRefund: async (payload) => {
      const res = await client.post('/restaurants/billing/refunds', payload);
      return res.data?.data;
    },
  };
};
