import { emitReviewPublished, emitReviewUpdated } from '../sockets/index.js';

export const getReviewDashboardSummary = async (
  userSupabase,
  restaurantId,
  { startDate = null, endDate = null, status = 'published', rating = null } = {}
) => {
  const { data, error } = await userSupabase.rpc('get_review_dashboard_summary', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_status: status,
    p_rating: rating,
  });
  if (error) throw error;
  return data;
};

export const listRestaurantReviews = async (
  userSupabase,
  restaurantId,
  { startDate = null, endDate = null, status = 'all', rating = null, search = null, limit = 50 } = {}
) => {
  const { data, error } = await userSupabase.rpc('list_restaurant_reviews', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_status: status,
    p_rating: rating,
    p_search: search,
    p_limit: limit,
  });
  if (error) throw error;
  return data;
};

export const moderateRestaurantReview = async (
  userSupabase,
  restaurantId,
  reviewId,
  { expectedVersion, newStatus, reason }
) => {
  const { data, error } = await userSupabase.rpc('moderate_restaurant_review', {
    p_restaurant_id: restaurantId,
    p_review_id: reviewId,
    p_expected_version: expectedVersion,
    p_new_status: newStatus,
    p_reason: reason,
  });
  if (error) throw error;

  if (data?.review) {
    if (data.review.reviewStatus === 'published') {
      emitReviewPublished(restaurantId, data.review);
    } else {
      emitReviewUpdated(restaurantId, data.review);
    }
  }
  return data;
};

export const upsertReviewResponse = async (userSupabase, restaurantId, reviewId, responseText) => {
  const { data, error } = await userSupabase.rpc('upsert_review_response', {
    p_restaurant_id: restaurantId,
    p_review_id: reviewId,
    p_response_text: responseText,
  });
  if (error) throw error;

  if (data?.response) {
    emitReviewUpdated(restaurantId, { id: reviewId, response: data.response });
  }
  return data;
};

export const getRestaurantReviewSettings = async (userSupabase, restaurantId) => {
  const { data, error } = await userSupabase.rpc('get_restaurant_review_settings', {
    p_restaurant_id: restaurantId,
  });
  if (error) throw error;
  return data;
};

export const updateRestaurantReviewSettings = async (
  userSupabase,
  restaurantId,
  { reviewsEnabled, googleReviewUrl, reviewAutoPublish, dimensionsEnabled }
) => {
  const { data, error } = await userSupabase.rpc('update_restaurant_review_settings', {
    p_restaurant_id: restaurantId,
    p_reviews_enabled: reviewsEnabled,
    p_google_review_url: googleReviewUrl,
    p_review_auto_publish: reviewAutoPublish,
    p_review_dimensions_enabled: dimensionsEnabled,
  });
  if (error) throw error;
  return data;
};
