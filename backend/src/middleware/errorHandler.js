import { env } from '../config/env.js';

/**
 * Explicit catalog for Migration 001 & 002 PostgreSQL P0001 (raise_exception) errors,
 * keyed by the deterministic machine-readable HINT emitted by triggers and RPCs.
 * Unrecognized P0001 exceptions fall back to a safe generic 400 response.
 */
const P0001_HINT_MAP = Object.freeze({
  LAST_ACTIVE_OWNER_REQUIRED: {
    statusCode: 409,
    code: 'LAST_ACTIVE_OWNER_REQUIRED',
    message: 'Every restaurant must retain at least one active owner',
  },
  ACTIVE_MEMBERSHIPS_EXIST: {
    statusCode: 409,
    code: 'ACTIVE_MEMBERSHIPS_EXIST',
    message: 'Offboard the user from all active restaurants before deactivating or deleting the profile',
  },
  TARGET_PROFILE_INACTIVE: {
    statusCode: 409,
    code: 'TARGET_PROFILE_INACTIVE',
    message: 'Cannot create or activate a membership for a deactivated user profile',
  },
  ACTIVE_OWNER_REQUIRED: {
    statusCode: 409,
    code: 'ACTIVE_OWNER_REQUIRED',
    message: 'Cannot reactivate a restaurant without at least one active owner',
  },
  RESTAURANT_NOT_FOUND: {
    statusCode: 404,
    code: 'RESTAURANT_NOT_FOUND',
    message: 'The requested restaurant was not found',
  },
  ACTIVE_MEMBERSHIP_NOT_FOUND: {
    statusCode: 404,
    code: 'ACTIVE_MEMBERSHIP_NOT_FOUND',
    message: 'No active membership was found for this restaurant',
  },
  LIFETIME_CREATION_QUOTA_EXCEEDED: {
    statusCode: 403,
    code: 'LIFETIME_CREATION_QUOTA_EXCEEDED',
    message: 'This account has reached the maximum number of restaurants that can be created.',
  },
  ROLLING_CREATION_QUOTA_EXCEEDED: {
    statusCode: 429,
    code: 'ROLLING_CREATION_QUOTA_EXCEEDED',
    message: 'You have reached the temporary restaurant creation limit. Please try again later.',
  },
  IDEMPOTENCY_KEY_CONFLICT: {
    statusCode: 409,
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    message: 'This request identifier was already used with different onboarding details.',
  },
  ONBOARDING_RESTAURANT_DELETED: {
    statusCode: 410,
    code: 'ONBOARDING_RESTAURANT_DELETED',
    message: 'The restaurant created by this onboarding request no longer exists.',
  },
  ALREADY_RESTAURANT_MEMBER: {
    statusCode: 409,
    code: 'ALREADY_RESTAURANT_MEMBER',
    message: 'This user is already an active member of this restaurant.',
  },
  DUPLICATE_PENDING_INVITATION: {
    statusCode: 409,
    code: 'DUPLICATE_PENDING_INVITATION',
    message: 'An active pending invitation already exists for this email address.',
  },
  RESTAURANT_INVITATION_QUOTA_EXCEEDED: {
    statusCode: 429,
    code: 'RESTAURANT_INVITATION_QUOTA_EXCEEDED',
    message: 'This restaurant has reached the maximum number of pending staff invitations.',
  },
  INVITER_INVITATION_QUOTA_EXCEEDED: {
    statusCode: 429,
    code: 'INVITER_INVITATION_QUOTA_EXCEEDED',
    message: 'You have reached the hourly limit for creating staff invitations. Please try again later.',
  },
  INVITATION_NOT_FOUND: {
    statusCode: 404,
    code: 'INVITATION_NOT_FOUND',
    message: 'The requested invitation was not found for this restaurant.',
  },
  INVITATION_INVALID: {
    statusCode: 404,
    code: 'INVITATION_INVALID',
    message: 'This invitation link is invalid or no longer available.',
  },
  INVITATION_EXPIRED: {
    statusCode: 410,
    code: 'INVITATION_EXPIRED',
    message: 'This invitation link has expired. Ask a restaurant administrator for a new invitation.',
  },
  INVITATION_REVOKED: {
    statusCode: 410,
    code: 'INVITATION_REVOKED',
    message: 'This invitation has been revoked or replaced.',
  },
  INVITATION_ALREADY_ACCEPTED: {
    statusCode: 409,
    code: 'INVITATION_ALREADY_ACCEPTED',
    message: 'This invitation has already been accepted.',
  },
  MEMBERSHIP_NOT_FOUND: {
    statusCode: 404,
    code: 'MEMBERSHIP_NOT_FOUND',
    message: 'The requested staff membership was not found for this restaurant.',
  },
  MEMBERSHIP_INACTIVE: {
    statusCode: 409,
    code: 'MEMBERSHIP_INACTIVE',
    message: 'This staff membership is already inactive.',
  },
  SETTINGS_VERSION_CONFLICT: {
    statusCode: 409,
    code: 'SETTINGS_VERSION_CONFLICT',
    message:
      'Restaurant settings were updated by another session. Reload the latest values before saving your changes.',
  },
  STORAGE_OBJECT_MISSING: {
    statusCode: 400,
    code: 'STORAGE_OBJECT_MISSING',
    message: 'The uploaded menu image could not be verified in secure storage.',
  },
  STORAGE_OBJECT_MISMATCH: {
    statusCode: 409,
    code: 'STORAGE_OBJECT_MISMATCH',
    message: 'Uploaded storage object metadata does not match the verified image record.',
  },
  INVALID_MEDIA_STATE_TRANSITION: {
    statusCode: 409,
    code: 'INVALID_MEDIA_STATE_TRANSITION',
    message: 'The requested media lifecycle state transition is not permitted.',
  },
  STORAGE_OBJECT_STILL_EXISTS: {
    statusCode: 409,
    code: 'STORAGE_OBJECT_STILL_EXISTS',
    message: 'Media cannot be marked deleted while the object still exists in storage.',
  },
  MENU_ITEM_NOT_FOUND: {
    statusCode: 404,
    code: 'MENU_ITEM_NOT_FOUND',
    message: 'The requested menu item was not found for this restaurant.',
  },
  MENU_CATEGORY_NOT_FOUND: {
    statusCode: 404,
    code: 'MENU_CATEGORY_NOT_FOUND',
    message: 'The requested menu category was not found for this restaurant.',
  },
  MEDIA_NOT_FOUND: {
    statusCode: 404,
    code: 'MEDIA_NOT_FOUND',
    message: 'The requested menu image record was not found for this restaurant.',
  },
  MENU_VERSION_CONFLICT: {
    statusCode: 409,
    code: 'MENU_VERSION_CONFLICT',
    message: 'This menu record was updated by another session. Reload the latest state and try again.',
  },
  CATEGORY_CONTAINS_ACTIVE_ITEMS: {
    statusCode: 409,
    code: 'CATEGORY_CONTAINS_ACTIVE_ITEMS',
    message: 'Archive or move active dishes in this category before archiving the category.',
  },
  CURRENCY_CHANGE_RESTRICTED: {
    statusCode: 409,
    code: 'CURRENCY_CHANGE_RESTRICTED',
    message: 'Restaurant currency cannot be changed after menu items have been created.',
  },
  MENU_CATEGORY_ARCHIVED: {
    statusCode: 409,
    code: 'MENU_CATEGORY_ARCHIVED',
    message: 'This menu category is archived. Restore it before modifying or adding dishes.',
  },
  MENU_CATEGORY_NOT_ARCHIVED: {
    statusCode: 409,
    code: 'MENU_CATEGORY_NOT_ARCHIVED',
    message: 'This menu category is already active.',
  },
  MENU_ITEM_ARCHIVED: {
    statusCode: 409,
    code: 'MENU_ITEM_ARCHIVED',
    message: 'This menu item is archived. Restore it before editing or attaching images.',
  },
  INVALID_ORDER_TRANSITION: {
    statusCode: 409,
    code: 'INVALID_ORDER_TRANSITION',
    message: 'This order cannot transition to the requested status.',
  },
  INVALID_SERVICE_REQUEST_TRANSITION: {
    statusCode: 409,
    code: 'INVALID_SERVICE_REQUEST_TRANSITION',
    message: 'This service request cannot transition to the requested status.',
  },
  SERVICE_REQUEST_COOLDOWN: {
    statusCode: 429,
    code: 'SERVICE_REQUEST_COOLDOWN',
    message: 'A similar request was just sent. Our team has been notified.',
  },
  SERVICE_REQUEST_LIMIT_EXCEEDED: {
    statusCode: 429,
    code: 'SERVICE_REQUEST_LIMIT_EXCEEDED',
    message: 'You have reached the maximum number of open service requests for this table session.',
  },
  MENU_ITEM_NOT_ARCHIVED: {
    statusCode: 409,
    code: 'MENU_ITEM_NOT_ARCHIVED',
    message: 'This menu item is already active.',
  },
  MEDIA_STILL_ATTACHED: {
    statusCode: 409,
    code: 'MEDIA_STILL_ATTACHED',
    message: 'Actively attached menu media cannot be marked cleaned up.',
  },
  UPLOAD_RESERVATION_EXPIRED: {
    statusCode: 409,
    code: 'UPLOAD_RESERVATION_EXPIRED',
    message: 'This image upload reservation expired. Please try uploading the image again.',
  },
  STORAGE_QUOTA_EXCEEDED: {
    statusCode: 429,
    code: 'STORAGE_QUOTA_EXCEEDED',
    message: 'Menu image upload or storage quota exceeded. Try again later or remove unused images.',
  },
  NO_UNBILLED_ORDERS: {
    statusCode: 409,
    code: 'NO_UNBILLED_ORDERS',
    message: 'This dining session has no eligible unbilled orders to invoice.',
  },
  BILL_CANNOT_CANCEL: {
    statusCode: 409,
    code: 'BILL_CANNOT_CANCEL',
    message: 'Only issued bills with zero payments can be cancelled.',
  },
  BILL_NOT_PAYABLE: {
    statusCode: 409,
    code: 'BILL_NOT_PAYABLE',
    message: 'This bill is not in a payable state.',
  },
  OVERPAYMENT_NOT_ALLOWED: {
    statusCode: 409,
    code: 'OVERPAYMENT_NOT_ALLOWED',
    message: 'Payment amount exceeds the remaining balance due on this bill.',
  },
  PAYMENT_NOT_REFUNDABLE: {
    statusCode: 409,
    code: 'PAYMENT_NOT_REFUNDABLE',
    message: 'Only succeeded payments can be refunded.',
  },
  REFUND_EXCEEDS_BALANCE: {
    statusCode: 409,
    code: 'REFUND_EXCEEDS_BALANCE',
    message: 'Refund amount exceeds the remaining refundable amount for this payment.',
  },
  WEBHOOK_AMOUNT_MISMATCH: {
    statusCode: 409,
    code: 'WEBHOOK_AMOUNT_MISMATCH',
    message: 'Webhook payment amount or currency does not match the initiated payment.',
  },
  INSUFFICIENT_INVENTORY_STOCK: {
    statusCode: 409,
    code: 'INSUFFICIENT_INVENTORY_STOCK',
    message: 'Insufficient ingredient stock to complete this operation.',
  },
  INVENTORY_ITEM_IN_USE: {
    statusCode: 409,
    code: 'INVENTORY_ITEM_IN_USE',
    message: 'Remove this ingredient from active menu recipes before archiving it.',
  },
  INVENTORY_ITEM_ARCHIVED: {
    statusCode: 409,
    code: 'INVENTORY_ITEM_ARCHIVED',
    message: 'Cannot modify stock or link recipes for an archived inventory item.',
  },
  ORDER_NOT_ELIGIBLE_FOR_REVIEW: {
    statusCode: 409,
    code: 'ORDER_NOT_ELIGIBLE_FOR_REVIEW',
    message: 'Reviews can only be submitted after an order has been served.',
  },
  INVALID_REVIEW_TRANSITION: {
    statusCode: 409,
    code: 'INVALID_REVIEW_TRANSITION',
    message: 'This review is already in the requested moderation status.',
  },
});

