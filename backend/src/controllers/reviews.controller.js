import { extractGuestSessionTokenHeader } from '../validators/operations.validator.js';
import {
  assertReviewUuidParam,
  validateGuestSubmitReviewPayload,
  validateModerateReviewPayload,
  validateReviewFilterQuery,
  validateReviewResponsePayload,
  validateReviewSettingsPayload,
} from '../validators/reviews.validator.js';
import {
  getRestaurantReviewSettings,
  getReviewDashboardSummary,
  listRestaurantReviews,
  moderateRestaurantReview,
  updateRestaurantReviewSettings,
  upsertReviewResponse,
} from '../services/reviews.service.js';
import {
  getGuestSessionReviews,
  submitGuestOrderReview,
} from '../services/guestQr.service.js';

// ---- Staff (Owner & Manager) ----

export const getReviewSummaryHandler = async (req, res, next) => {
  try {
    const filter = validateReviewFilterQuery(req.query);
    const status = req.query.status ? filter.status : 'published';
    const data = await getReviewDashboardSummary(req.supabase, req.restaurantId, {
      startDate: filter.startDate,
      endDate: filter.endDate,
      status,
      rating: filter.rating,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listReviewsHandler = async (req, res, next) => {
  try {
    const filter = validateReviewFilterQuery(req.query);
    const data = await listRestaurantReviews(req.supabase, req.restaurantId, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const moderateReviewHandler = async (req, res, next) => {
  try {
    const reviewId = assertReviewUuidParam(req.params.reviewId, 'Review ID');
    const payload = validateModerateReviewPayload(req.body);
    const data = await moderateRestaurantReview(req.supabase, req.restaurantId, reviewId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const upsertReviewResponseHandler = async (req, res, next) => {
  try {
    const reviewId = assertReviewUuidParam(req.params.reviewId, 'Review ID');
    const { responseText } = validateReviewResponsePayload(req.body);
    const data = await upsertReviewResponse(req.supabase, req.restaurantId, reviewId, responseText);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getReviewSettingsHandler = async (req, res, next) => {
  try {
    const data = await getRestaurantReviewSettings(req.supabase, req.restaurantId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updateReviewSettingsHandler = async (req, res, next) => {
  try {
    const payload = validateReviewSettingsPayload(req.body);
    const data = await updateRestaurantReviewSettings(req.supabase, req.restaurantId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---- Public Guest QR Gateway ----

export const guestGetSessionReviewsHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const data = await getGuestSessionReviews(sessionToken);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestSubmitOrderReviewHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const payload = validateGuestSubmitReviewPayload(req.body);
    const data = await submitGuestOrderReview(sessionToken, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
