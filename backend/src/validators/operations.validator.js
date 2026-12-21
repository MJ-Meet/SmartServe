import { AppError } from '../utils/AppError.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

export const ORDER_STATUS_VALUES = Object.freeze([
  'placed',
  'accepted',
  'preparing',
  'ready',
  'served',
  'rejected',
  'cancelled',
]);

export const SERVICE_REQUEST_TYPES = Object.freeze([
  'call_waiter',
  'water',
  'cutlery',
  'napkins',
  'bill',
  'assistance',
  'custom',
]);

export const SERVICE_REQUEST_TARGET_STATUSES = Object.freeze([
  'acknowledged',
  'in_progress',
  'completed',
  'cancelled',
]);

const requirePositiveInt = (val, fieldName) => {
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1) {
    throw new AppError(`${fieldName} must be a positive integer.`, 400, 'VALIDATION_ERROR');
  }
  return num;
};

export const assertUuidParam = (value, label = 'Resource ID') => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(`${label} must be a valid UUID.`, 400, 'INVALID_IDENTIFIER');
  }
  return value.trim();
};

export const extractGuestSessionTokenHeader = (req) => {
  const raw = req.headers['x-guest-session-token'];
  if (typeof raw !== 'string' || !OPAQUE_TOKEN_REGEX.test(raw.trim())) {
    throw new AppError(
      'A valid X-Guest-Session-Token header is required.',
      401,
      'INVALID_GUEST_SESSION'
    );
  }
  return raw.trim();
};

export const validateCreateTablePayload = (body) => {
  const tableNumber = typeof body?.tableNumber === 'string' ? body.tableNumber.trim() : '';
  if (tableNumber.length < 1 || tableNumber.length > 30) {
    throw new AppError(
      'Table number must be between 1 and 30 characters.',
      400,
      'INVALID_TABLE_NUMBER'
    );
  }

  const displayName =
    body?.displayName === null || body?.displayName === undefined
      ? null
      : typeof body.displayName === 'string'
        ? body.displayName.trim() || null
        : null;
  if (displayName && displayName.length > 60) {
    throw new AppError(
      'Table display name cannot exceed 60 characters.',
      400,
      'INVALID_TABLE_DISPLAY_NAME'
    );
  }

  const seatingCapacity =
    body?.seatingCapacity === undefined ? 4 : Number(body.seatingCapacity);
  if (!Number.isInteger(seatingCapacity) || seatingCapacity < 1 || seatingCapacity > 50) {
    throw new AppError(
      'Seating capacity must be an integer between 1 and 50.',
      400,
      'INVALID_SEATING_CAPACITY'
    );
  }

  return { tableNumber, displayName, seatingCapacity };
};

export const validateUpdateTablePayload = (body) => {
  const base = validateCreateTablePayload(body);
  const version = requirePositiveInt(body?.version, 'version');
  return { ...base, version };
};

export const validateTableStatusPayload = (body) => {
  const version = requirePositiveInt(body?.version, 'version');
  if (typeof body?.isActive !== 'boolean') {
    throw new AppError('isActive must be a boolean.', 400, 'VALIDATION_ERROR');
  }
  return { version, isActive: body.isActive };
};

export const validateVersionOnlyPayload = (body) => ({
  version: requirePositiveInt(body?.version, 'version'),
});

export const validateQrHandshakePayload = (body) => {
  const qrToken = typeof body?.qrToken === 'string' ? body.qrToken.trim() : '';
  if (!OPAQUE_TOKEN_REGEX.test(qrToken)) {
    throw new AppError('Invalid or unrecognized table QR code.', 404, 'INVALID_QR_TOKEN');
  }
  return { qrToken };
};

