import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  FileSpreadsheet,
  Lock,
  Search,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { createAnalyticsService } from '../services/analyticsService';
import { resolvePresetDateRange } from '../utils/analyticsUtils';
import { formatMenuMoney } from '../utils/menuValidation';

export function ReportsPage() {
  const { restaurantId: paramRestaurantId } = useParams();
  const { activeRestaurant, activeWorkspace, activeRole, getTenantApiClient } = useAppContext();
  const { sessionEpoch } = useAuth();
  const restaurant = activeRestaurant || activeWorkspace?.restaurant || null;
  const role = activeRole || activeWorkspace?.membership?.role || activeWorkspace?.role || null;
  const restaurantId = paramRestaurantId || restaurant?.id || '';
  const isAdmin = role === 'owner' || role === 'manager';
  const timezone = restaurant?.timezone || 'UTC';
  const currency = restaurant?.currency || 'INR';

  const service = useMemo(() => {
    if (!restaurant?.id || !isAdmin) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurant.id;
    return createAnalyticsService(client);
  }, [restaurant?.id, isAdmin, getTenantApiClient, sessionEpoch]);

  const [reportTab, setReportTab] = useState('orders'); // 'orders' | 'sales' | 'menu'
  const [dateRange, setDateRange] = useState(() => resolvePresetDateRange('last_30_days', timezone));
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('placed_at');
  const [sortDir, setSortDir] = useState('desc');
  const [page, setPage] = useState(1);

  const [ordersReport, setOrdersReport] = useState(null);
  const [salesReport, setSalesReport] = useState(null);
  const [menuReport, setMenuReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurant?.id || ''}:${sessionEpoch}`;

  const loadReport = useCallback(async () => {
    if (!service) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const gen = ++loadGenRef.current;
    const expectedContext = `${restaurant?.id || ''}:${sessionEpoch}`;
    setLoading(true);
    setError('');
    try {
      if (reportTab === 'orders') {
        const res = await service.getReportOrders(
          {
            ...dateRange,
            status: statusFilter || undefined,
            search: search.trim() || undefined,
            sortBy,
            sortDir,
            page,
            pageSize: 25,
          },
          controller.signal
        );
        if (gen !== loadGenRef.current || activeContextKeyRef.current !== expectedContext) return;
        setOrdersReport(res);
      } else if (reportTab === 'sales') {
        const res = await service.getSales({ ...dateRange, granularity: 'day' }, controller.signal);
        if (gen !== loadGenRef.current || activeContextKeyRef.current !== expectedContext) return;
        setSalesReport(res);
      } else {
        const res = await service.getMenu(dateRange, controller.signal);
        if (gen !== loadGenRef.current || activeContextKeyRef.current !== expectedContext) return;
        setMenuReport(res);
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== loadGenRef.current || activeContextKeyRef.current !== expectedContext) {
        return;
      }
      setError(err?.response?.data?.error?.message || 'Unable to load report.');
    } finally {
      if (gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
        setLoading(false);
      }
    }
  }, [service, reportTab, dateRange, statusFilter, search, sortBy, sortDir, page, restaurant?.id, sessionEpoch]);

  useEffect(() => {
    loadReport();
    return () => {
      loadGenRef.current += 1;
    };
  }, [loadReport]);

  const handleExportCsv = async () => {
    if (!service) return;
    setExporting(true);
    setError('');
    try {
      const params =
        reportTab === 'orders'
          ? {
              ...dateRange,
              status: statusFilter || undefined,
              search: search.trim() || undefined,
              sortBy,
              sortDir,
            }
          : reportTab === 'sales'
            ? { ...dateRange, granularity: 'day' }
            : { ...dateRange };
      await service.exportCsv(reportTab, params);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'CSV export failed.');
    } finally {
      setExporting(false);
    }
  };

  if (restaurant?.id && !isAdmin) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        <Lock className="mx-auto h-6 w-6 text-ink-secondary" />
        <h1 className="mt-3 text-lg font-semibold text-ink">Reports Restricted</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Business reports and CSV exports are restricted to owners and managers.
        </p>
        <Link
          to={`/app/${restaurantId}`}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Overview
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-6 py-5 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <FileSpreadsheet className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink">Business Reports & CSV Exports</h1>
            <p className="text-xs text-ink-secondary">
              Server-side filtered reports with formula-injection-safe CSV export.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={`/app/${restaurantId}/analytics`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Analytics Dashboard
          </Link>
          <button
            type="button"
            disabled={exporting || loading}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm text-xs">
        <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5 font-semibold">
          {[
            { id: 'orders', label: 'Orders Report' },
            { id: 'sales', label: 'Daily Sales Report' },
            { id: 'menu', label: 'Menu Performance' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setReportTab(t.id);
                setPage(1);
              }}
              className={`rounded-lg px-3 py-1.5 ${
                reportTab === t.id ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={dateRange.startDate}
            onChange={(e) => {
              setDateRange((p) => ({ ...p, startDate: e.target.value }));
              setPage(1);
            }}
            className="rounded-lg border border-stone-300 px-2.5 py-1.5"
          />
          <span className="text-ink-muted">to</span>
          <input
            type="date"
            value={dateRange.endDate}
            onChange={(e) => {
              setDateRange((p) => ({ ...p, endDate: e.target.value }));
              setPage(1);
            }}
            className="rounded-lg border border-stone-300 px-2.5 py-1.5"
          />

          {reportTab === 'orders' && (
            <>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5"
              >
                <option value="">All Statuses</option>
                {['placed', 'accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled'].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Order # or Table…"
                  className="rounded-lg border border-stone-300 py-1.5 pl-8 pr-2.5"
                />
              </div>

              <select
                value={`${sortBy}:${sortDir}`}
                onChange={(e) => {
                  const [sb, sd] = e.target.value.split(':');
                  setSortBy(sb);
                  setSortDir(sd);
                  setPage(1);
                }}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5"
              >
                <option value="placed_at:desc">Newest first</option>
                <option value="placed_at:asc">Oldest first</option>
                <option value="total_amount:desc">Highest value</option>
                <option value="total_amount:asc">Lowest value</option>
              </select>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
        {loading ? (
          <p className="py-10 text-center text-sm text-ink-muted">Loading report rows…</p>
        ) : reportTab === 'orders' && ordersReport ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-4 rounded-xl bg-stone-50 px-4 py-2.5 text-xs">
              <span>Matching Orders: <strong>{ordersReport.summary.totalOrders}</strong></span>
              <span>Gross Sales: <strong>{formatMenuMoney(ordersReport.summary.grossOrderSales, currency)}</strong></span>
              <span>Tax Charged: <strong>{formatMenuMoney(ordersReport.summary.taxCharged, currency)}</strong></span>
              <span>Total Order Value: <strong>{formatMenuMoney(ordersReport.summary.totalOrderValue, currency)}</strong></span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 text-ink-muted">
                  <tr>
                    <th className="py-2 pr-3">Order #</th>
                    <th className="py-2 pr-3">Table</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Items</th>
                    <th className="py-2 pr-3 text-right">Subtotal</th>
                    <th className="py-2 pr-3 text-right">Tax</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 text-right">Prep (m)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {(ordersReport.rows || []).map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3 font-semibold text-ink">{r.orderNumber}</td>
                      <td className="py-2 pr-3">{r.tableNumber}</td>
                      <td className="py-2 pr-3 capitalize">{r.status}</td>
                      <td className="py-2 pr-3 text-right">{r.itemCount}</td>
                      <td className="py-2 pr-3 text-right">{formatMenuMoney(r.subtotalAmount, currency)}</td>
                      <td className="py-2 pr-3 text-right">{formatMenuMoney(r.taxAmount, currency)}</td>
                      <td className="py-2 pr-3 text-right font-semibold text-ink">{formatMenuMoney(r.totalAmount, currency)}</td>
                      <td className="py-2 text-right">{r.prepMinutes ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {ordersReport.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs text-ink-secondary">
                <span>
                  Page {ordersReport.pagination.page} of {ordersReport.pagination.totalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-stone-300 px-3 py-1 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= ordersReport.pagination.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="rounded-lg border border-stone-300 px-3 py-1 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : reportTab === 'sales' && salesReport ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-stone-200 text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3 text-right">Valid Orders</th>
                  <th className="py-2 pr-3 text-right">Completed</th>
                  <th className="py-2 pr-3 text-right">Cancelled</th>
                  <th className="py-2 pr-3 text-right">Gross Sales</th>
                  <th className="py-2 pr-3 text-right">Tax</th>
                  <th className="py-2 text-right">Total Order Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {(salesReport.series || []).map((r) => (
                  <tr key={r.bucketDate}>
                    <td className="py-2 pr-3 font-semibold text-ink">{r.bucketDate}</td>
                    <td className="py-2 pr-3 text-right">{r.orderCount}</td>
                    <td className="py-2 pr-3 text-right">{r.completedOrders}</td>
                    <td className="py-2 pr-3 text-right">{r.cancelledOrders}</td>
                    <td className="py-2 pr-3 text-right">{formatMenuMoney(r.grossOrderSales, currency)}</td>
                    <td className="py-2 pr-3 text-right">{formatMenuMoney(r.taxCharged, currency)}</td>
                    <td className="py-2 text-right font-semibold text-ink">{formatMenuMoney(r.totalOrderValue, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : reportTab === 'menu' && menuReport ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-stone-200 text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Dish</th>
                  <th className="py-2 pr-3">Category</th>
                  <th className="py-2 pr-3 text-right">Qty Sold</th>
                  <th className="py-2 pr-3 text-right">Orders</th>
                  <th className="py-2 pr-3 text-right">Avg Price</th>
                  <th className="py-2 text-right">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {(menuReport.items || []).map((r, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-3 font-semibold text-ink">{r.itemName}</td>
                    <td className="py-2 pr-3 text-ink-secondary">{r.categoryName}</td>
                    <td className="py-2 pr-3 text-right">{r.quantitySold}</td>
                    <td className="py-2 pr-3 text-right">{r.orderCount}</td>
                    <td className="py-2 pr-3 text-right">{formatMenuMoney(r.averageSellingPrice, currency)}</td>
                    <td className="py-2 text-right font-semibold text-ink">{formatMenuMoney(r.revenue, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