const FORBIDDEN_HINT_MAP = Object.freeze({
  UNCONFIRMED_EMAIL: {
    statusCode: 403,
    code: 'UNCONFIRMED_EMAIL',
    message: 'Please confirm your email address before continuing.',
  },
  ACCOUNT_SUSPENDED: {
    statusCode: 403,
    code: 'ACCOUNT_SUSPENDED',
    message: 'This account is suspended and cannot perform this action.',
  },
  PROFILE_DEACTIVATED: {
    statusCode: 403,
    code: 'PROFILE_DEACTIVATED',
    message: 'Your SmartServe profile is deactivated and cannot perform this action.',
  },
  ONBOARDING_REPLAY_UNAUTHORIZED: {
    statusCode: 403,
    code: 'ONBOARDING_REPLAY_UNAUTHORIZED',
    message: 'You no longer have active membership access to the restaurant from this request.',
  },
  ROLE_NOT_PERMITTED: {
    statusCode: 403,
    code: 'ROLE_NOT_PERMITTED',
    message: 'The requested role is not permitted for this operation.',
  },
  INSUFFICIENT_ROLE: {
    statusCode: 403,
    code: 'INSUFFICIENT_ROLE',
    message: 'Your current restaurant role does not permit this staff management action.',
  },
  RESTAURANT_ACCESS_DENIED: {
    statusCode: 403,
    code: 'RESTAURANT_ACCESS_DENIED',
    message: 'You do not have active access to this restaurant.',
  },
  RESTAURANT_INACTIVE: {
    statusCode: 403,
    code: 'RESTAURANT_INACTIVE',
    message: 'This restaurant is currently inactive.',
  },
  INVITATION_EMAIL_MISMATCH: {
    statusCode: 403,
    code: 'INVITATION_EMAIL_MISMATCH',
    message: 'This invitation was issued for a different email address than your signed-in account.',
  },
  INVITER_AUTHORITY_REVOKED: {
    statusCode: 403,
    code: 'INVITER_AUTHORITY_REVOKED',
    message: 'The administrator who issued this invitation no longer holds authority for this role. Ask an active owner or manager for a new invitation.',
  },
  SELF_MODIFICATION_FORBIDDEN: {
    statusCode: 403,
    code: 'SELF_MODIFICATION_FORBIDDEN',
    message: 'You cannot modify or revoke your own membership through staff administration.',
  },
  INVALID_QR_TOKEN: {
    statusCode: 404,
    code: 'INVALID_QR_TOKEN',
    message: 'This table QR code is invalid or no longer recognized.',
  },
  INVALID_GUEST_SESSION: {
    statusCode: 401,
    code: 'INVALID_GUEST_SESSION',
    message: 'Your table dining session is invalid. Please scan the table QR code again.',
  },
  SESSION_EXPIRED: {
    statusCode: 401,
    code: 'SESSION_EXPIRED',
    message: 'Your table dining session has expired. Please scan the table QR code again.',
  },
  TABLE_INACTIVE: {
    statusCode: 403,
    code: 'TABLE_INACTIVE',
    message: 'This table is currently inactive or its QR code has been rotated.',
  },
  REVIEWS_DISABLED: {
    statusCode: 403,
    code: 'REVIEWS_DISABLED',
    message: 'Customer feedback is currently disabled for this restaurant.',
  },
  INSUFFICIENT_ROLE: {
    statusCode: 403,
    code: 'INSUFFICIENT_ROLE',
    message: 'Your restaurant role does not have permission for this action.',
  },
});

