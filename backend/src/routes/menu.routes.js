import { Router } from 'express';
import multer from 'multer';
import {
  archiveMenuCategoryHandler,
  archiveMenuItemHandler,
  bulkUpdateMenuItemsHandler,
  createMenuCategoryHandler,
  createMenuItemHandler,
  deleteMenuItemImageHandler,
  getMenuItemDetailHandler,
  getMenuPreviewHandler,
  getMenuSummaryHandler,
  listMenuCategoriesHandler,
  listMenuItemsHandler,
  reorderMenuCategoriesHandler,
  restoreMenuCategoryHandler,
  restoreMenuItemHandler,
  setMenuItemAvailabilityHandler,
  updateMenuCategoryHandler,
  updateMenuItemHandler,
  uploadMenuItemImageHandler,
} from '../controllers/menu.controller.js';
import { MAX_SOURCE_IMAGE_BYTES } from '../services/menuMedia.service.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SOURCE_IMAGE_BYTES,
    files: 1,
    fields: 5,
  },
});

router.get('/summary', getMenuSummaryHandler);
router.get('/preview', getMenuPreviewHandler);

router.get('/categories', listMenuCategoriesHandler);
router.post('/categories', createMenuCategoryHandler);
router.post('/categories/reorder', reorderMenuCategoriesHandler);
router.patch('/categories/:categoryId', updateMenuCategoryHandler);
router.post('/categories/:categoryId/archive', archiveMenuCategoryHandler);
router.post('/categories/:categoryId/restore', restoreMenuCategoryHandler);

router.get('/items', listMenuItemsHandler);
router.post('/items', createMenuItemHandler);
router.post('/items/bulk', bulkUpdateMenuItemsHandler);
router.get('/items/:itemId', getMenuItemDetailHandler);
router.patch('/items/:itemId', updateMenuItemHandler);
router.post('/items/:itemId/availability', setMenuItemAvailabilityHandler);
router.post('/items/:itemId/archive', archiveMenuItemHandler);
router.post('/items/:itemId/restore', restoreMenuItemHandler);

router.post('/items/:itemId/image', upload.single('image'), uploadMenuItemImageHandler);
router.delete('/items/:itemId/image', deleteMenuItemImageHandler);

export default router;
