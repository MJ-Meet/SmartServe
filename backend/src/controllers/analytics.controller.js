import {
  validateCompareMode,
  validateDateRangeQuery,
  validateGranularity,
  validateOptionalCategoryId,
  validateOrdersReportQuery,
} from '../validators/analytics.validator.js';
import {
  exportMenuReportCsv,
  exportOrdersReportCsv,
  exportSalesReportCsv,
  getAnalyticsMenu,
  getAnalyticsOrders,
  getAnalyticsOverview,
  getAnalyticsSales,
  getAnalyticsSessionsAndService,
  getInventoryAnalyticsStatus,
  getPaymentsAnalyticsStatus,
  getReportOrdersPage,
} from '../services/analytics.service.js';

export const getAnalyticsOverviewHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const compareMode = validateCompareMode(req.query.compareMode);
    const data = await getAnalyticsOverview(req.supabase, req.restaurantId, {
      ...range,
      compareMode,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getAnalyticsSalesHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const granularity = validateGranularity(req.query.granularity);
    const data = await getAnalyticsSales(req.supabase, req.restaurantId, {
      ...range,
      granularity,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getAnalyticsOrdersHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const data = await getAnalyticsOrders(req.supabase, req.restaurantId, range);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getAnalyticsMenuHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const categoryId = validateOptionalCategoryId(req.query.categoryId);
    const data = await getAnalyticsMenu(req.supabase, req.restaurantId, {
      ...range,
      categoryId,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getAnalyticsSessionsHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const data = await getAnalyticsSessionsAndService(req.supabase, req.restaurantId, range);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getAnalyticsPaymentsHandler = async (_req, res) => {
  res.json({ success: true, data: getPaymentsAnalyticsStatus() });
};

export const getAnalyticsInventoryHandler = async (_req, res) => {
  res.json({ success: true, data: getInventoryAnalyticsStatus() });
};

export const getReportOrdersHandler = async (req, res, next) => {
  try {
    const params = validateOrdersReportQuery(req.query);
    const data = await getReportOrdersPage(req.supabase, req.restaurantId, params);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const sendCsvDownload = (res, filename, csvContent) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(csvContent);
};

export const exportSalesCsvHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const granularity = validateGranularity(req.query.granularity);
    const csv = await exportSalesReportCsv(req.supabase, req.restaurantId, {
      ...range,
      granularity,
    });
    sendCsvDownload(res, `smartserve-sales-${range.startDate}-to-${range.endDate}.csv`, csv);
  } catch (err) {
    next(err);
  }
};

export const exportOrdersCsvHandler = async (req, res, next) => {
  try {
    const params = validateOrdersReportQuery(req.query, { forExport: true });
    const csv = await exportOrdersReportCsv(req.supabase, req.restaurantId, params);
    sendCsvDownload(res, `smartserve-orders-${params.startDate}-to-${params.endDate}.csv`, csv);
  } catch (err) {
    next(err);
  }
};

export const exportMenuCsvHandler = async (req, res, next) => {
  try {
    const range = validateDateRangeQuery(req.query);
    const categoryId = validateOptionalCategoryId(req.query.categoryId);
    const csv = await exportMenuReportCsv(req.supabase, req.restaurantId, {
      ...range,
      categoryId,
    });
    sendCsvDownload(res, `smartserve-menu-${range.startDate}-to-${range.endDate}.csv`, csv);
  } catch (err) {
    next(err);
  }
};
