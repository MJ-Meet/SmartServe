import { apiClient } from './apiClient';
export {
  RATING_LABELS,
  REVIEW_STATUS_META,
  isValidGoogleReviewUrl,
  makeReviewUuid,
  resolveReviewDatePreset,
  validateReviewDraft,
} from '../utils/reviewsUtils';

const resolveClient = (tenantClientOrId) => {
  if (tenantClientOrId && typeof tenantClientOrId.get === 'function') {
    return tenantClientOrId;
  }
  return apiClient;
};

export const createReviewsService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    getSummary: async (params = {}, signal) => {
      const res = await client.get('/restaurants/reviews/summary', { params, signal });
      return res.data?.data;
    },
    listReviews: async (params = {}, signal) => {
      const res = await client.get('/restaurants/reviews', { params, signal });
      return res.data?.data?.reviews || [];
    },
    moderateReview: async (reviewId, { expectedVersion, newStatus, reason }) => {
      const res = await client.post(`/restaurants/reviews/${reviewId}/moderate`, {
        expectedVersion,
        newStatus,
        reason,
      });
      return res.data?.data;
    },
    saveResponse: async (reviewId, responseText) => {
      const res = await client.put(`/restaurants/reviews/${reviewId}/response`, { responseText });
      return res.data?.data;
    },
    getSettings: async (signal) => {
      const res = await client.get('/restaurants/reviews/settings', { signal });
      return res.data?.data?.settings;
    },
    updateSettings: async (payload) => {
      const res = await client.patch('/restaurants/reviews/settings', payload);
      return res.data?.data?.settings;
    },
  };
};
