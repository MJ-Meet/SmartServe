import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { AppError } from '../utils/AppError.js';
import * as menuService from '../services/menu.service.js';
import {
  removeMenuItemImage,
  uploadAndAttachMenuItemImage,
} from '../services/menuMedia.service.js';
import { assertUuid, parseVersionInt } from '../validators/menu.validator.js';

export const getMenuSummaryHandler = asyncHandler(async (req, res) => {
  const data = await menuService.getMenuSummary({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
  });
  return sendSuccess(res, { message: 'Menu summary retrieved', data });
});

export const listMenuCategoriesHandler = asyncHandler(async (req, res) => {
  const includeArchived = req.query.includeArchived === 'true';
  const data = await menuService.listMenuCategories({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    includeArchived,
  });
  return sendSuccess(res, { message: 'Menu categories retrieved', data });
});

export const createMenuCategoryHandler = asyncHandler(async (req, res) => {
  const data = await menuService.createMenuCategory({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    payload: req.body,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Menu category created', data });
});

export const updateMenuCategoryHandler = asyncHandler(async (req, res) => {
  const data = await menuService.updateMenuCategory({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    categoryId: req.params.categoryId,
    payload: req.body,
  });
  return sendSuccess(res, { message: 'Menu category updated', data });
});

export const reorderMenuCategoriesHandler = asyncHandler(async (req, res) => {
  const data = await menuService.reorderMenuCategories({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    payload: req.body,
  });
  return sendSuccess(res, { message: 'Menu categories reordered', data });
});

export const archiveMenuCategoryHandler = asyncHandler(async (req, res) => {
  const data = await menuService.archiveMenuCategory({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    categoryId: req.params.categoryId,
    version: req.body?.version,
  });
  return sendSuccess(res, { message: 'Menu category archived', data });
});

export const restoreMenuCategoryHandler = asyncHandler(async (req, res) => {
  const data = await menuService.restoreMenuCategory({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    categoryId: req.params.categoryId,
    version: req.body?.version,
  });
  return sendSuccess(res, { message: 'Menu category restored', data });
});

export const listMenuItemsHandler = asyncHandler(async (req, res) => {
  const data = await menuService.listMenuItems({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    queryParams: req.query,
  });
  return sendSuccess(res, { message: 'Menu items retrieved', data });
});

export const getMenuItemDetailHandler = asyncHandler(async (req, res) => {
  const data = await menuService.getMenuItemDetail({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId: req.params.itemId,
  });
  return sendSuccess(res, { message: 'Menu item retrieved', data });
});

export const createMenuItemHandler = asyncHandler(async (req, res) => {
  const data = await menuService.createMenuItem({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    payload: req.body,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Menu item created', data });
});

export const updateMenuItemHandler = asyncHandler(async (req, res) => {
  const data = await menuService.updateMenuItem({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId: req.params.itemId,
    payload: req.body,
  });
  return sendSuccess(res, { message: 'Menu item updated', data });
});

export const setMenuItemAvailabilityHandler = asyncHandler(async (req, res) => {
  const data = await menuService.setMenuItemAvailability({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId: req.params.itemId,
    payload: req.body,
  });
  return sendSuccess(res, { message: 'Menu item availability updated', data });
});

export const archiveMenuItemHandler = asyncHandler(async (req, res) => {
  const data = await menuService.archiveMenuItem({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId: req.params.itemId,
    version: req.body?.version,
  });
  return sendSuccess(res, { message: 'Menu item archived', data });
});

export const restoreMenuItemHandler = asyncHandler(async (req, res) => {
  const data = await menuService.restoreMenuItem({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId: req.params.itemId,
    version: req.body?.version,
  });
  return sendSuccess(res, { message: 'Menu item restored', data });
});

export const bulkUpdateMenuItemsHandler = asyncHandler(async (req, res) => {
  const data = await menuService.bulkUpdateMenuItems({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    payload: req.body,
  });
  return sendSuccess(res, { message: 'Menu items updated', data });
});

export const uploadMenuItemImageHandler = asyncHandler(async (req, res) => {
  const itemId = assertUuid(req.params.itemId, 'itemId');
  if (!req.file || !req.file.buffer) {
    throw new AppError('An image file field named "image" is required', 400, 'INVALID_IMAGE');
  }
  const expectedItemVersion =
    req.body?.version !== undefined && req.body?.version !== ''
      ? parseVersionInt(req.body.version, 'version')
      : null;

  const data = await uploadAndAttachMenuItemImage({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId,
    fileBuffer: req.file.buffer,
    expectedItemVersion,
  });
  return sendSuccess(res, { statusCode: 201, message: 'Menu item image uploaded', data });
});

export const deleteMenuItemImageHandler = asyncHandler(async (req, res) => {
  const itemId = assertUuid(req.params.itemId, 'itemId');
  const expectedItemVersion = parseVersionInt(req.body?.version ?? req.query?.version, 'version');
  const data = await removeMenuItemImage({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    itemId,
    expectedItemVersion,
  });
  return sendSuccess(res, { message: 'Menu item image removed', data });
});

export const getMenuPreviewHandler = asyncHandler(async (req, res) => {
  const data = await menuService.getAuthenticatedMenuPreview({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
  });
  return sendSuccess(res, { message: 'Authenticated menu preview retrieved', data });
});