const VALIDATION_22023_HINT_MAP = Object.freeze({
  INVALID_REQUEST_ID: {
    statusCode: 400,
    code: 'INVALID_REQUEST_ID',
    message: 'A valid UUID request identifier is required',
  },
  INVALID_RECIPIENT_EMAIL: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'A valid recipient email address is required',
  },
  UNSUPPORTED_CURRENCY: {
    statusCode: 400,
    code: 'UNSUPPORTED_CURRENCY',
    message: 'The selected currency code is not supported.',
  },
  INVALID_TIMEZONE: {
    statusCode: 400,
    code: 'INVALID_TIMEZONE',
    message: 'Please provide a valid IANA timezone identifier.',
  },
  INVALID_TAX_RATE: {
    statusCode: 400,
    code: 'INVALID_TAX_RATE',
    message: 'Tax rate must be between 0 and 100.',
  },
  INVALID_ALLERGEN: {
    statusCode: 400,
    code: 'INVALID_ALLERGEN',
    message: 'One or more allergen values are unsupported or duplicated.',
  },
  IMAGE_TOO_LARGE: {
    statusCode: 413,
    code: 'IMAGE_TOO_LARGE',
    message: 'Image file size exceeds the 5 MB maximum limit.',
  },
  INVALID_CURRENCY_PRECISION: {
    statusCode: 400,
    code: 'INVALID_CURRENCY_PRECISION',
    message: 'Price decimal precision is not permitted for this restaurant currency.',
  },
  INVALID_MENU_PRICE: {
    statusCode: 400,
    code: 'INVALID_MENU_PRICE',
    message: 'Menu item price must be a valid non-negative monetary amount.',
  },
  INVALID_CATEGORY_NAME: {
    statusCode: 400,
    code: 'INVALID_CATEGORY_NAME',
    message: 'Category name must be between 1 and 80 characters.',
  },
  INVALID_CATEGORY_ORDER: {
    statusCode: 400,
    code: 'INVALID_CATEGORY_ORDER',
    message: 'Submitted category order payload is invalid or incomplete.',
  },
  INVALID_VARIANT_CONFIGURATION: {
    statusCode: 400,
    code: 'INVALID_VARIANT_CONFIGURATION',
    message: 'One or more menu item variants are invalid.',
  },
  INVALID_MODIFIER_CONFIGURATION: {
    statusCode: 400,
    code: 'INVALID_MODIFIER_CONFIGURATION',
    message: 'One or more menu modifier groups or options are invalid.',
  },
  INVALID_IMAGE_DIMENSIONS: {
    statusCode: 400,
    code: 'INVALID_IMAGE_DIMENSIONS',
    message: 'Image dimensions are invalid or exceed allowed limits.',
  },
  INVALID_IMAGE: {
    statusCode: 400,
    code: 'INVALID_IMAGE',
    message: 'Image payload or content checksum is invalid.',
  },
  INVALID_VERSION: {
    statusCode: 400,
    code: 'INVALID_VERSION',
    message: 'A valid positive version integer is required.',
  },
  INVALID_SETTINGS_VERSION: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_RESTAURANT_NAME: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_DESCRIPTION: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_CONTACT_EMAIL: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_CONTACT_PHONE: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_ADDRESS: {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'One or more restaurant settings fields failed validation.',
  },
  INVALID_TABLE_NUMBER: {
    statusCode: 400,
    code: 'INVALID_TABLE_NUMBER',
    message: 'Table number must be between 1 and 30 characters.',
  },
  INVALID_TABLE_DISPLAY_NAME: {
    statusCode: 400,
    code: 'INVALID_TABLE_DISPLAY_NAME',
    message: 'Table display name cannot exceed 60 characters.',
  },
  INVALID_SEATING_CAPACITY: {
    statusCode: 400,
    code: 'INVALID_SEATING_CAPACITY',
    message: 'Seating capacity must be between 1 and 50.',
  },
  INVALID_IDEMPOTENCY_KEY: {
    statusCode: 400,
    code: 'INVALID_IDEMPOTENCY_KEY',
    message: 'A valid UUID idempotency key is required.',
  },
  INVALID_ORDER_ITEMS: {
    statusCode: 400,
    code: 'INVALID_ORDER_ITEMS',
    message: 'Order must contain between 1 and 30 valid line items.',
  },
  INVALID_ITEM_QUANTITY: {
    statusCode: 400,
    code: 'INVALID_ITEM_QUANTITY',
    message: 'Item quantity must be between 1 and 50.',
  },
  INVALID_ITEM_INSTRUCTIONS: {
    statusCode: 400,
    code: 'INVALID_ITEM_INSTRUCTIONS',
    message: 'Item instructions cannot exceed 250 characters.',
  },
  INVALID_CUSTOMER_NOTES: {
    statusCode: 400,
    code: 'INVALID_CUSTOMER_NOTES',
    message: 'Order notes cannot exceed 300 characters.',
  },
  ITEM_UNAVAILABLE: {
    statusCode: 409,
    code: 'ITEM_UNAVAILABLE',
    message: 'One or more selected menu items are currently unavailable.',
  },
  VARIANT_UNAVAILABLE: {
    statusCode: 409,
    code: 'VARIANT_UNAVAILABLE',
    message: 'Selected dish portion variant is currently unavailable.',
  },
  MODIFIER_UNAVAILABLE: {
    statusCode: 409,
    code: 'MODIFIER_UNAVAILABLE',
    message: 'One or more selected add-on options are currently unavailable.',
  },
  MODIFIER_SELECTION_INVALID: {
    statusCode: 400,
    code: 'MODIFIER_SELECTION_INVALID',
    message: 'Selected add-ons do not satisfy the dish customization requirements.',
  },
  INVALID_ORDER_STATUS: {
    statusCode: 400,
    code: 'INVALID_ORDER_STATUS',
    message: 'The requested order status is invalid.',
  },
  REJECTION_REASON_REQUIRED: {
    statusCode: 400,
    code: 'REJECTION_REASON_REQUIRED',
    message: 'A reason is required when rejecting an order.',
  },
  INVALID_SERVICE_REQUEST_TYPE: {
    statusCode: 400,
    code: 'INVALID_SERVICE_REQUEST_TYPE',
    message: 'Invalid service request type.',
  },
  CUSTOM_MESSAGE_REQUIRED: {
    statusCode: 400,
    code: 'CUSTOM_MESSAGE_REQUIRED',
    message: 'Please provide a short message for a custom service request.',
  },
  INVALID_CUSTOM_MESSAGE: {
    statusCode: 400,
    code: 'INVALID_CUSTOM_MESSAGE',
    message: 'Service request message cannot exceed 200 characters.',
  },
  INVALID_SERVICE_REQUEST_STATUS: {
    statusCode: 400,
    code: 'INVALID_SERVICE_REQUEST_STATUS',
    message: 'Invalid service request status.',
  },
  INVALID_ASSIGNEE: {
    statusCode: 400,
    code: 'INVALID_ASSIGNEE',
    message: 'Assigned staff member must be an active waiter, manager, or owner of this restaurant.',
  },
  INVALID_DATE_RANGE: {
    statusCode: 400,
    code: 'INVALID_DATE_RANGE',
    message: 'Please provide a valid YYYY-MM-DD date range.',
  },
  DATE_RANGE_TOO_LARGE: {
    statusCode: 400,
    code: 'DATE_RANGE_TOO_LARGE',
    message: 'Analytics date range cannot exceed 366 days.',
  },
  INVALID_COMPARE_MODE: {
    statusCode: 400,
    code: 'INVALID_COMPARE_MODE',
    message: 'Unsupported comparison period mode.',
  },
  INVALID_GRANULARITY: {
    statusCode: 400,
    code: 'INVALID_GRANULARITY',
    message: 'Granularity must be day, week, or month.',
  },
  INVALID_DISCOUNT: {
    statusCode: 400,
    code: 'INVALID_DISCOUNT',
    message: 'Discount amount cannot be negative.',
  },
  DISCOUNT_EXCEEDS_SUBTOTAL: {
    statusCode: 400,
    code: 'DISCOUNT_EXCEEDS_SUBTOTAL',
    message: 'Discount amount cannot exceed the bill subtotal.',
  },
  INVALID_SERVICE_CHARGE: {
    statusCode: 400,
    code: 'INVALID_SERVICE_CHARGE',
    message: 'Service charge percentage must be between 0 and 30.',
  },
  INVALID_PAYMENT_METHOD: {
    statusCode: 400,
    code: 'INVALID_PAYMENT_METHOD',
    message: 'The selected payment method is not permitted for this operation.',
  },
  INVALID_PAYMENT_AMOUNT: {
    statusCode: 400,
    code: 'INVALID_PAYMENT_AMOUNT',
    message: 'Payment amount must be greater than zero.',
  },
  INVALID_REFUND_INPUT: {
    statusCode: 400,
    code: 'INVALID_REFUND_INPUT',
    message: 'A positive refund amount and non-empty reason are required.',
  },
  INVALID_INVENTORY_NAME: {
    statusCode: 400,
    code: 'INVALID_INVENTORY_NAME',
    message: 'Inventory item name must be between 1 and 120 characters.',
  },
  INVALID_INVENTORY_UNIT: {
    statusCode: 400,
    code: 'INVALID_INVENTORY_UNIT',
    message: 'Unsupported measurement unit. Use kg, g, l, ml, pcs, or unit.',
  },
  INCOMPATIBLE_INVENTORY_UNIT: {
    statusCode: 400,
    code: 'INCOMPATIBLE_INVENTORY_UNIT',
    message: 'Recipe unit is not compatible with the ingredient stock unit.',
  },
  INVALID_INVENTORY_QUANTITY: {
    statusCode: 400,
    code: 'INVALID_INVENTORY_QUANTITY',
    message: 'Inventory quantity, minimum stock, or cost value is invalid.',
  },
  INVALID_MOVEMENT_TYPE: {
    statusCode: 400,
    code: 'INVALID_MOVEMENT_TYPE',
    message: 'Unsupported stock movement type.',
  },
  MOVEMENT_REASON_REQUIRED: {
    statusCode: 400,
    code: 'MOVEMENT_REASON_REQUIRED',
    message: 'A clear reason (2-250 characters) is required for every stock adjustment.',
  },
  INVALID_RECIPE_PAYLOAD: {
    statusCode: 400,
    code: 'INVALID_RECIPE_PAYLOAD',
    message: 'Recipe ingredients payload is invalid.',
  },
  INVALID_REVIEW_RATING: {
    statusCode: 400,
    code: 'INVALID_REVIEW_RATING',
    message: 'Ratings must be integers between 1 and 5.',
  },
  INVALID_REVIEW_TEXT: {
    statusCode: 400,
    code: 'INVALID_REVIEW_TEXT',
    message: 'Review title, feedback, or response text length is invalid.',
  },
  INVALID_REVIEW_STATUS: {
    statusCode: 400,
    code: 'INVALID_REVIEW_STATUS',
    message: 'Moderation target status must be published, hidden, or flagged.',
  },
  MODERATION_REASON_REQUIRED: {
    statusCode: 400,
    code: 'MODERATION_REASON_REQUIRED',
    message: 'A moderation reason (2-250 characters) is required.',
  },
  INVALID_GOOGLE_REVIEW_URL: {
    statusCode: 400,
    code: 'INVALID_GOOGLE_REVIEW_URL',
    message: 'Google review URL must be a valid HTTPS link.',
  },
});

