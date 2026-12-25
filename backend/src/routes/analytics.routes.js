import { Router } from 'express';
import {
  exportMenuCsvHandler,
  exportOrdersCsvHandler,
  exportSalesCsvHandler,
  getAnalyticsInventoryHandler,
  getAnalyticsMenuHandler,
  getAnalyticsOrdersHandler,
  getAnalyticsOverviewHandler,
  getAnalyticsPaymentsHandler,
  getAnalyticsSalesHandler,
  getAnalyticsSessionsHandler,
  getReportOrdersHandler,
} from '../controllers/analytics.controller.js';

const router = Router();

// Analytics endpoints (mounted behind requireAuth -> requireActiveProfile -> requireRestaurantRole(['owner','manager']))
router.get('/overview', getAnalyticsOverviewHandler);
router.get('/sales', getAnalyticsSalesHandler);
router.get('/orders', getAnalyticsOrdersHandler);
router.get('/menu', getAnalyticsMenuHandler);
router.get('/sessions', getAnalyticsSessionsHandler);
router.get('/payments', getAnalyticsPaymentsHandler);
router.get('/inventory', getAnalyticsInventoryHandler);

// Paginated Reports & Safe CSV Exports
router.get('/reports/sales', getAnalyticsSalesHandler);
router.get('/reports/sales/export.csv', exportSalesCsvHandler);
router.get('/reports/orders', getReportOrdersHandler);
router.get('/reports/orders/export.csv', exportOrdersCsvHandler);
router.get('/reports/menu', getAnalyticsMenuHandler);
router.get('/reports/menu/export.csv', exportMenuCsvHandler);

export default router;
