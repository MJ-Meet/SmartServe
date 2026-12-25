import { buildCsvDocument } from '../validators/analytics.validator.js';

export const getAnalyticsOverview = async (
  supabase,
  restaurantId,
  { startDate, endDate, compareMode }
) => {
  const { data, error } = await supabase.rpc('get_analytics_overview', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_compare_mode: compareMode,
  });
  if (error) throw error;
  return data;
};

export const getAnalyticsSales = async (
  supabase,
  restaurantId,
  { startDate, endDate, granularity }
) => {
  const { data, error } = await supabase.rpc('get_analytics_sales', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_granularity: granularity,
  });
  if (error) throw error;
  return data;
};

export const getAnalyticsOrders = async (supabase, restaurantId, { startDate, endDate }) => {
  const { data, error } = await supabase.rpc('get_analytics_orders', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
  });
  if (error) throw error;
  return data;
};

export const getAnalyticsMenu = async (
  supabase,
  restaurantId,
  { startDate, endDate, categoryId }
) => {
  const { data, error } = await supabase.rpc('get_analytics_menu', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_category_id: categoryId,
  });
  if (error) throw error;
  return data;
};

export const getAnalyticsSessionsAndService = async (
  supabase,
  restaurantId,
  { startDate, endDate }
) => {
  const { data, error } = await supabase.rpc('get_analytics_sessions_and_service', {
    p_restaurant_id: restaurantId,
    p_start_date: startDate,
    p_end_date: endDate,
  });
  if (error) throw error;
  return data;
};

export const getPaymentsAnalyticsStatus = () => ({
  available: false,
  module: 'billing_payments',
  reason: 'PHASE_8_PENDING',
  message:
    'Payment collection, discount, service charge, and refund analytics require Phase 8 (Billing & Payments), which has not been implemented yet.',
});

export const getInventoryAnalyticsStatus = () => ({
  available: false,
  module: 'inventory_recipes',
  reason: 'PHASE_9_PENDING',
  message:
    'Inventory movement, ingredient consumption, wastage, and food-cost analytics require Phase 9 (Inventory & Recipes), which has not been implemented yet.',
});

export const getReportOrdersPage = async (supabase, restaurantId, params) => {
  const { data, error } = await supabase.rpc('get_report_orders_page', {
    p_restaurant_id: restaurantId,
    p_start_date: params.startDate,
    p_end_date: params.endDate,
    p_status: params.status,
    p_search: params.search,
    p_sort_by: params.sortBy,
    p_sort_dir: params.sortDir,
    p_page: params.page,
    p_page_size: params.pageSize,
  });
  if (error) throw error;
  return data;
};

export const exportSalesReportCsv = async (supabase, restaurantId, params) => {
  const sales = await getAnalyticsSales(supabase, restaurantId, params);
  const headers = [
    'Date',
    'Currency',
    'Valid Orders',
    'Completed Orders',
    'Cancelled/Rejected Orders',
    'Gross Order Sales',
    'Tax Charged',
    'Total Order Value',
    'Completed Order Value',
  ];
  const rows = (sales?.series || []).map((r) => [
    r.bucketDate,
    sales.currency,
    r.orderCount,
    r.completedOrders,
    r.cancelledOrders,
    r.grossOrderSales,
    r.taxCharged,
    r.totalOrderValue,
    r.completedOrderValue,
  ]);
  return buildCsvDocument(headers, rows);
};

export const exportOrdersReportCsv = async (supabase, restaurantId, params) => {
  const report = await getReportOrdersPage(supabase, restaurantId, params);
  const headers = [
    'Order Number',
    'Table',
    'Status',
    'Items',
    'Currency',
    'Subtotal',
    'Tax',
    'Total Order Value',
    'Prep Time (min)',
    'Placed At (UTC)',
    'Served At (UTC)',
  ];
  const rows = (report?.rows || []).map((r) => [
    r.orderNumber,
    r.tableNumber,
    r.status,
    r.itemCount,
    r.currency,
    r.subtotalAmount,
    r.taxAmount,
    r.totalAmount,
    r.prepMinutes ?? '',
    r.placedAt,
    r.servedAt ?? '',
  ]);
  return buildCsvDocument(headers, rows);
};

export const exportMenuReportCsv = async (supabase, restaurantId, params) => {
  const menu = await getAnalyticsMenu(supabase, restaurantId, params);
  const headers = [
    'Item Name',
    'Category',
    'Status',
    'Quantity Sold',
    'Order Count',
    'Currency',
    'Average Selling Price',
    'Historical Revenue',
  ];
  const rows = (menu?.items || []).map((r) => [
    r.itemName,
    r.categoryName,
    r.isArchivedOrDeleted ? 'Archived/Deleted' : r.isNewItem ? 'New (<7d)' : 'Active',
    r.quantitySold,
    r.orderCount,
    menu.currency,
    r.averageSellingPrice,
    r.revenue,
  ]);
  return buildCsvDocument(headers, rows);
};