const sanitizeLogText = (raw) =>
  String(raw ?? '')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){0,2}\b/g, '[REDACTED_JWT]')
    .replace(/\bsb_secret_[A-Za-z0-9_-]+\b/g, '[REDACTED_SECRET]');

const parseRetryAfterSeconds = (rawDetail) => {
  if (typeof rawDetail !== 'string') return null;
  const match = rawDetail.match(/retry_after_seconds=(\d+)/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const isTransientNetworkError = (err) => {
  const code = typeof err?.code === 'string' ? err.code : '';
  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'PGRST000' ||
    code === 'PGRST001' ||
    code === 'PGRST002'
  ) {
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('networkerror') || msg.includes('socket hang up');
};

const mapPostgresError = (err) => {
  const code = typeof err.code === 'string' ? err.code : '';
  const hint = typeof err.hint === 'string' ? err.hint.trim() : '';
  const rawDetail =
    typeof err.details === 'string'
      ? err.details
      : typeof err.detail === 'string'
        ? err.detail
        : '';

  if (isTransientNetworkError(err)) {
    return {
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'SmartServe is temporarily unable to reach the database. You may safely retry.',
      details: null,
    };
  }

  switch (code) {
    case '23505':
      if (hint === 'DUPLICATE_SLUG' || err.constraint === 'uq_restaurants_slug') {
        return {
          statusCode: 409,
          code: 'DUPLICATE_SLUG',
          message: 'This restaurant URL slug is already in use. Please choose another slug.',
          details: null,
        };
      }
      if (hint === 'TABLE_NUMBER_DUPLICATE' || err.constraint === 'uq_restaurant_tables_number_per_restaurant') {
        return {
          statusCode: 409,
          code: 'TABLE_NUMBER_DUPLICATE',
          message: 'A table with this number already exists in this restaurant.',
          details: null,
        };
      }
      if (hint === 'DUPLICATE_INVENTORY_ITEM') {
        return {
          statusCode: 409,
          code: 'DUPLICATE_INVENTORY_ITEM',
          message: 'An active inventory item with this name already exists.',
          details: null,
        };
      }
      if (hint === 'DUPLICATE_ORDER_REVIEW') {
        return {
          statusCode: 409,
          code: 'DUPLICATE_ORDER_REVIEW',
          message: 'A review has already been submitted for this order.',
          details: null,
        };
      }
      return {
        statusCode: 409,
        code: 'DUPLICATE_RESOURCE',
        message: 'A resource with the same unique identifier already exists',
        details: null,
      };
    case '23503':
      return {
        statusCode: 400,
        code: 'FOREIGN_KEY_VIOLATION',
        message: 'A referenced resource does not exist or cannot be linked',
        details: null,
      };
    case '23502':
    case '23514':
    case '22023': {
      const validationMapped = VALIDATION_22023_HINT_MAP[hint];
      if (validationMapped) {
        return {
          statusCode: validationMapped.statusCode,
          code: validationMapped.code,
          message: validationMapped.message,
          details: null,
        };
      }
      if (err.constraint === 'chk_menu_items_allergens_canonical') {
        return {
          statusCode: 400,
          code: 'INVALID_ALLERGEN',
          message: 'One or more allergen values are unsupported or duplicated.',
          details: null,
        };
      }
      return {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Request data failed database validation constraints',
        details: null,
      };
    }
    case '22P02':
      return {
        statusCode: 400,
        code: 'INVALID_IDENTIFIER',
        message: 'An invalid identifier or parameter format was provided',
        details: null,
      };
    case '42501': {
      const forbiddenMapped = FORBIDDEN_HINT_MAP[hint];
      if (forbiddenMapped) {
        return {
          statusCode: forbiddenMapped.statusCode,
          code: forbiddenMapped.code,
          message: forbiddenMapped.message,
          details: null,
        };
      }
      return {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to perform this operation',
        details: null,
      };
    }
    case '40P01':
    case '40001':
      if (hint === 'TABLE_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'TABLE_VERSION_CONFLICT',
          message: 'This table was updated by another session. Reload and try again.',
          details: null,
        };
      }
      if (hint === 'ORDER_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'ORDER_VERSION_CONFLICT',
          message: 'This order was updated by another staff member. Refreshing latest state.',
          details: null,
        };
      }
      if (hint === 'SERVICE_REQUEST_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'SERVICE_REQUEST_VERSION_CONFLICT',
          message: 'This service request was updated by another staff member. Refreshing latest state.',
          details: null,
        };
      }
      if (hint === 'BILL_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'BILL_VERSION_CONFLICT',
          message: 'This bill was updated by another staff member. Refreshing latest state.',
          details: null,
        };
      }
      if (hint === 'INVENTORY_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'INVENTORY_VERSION_CONFLICT',
          message: 'This inventory item was modified by another session. Refresh and try again.',
          details: null,
        };
      }
      if (hint === 'REVIEW_VERSION_CONFLICT') {
        return {
          statusCode: 409,
          code: 'REVIEW_VERSION_CONFLICT',
          message: 'This review was updated in another session. Refresh and try again.',
          details: null,
        };
      }
      return {
        statusCode: 409,
        code: 'CONCURRENT_MODIFICATION',
        message: 'A concurrent update conflict occurred. Please retry the operation',
        details: null,
      };
    case 'P0002':
      if (hint === 'TABLE_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'TABLE_NOT_FOUND',
          message: 'The requested table was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'ORDER_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'ORDER_NOT_FOUND',
          message: 'The requested order was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'SERVICE_REQUEST_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'SERVICE_REQUEST_NOT_FOUND',
          message: 'The requested service request was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'BILL_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'BILL_NOT_FOUND',
          message: 'The requested bill was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'PAYMENT_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'PAYMENT_NOT_FOUND',
          message: 'The requested payment was not found.',
          details: null,
        };
      }
      if (hint === 'SESSION_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'SESSION_NOT_FOUND',
          message: 'The requested dining session was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'INVENTORY_ITEM_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'INVENTORY_ITEM_NOT_FOUND',
          message: 'The requested inventory item was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'REVIEW_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'REVIEW_NOT_FOUND',
          message: 'The requested review was not found in this restaurant.',
          details: null,
        };
      }
      if (hint === 'RESTAURANT_NOT_FOUND') {
        return {
          statusCode: 404,
          code: 'RESTAURANT_NOT_FOUND',
          message: 'The requested restaurant was not found.',
          details: null,
        };
      }
      return {
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'The requested resource was not found',
        details: null,
      };
    case 'PGRST116':
      return {
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'The requested resource was not found',
        details: null,
      };
    case 'PGRST202':
    case 'PGRST205':
    case '42P01':
    case '42883':
      return {
        statusCode: 503,
        code: 'DATABASE_MIGRATION_REQUIRED',
        message:
          'This feature requires a pending database migration that has not been applied to the active Supabase project yet.',
        details: null,
      };
    case 'P0001': {
      const mapped = P0001_HINT_MAP[hint];
      if (mapped) {
        const retryAfterSeconds =
          hint === 'ROLLING_CREATION_QUOTA_EXCEEDED' ? parseRetryAfterSeconds(rawDetail) : null;
        return {
          statusCode: mapped.statusCode,
          code: mapped.code,
          message: mapped.message,
          details: retryAfterSeconds ? { retryAfterSeconds } : null,
        };
      }
      return {
        statusCode: 400,
        code: 'DATABASE_RULE_VIOLATION',
        message: 'The requested operation violated a database rule',
        details: null,
      };
    }
    default:
      return null;
  }
};