export const validateGuestPlaceOrderPayload = (req) => {
  const headerKey =
    typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '';
  const bodyKey =
    typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
  const idempotencyKey = headerKey || bodyKey;

  if (!UUID_REGEX.test(idempotencyKey)) {
    throw new AppError(
      'A valid UUID Idempotency-Key header or idempotencyKey field is required.',
      400,
      'INVALID_IDEMPOTENCY_KEY'
    );
  }

  const rawItems = req.body?.items;
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 30) {
    throw new AppError(
      'Order must include between 1 and 30 items.',
      400,
      'INVALID_ORDER_ITEMS'
    );
  }

  const items = rawItems.map((entry, idx) => {
    const menuItemId =
      typeof entry?.menuItemId === 'string' ? entry.menuItemId.trim() : '';
    if (!UUID_REGEX.test(menuItemId)) {
      throw new AppError(`Item #${idx + 1} has an invalid menuItemId.`, 400, 'INVALID_ORDER_ITEMS');
    }
    const quantity = Number(entry?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new AppError(
        `Item #${idx + 1} quantity must be an integer between 1 and 50.`,
        400,
        'INVALID_ITEM_QUANTITY'
      );
    }
    let variantId = null;
    if (entry?.variantId !== undefined && entry?.variantId !== null && entry?.variantId !== '') {
      if (typeof entry.variantId !== 'string' || !UUID_REGEX.test(entry.variantId.trim())) {
        throw new AppError(`Item #${idx + 1} has an invalid variantId.`, 400, 'INVALID_VARIANT');
      }
      variantId = entry.variantId.trim();
    }
    let modifierOptionIds = [];
    if (entry?.modifierOptionIds !== undefined) {
      if (!Array.isArray(entry.modifierOptionIds) || entry.modifierOptionIds.length > 40) {
        throw new AppError(
          `Item #${idx + 1} modifierOptionIds must be an array.`,
          400,
          'MODIFIER_SELECTION_INVALID'
        );
      }
      modifierOptionIds = entry.modifierOptionIds.map((optId) => {
        if (typeof optId !== 'string' || !UUID_REGEX.test(optId.trim())) {
          throw new AppError(
            `Item #${idx + 1} contains an invalid modifier option ID.`,
            400,
            'MODIFIER_SELECTION_INVALID'
          );
        }
        return optId.trim();
      });
    }
    const itemInstructions =
      typeof entry?.itemInstructions === 'string' ? entry.itemInstructions.trim() || null : null;
    if (itemInstructions && itemInstructions.length > 250) {
      throw new AppError(
        `Item #${idx + 1} instructions cannot exceed 250 characters.`,
        400,
        'INVALID_ITEM_INSTRUCTIONS'
      );
    }

    return {
      menuItemId,
      quantity,
      variantId,
      modifierOptionIds,
      itemInstructions,
    };
  });

  const customerNotes =
    typeof req.body?.customerNotes === 'string' ? req.body.customerNotes.trim() || null : null;
  if (customerNotes && customerNotes.length > 300) {
    throw new AppError('Order notes cannot exceed 300 characters.', 400, 'INVALID_CUSTOMER_NOTES');
  }

  return { idempotencyKey, items, customerNotes };
};

export const validateOrderStatusTransitionPayload = (body) => {
  const version = requirePositiveInt(body?.version, 'version');
  const status = typeof body?.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (!['accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled'].includes(status)) {
    throw new AppError('Invalid target order status.', 400, 'INVALID_ORDER_STATUS');
  }
  const note = typeof body?.note === 'string' ? body.note.trim() || null : null;
  if (note && note.length > 250) {
    throw new AppError('Note cannot exceed 250 characters.', 400, 'VALIDATION_ERROR');
  }
  if (status === 'rejected' && !note) {
    throw new AppError('A reason is required when rejecting an order.', 400, 'REJECTION_REASON_REQUIRED');
  }
  return { version, status, note };
};

export const validateGuestServiceRequestPayload = (body) => {
  const requestType =
    typeof body?.requestType === 'string' ? body.requestType.trim().toLowerCase() : '';
  if (!SERVICE_REQUEST_TYPES.includes(requestType)) {
    throw new AppError('Invalid service request type.', 400, 'INVALID_SERVICE_REQUEST_TYPE');
  }
  const customMessage =
    typeof body?.customMessage === 'string' ? body.customMessage.trim() || null : null;
  if (requestType === 'custom' && !customMessage) {
    throw new AppError(
      'A message is required for custom service requests.',
      400,
      'CUSTOM_MESSAGE_REQUIRED'
    );
  }
  if (customMessage && customMessage.length > 200) {
    throw new AppError(
      'Service request message cannot exceed 200 characters.',
      400,
      'INVALID_CUSTOM_MESSAGE'
    );
  }
  return { requestType, customMessage };
};

export const validateUpdateServiceRequestPayload = (body) => {
  const version = requirePositiveInt(body?.version, 'version');
  const status = typeof body?.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (!SERVICE_REQUEST_TARGET_STATUSES.includes(status)) {
    throw new AppError('Invalid service request status.', 400, 'INVALID_SERVICE_REQUEST_STATUS');
  }
  let assignToUserId = null;
  if (body?.assignToUserId !== undefined && body?.assignToUserId !== null && body?.assignToUserId !== '') {
    assignToUserId = assertUuidParam(body.assignToUserId, 'assignToUserId');
  }
  const note = typeof body?.note === 'string' ? body.note.trim() || null : null;
  if (note && note.length > 250) {
    throw new AppError('Note cannot exceed 250 characters.', 400, 'VALIDATION_ERROR');
  }
  return { version, status, assignToUserId, note };
};