/**
 * Normalizes known Express, PostgreSQL, PostgREST, and Supabase Auth errors into
 * predictable, sanitized HTTP error payloads without leaking internals or secrets.
 */
const normalizeError = (err) => {
  if (err.type === 'entity.parse.failed') {
    return {
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Malformed JSON in request body',
      details: null,
    };
  }

  if (err.isOperational) {
    return {
      statusCode: err.statusCode || 500,
      code: err.code || 'APPLICATION_ERROR',
      message: err.message,
      details: err.details || null,
    };
  }

  const pgMapped = mapPostgresError(err);
  if (pgMapped) {
    return pgMapped;
  }

  if (err.__isAuthError === true || err.name === 'AuthApiError') {
    const allowedAuthStatuses = [400, 401, 403, 429];
    const statusCode = allowedAuthStatuses.includes(err.status) ? err.status : 401;
    return {
      statusCode,
      code: 'AUTHENTICATION_FAILED',
      message: statusCode === 429 ? 'Too many authentication attempts' : 'Authentication failed',
      details: null,
    };
  }

  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected server error occurred',
    details: null,
  };
};

/**
 * Centralized Express error handling middleware.
 */
export const errorHandler = (err, req, res, _next) => {
  if (err?.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        success: false,
        error: {
          code: 'IMAGE_TOO_LARGE',
          message: 'Image file size exceeds the 5 MB maximum limit.',
        },
      });
    }
    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_UPLOAD_REQUEST',
        message: 'Invalid multipart image upload request.',
      },
    });
  }

  const normalized = normalizeError(err);

  if (normalized.statusCode >= 500) {
    const safeCode = typeof err?.code === 'string' ? ` [${err.code}]` : '';
    console.error(
      `[ERROR] ${req.method} ${req.originalUrl}${safeCode}:`,
      sanitizeLogText(err?.message || 'Unexpected error')
    );
  }

  if (
    Number.isInteger(normalized.details?.retryAfterSeconds) &&
    normalized.details.retryAfterSeconds > 0
  ) {
    res.set('Retry-After', String(normalized.details.retryAfterSeconds));
  }

  const response = {
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details ? { details: normalized.details } : {}),
    },
    ...(env.isDevelopment && err.stack ? { stack: err.stack } : {}),
  };

  return res.status(normalized.statusCode).json(response);
};
