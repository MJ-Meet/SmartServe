import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Clock,
  FileSpreadsheet,
  Info,
  Lock,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
  UtensilsCrossed,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { createAnalyticsService } from '../services/analyticsService';
import {
  COMPARE_MODE_OPTIONS,
  DATE_PRESETS,
  DOW_LABELS,
  computePercentDelta,
  formatHourLabel,
  resolvePresetDateRange,
} from '../utils/analyticsUtils';
import { formatMenuMoney } from '../utils/menuValidation';
import {
  DonutBreakdownChart,
  TrendLineChart,
  VerticalBarChart,
} from '../components/analytics/AnalyticsCharts';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'sales', label: 'Sales Trend' },
  { id: 'orders', label: 'Orders & Kitchen' },
  { id: 'menu', label: 'Menu Performance' },
  { id: 'sessions', label: 'Sessions & Service' },
  { id: 'upcoming', label: 'Payments & Inventory' },
];

function KpiCard({ label, value, subtitle, delta = null }) {
  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium text-ink-secondary">{label}</p>
      <div className="mt-2 flex items-baseline justify-between gap-2">
        <p className="text-2xl font-bold tracking-tight text-ink tabular-nums">{value}</p>
        {delta !== null && (
          <span
            className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              delta >= 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'
            }`}
          >
            {delta >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
            {delta >= 0 ? '+' : ''}
            {delta}%
          </span>
        )}
      </div>
      {subtitle && <p className="mt-1 text-[11px] text-ink-muted">{subtitle}</p>}
    </div>
  );
}

export function AnalyticsDashboardPage() {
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

  const [preset, setPreset] = useState('last_7_days');
  const [dateRange, setDateRange] = useState(() => resolvePresetDateRange('last_7_days', timezone));
  const [compareMode, setCompareMode] = useState('previous_period');
  const [granularity, setGranularity] = useState('day');
  const [activeTab, setActiveTab] = useState('overview');

  const [overview, setOverview] = useState(null);
  const [salesData, setSalesData] = useState(null);
  const [ordersData, setOrdersData] = useState(null);
  const [menuData, setMenuData] = useState(null);
  const [sessionsData, setSessionsData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurant?.id || ''}:${sessionEpoch}`;

  useEffect(() => {
    if (preset !== 'custom') {
      setDateRange(resolvePresetDateRange(preset, timezone));
    }
  }, [preset, timezone]);

  const loadAnalytics = useCallback(async () => {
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
      const [ov, sl, ord, mn, ss] = await Promise.all([
        service.getOverview({ ...dateRange, compareMode }, controller.signal),
        service.getSales({ ...dateRange, granularity }, controller.signal),
        service.getOrders(dateRange, controller.signal),
        service.getMenu(dateRange, controller.signal),
        service.getSessionsAndService(dateRange, controller.signal),
      ]);
      if (
        controller.signal.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setOverview(ov);
      setSalesData(sl);
      setOrdersData(ord);
      setMenuData(mn);
      setSessionsData(ss);
    } catch (err) {
      if (
        controller.signal.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setError(err?.response?.data?.error?.message || 'Unable to load restaurant analytics.');
    } finally {
      if (gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
        setLoading(false);
      }
    }
  }, [service, dateRange, compareMode, granularity, restaurant?.id, sessionEpoch]);

  useEffect(() => {
    loadAnalytics();
    return () => {
      loadGenRef.current += 1;
    };
  }, [loadAnalytics]);

  if (restaurant?.id && !isAdmin) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-ink-secondary">
          <Lock className="h-5 w-5" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-ink">Analytics Restricted</h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          Financial and operational analytics are available only to restaurant owners and managers.
        </p>
        <div className="mt-5">
          <Link
            to={`/app/${restaurantId}`}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Overview
          </Link>
        </div>
      </div>
    );
  }

  const summary = overview?.summary;
  const comp = overview?.comparison;

  const hourlyBarData = (overview?.peakHours || []).map((h) => ({
    label: formatHourLabel(h.hour),
    orderCount: h.orderCount,
  }));

  const dowBarData = (ordersData?.dayOfWeekBreakdown || []).map((d) => ({
    label: DOW_LABELS[d.dayOfWeek] || '',
    orderCount: d.orderCount,
  }));

  const statusDonut = (overview?.statusDistribution || []).map((s) => ({
    label: s.status,
    value: s.count,
  }));

  const categoryDonut = (menuData?.categories || []).map((c) => ({
    label: c.categoryName,
    value: c.revenue,
  }));

  const establishedItems = (menuData?.items || []).filter((i) => !i.isNewItem && !i.isArchivedOrDeleted);
  const leastSelling = [...establishedItems]
    .sort((a, b) => a.quantitySold - b.quantitySold || a.revenue - b.revenue)
    .slice(0, 5);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-6 py-5 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <BarChart3 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink">Analytics & Business Intelligence</h1>
            <p className="text-xs text-ink-secondary">
              {restaurant?.name} · Timezone: <strong>{timezone}</strong> · Currency: <strong>{currency}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/app/${restaurantId}/reports`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
          >
            <FileSpreadsheet className="h-4 w-4 text-brand" /> Detailed Reports & CSV
          </Link>
          <button
            type="button"
            onClick={loadAnalytics}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Unified Date Range & Comparison Filter Bar */}
      <div className="space-y-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {DATE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                preset === p.id
                  ? 'bg-ink text-white'
                  : 'border border-stone-200 bg-stone-50 text-ink-secondary hover:bg-stone-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-ink-secondary">
              From
              <input
                type="date"
                value={dateRange.startDate}
                onChange={(e) => {
                  setPreset('custom');
                  setDateRange((prev) => ({ ...prev, startDate: e.target.value }));
                }}
                className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs text-ink"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-ink-secondary">
              To
              <input
                type="date"
                value={dateRange.endDate}
                onChange={(e) => {
                  setPreset('custom');
                  setDateRange((prev) => ({ ...prev, endDate: e.target.value }));
                }}
                className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs text-ink"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-ink-secondary">
              Compare:
              <select
                value={compareMode}
                onChange={(e) => setCompareMode(e.target.value)}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs text-ink"
              >
                {COMPARE_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {overview?.period?.compareStartDate && (
              <span className="rounded-lg bg-stone-100 px-2.5 py-1 text-[11px] text-ink-secondary">
                vs {overview.period.compareStartDate} → {overview.period.compareEndDate}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`shrink-0 rounded-xl px-4 py-2 text-xs font-semibold ${
              activeTab === t.id
                ? 'bg-brand text-white shadow-sm'
                : 'border border-stone-200 bg-white text-ink-secondary hover:bg-stone-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center text-sm text-ink-muted">
          Aggregating restaurant analytics…
        </div>
      ) : (
        <>
          {/* TAB: OVERVIEW */}
          {activeTab === 'overview' && summary && (
            <div className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard
                  label="Gross Order Sales (Excl. Tax)"
                  value={formatMenuMoney(summary.grossOrderSales, currency)}
                  subtitle="Excludes cancelled & rejected orders"
                  delta={comp ? computePercentDelta(summary.grossOrderSales, comp.grossOrderSales) : null}
                />
                <KpiCard
                  label="Total Order Value (Incl. Tax)"
                  value={formatMenuMoney(summary.totalOrderValue, currency)}
                  subtitle={`Tax charged: ${formatMenuMoney(summary.taxCharged, currency)}`}
                  delta={comp ? computePercentDelta(summary.totalOrderValue, comp.totalOrderValue) : null}
                />
                <KpiCard
                  label="Orders (Completed / Total)"
                  value={`${summary.completedOrders} / ${summary.totalOrders}`}
                  subtitle={`${summary.completionRatePercent}% served · ${summary.cancelledOrders} cancelled/declined`}
                  delta={comp ? computePercentDelta(summary.totalOrders, comp.totalOrders) : null}
                />
                <KpiCard
                  label="Average Order Value"
                  value={formatMenuMoney(summary.averageOrderValue, currency)}
                  subtitle={
                    summary.avgPrepTimeMinutes !== null
                      ? `Avg prep: ${summary.avgPrepTimeMinutes}m (Median ${summary.medianPrepTimeMinutes}m)`
                      : 'Prep time awaiting ready timestamps'
                  }
                  delta={comp ? computePercentDelta(summary.averageOrderValue, comp.averageOrderValue) : null}
                />
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm lg:col-span-2">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-ink">Daily Order Value Trend</h2>
                    <span className="text-[11px] text-ink-muted">Authoritative order snapshots</span>
                  </div>
                  <TrendLineChart
                    data={overview?.dailyTrend || []}
                    valueKey="totalOrderValue"
                    labelKey="date"
                    formatValue={(v) => formatMenuMoney(v, currency)}
                    ariaLabel="Daily order value trend"
                  />
                </div>

                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Order Status Mix</h2>
                  <DonutBreakdownChart
                    segments={statusDonut}
                    formatValue={(v) => `${v}`}
                    ariaLabel="Order status distribution"
                  />
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Peak Ordering Hours ({timezone})</h2>
                  <VerticalBarChart
                    data={hourlyBarData}
                    valueKey="orderCount"
                    labelKey="label"
                    formatValue={(v) => `${v} orders`}
                    ariaLabel="Peak ordering hours"
                  />
                </div>

                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Top 5 Best-Selling Dishes</h2>
                  {(overview?.topItems || []).length === 0 ? (
                    <p className="py-10 text-center text-xs text-ink-muted">No completed dish sales in this period.</p>
                  ) : (
                    <ul className="divide-y divide-stone-100 text-xs">
                      {overview.topItems.map((it, idx) => (
                        <li key={`${it.menuItemId || it.itemName}-${idx}`} className="flex items-center justify-between py-2.5">
                          <div>
                            <p className="font-semibold text-ink">{it.itemName}</p>
                            <p className="text-ink-muted">{it.quantitySold} sold across {it.orderCount} order(s)</p>
                          </div>
                          <span className="font-bold text-ink">{formatMenuMoney(it.revenue, currency)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB: SALES TREND */}
          {activeTab === 'sales' && salesData && (
            <div className="space-y-5">
              <div className="flex items-center justify-between rounded-2xl border border-stone-200 bg-white p-4">
                <div className="flex items-center gap-2 text-xs text-ink-secondary">
                  <TrendingUp className="h-4 w-4 text-brand" />
                  <span>
                    Showing <strong>Order Value &amp; Tax</strong> (not payment collections — Phase 8 Billing pending).
                  </span>
                </div>
                <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5 text-xs font-semibold">
                  {['day', 'week', 'month'].map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGranularity(g)}
                      className={`rounded-lg px-3 py-1 capitalize ${
                        granularity === g ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                <h2 className="mb-3 text-sm font-bold text-ink capitalize">{granularity}ly Order Sales Trend</h2>
                <TrendLineChart
                  data={salesData.series || []}
                  valueKey="totalOrderValue"
                  labelKey="bucketDate"
                  formatValue={(v) => formatMenuMoney(v, currency)}
                  ariaLabel="Sales trend"
                />
              </div>
            </div>
          )}

          {/* TAB: ORDERS & KITCHEN */}
          {activeTab === 'orders' && ordersData && (
            <div className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-4">
                <KpiCard label="Measured Kitchen Orders" value={ordersData.preparation.measuredOrders} subtitle="Orders with valid ready_at" />
                <KpiCard label="Avg Prep Time" value={ordersData.preparation.avgPrepMinutes !== null ? `${ordersData.preparation.avgPrepMinutes} min` : '—'} />
                <KpiCard label="Median Prep Time" value={ordersData.preparation.medianPrepMinutes !== null ? `${ordersData.preparation.medianPrepMinutes} min` : '—'} />
                <KpiCard label="Max Prep Time" value={ordersData.preparation.maxPrepMinutes !== null ? `${ordersData.preparation.maxPrepMinutes} min` : '—'} />
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Weekday vs Weekend Orders</h2>
                  <VerticalBarChart
                    data={dowBarData}
                    valueKey="orderCount"
                    labelKey="label"
                    formatValue={(v) => `${v} orders`}
                    ariaLabel="Orders by day of week"
                  />
                </div>
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Orders by Hour of Day</h2>
                  <VerticalBarChart
                    data={hourlyBarData}
                    valueKey="orderCount"
                    labelKey="label"
                    formatValue={(v) => `${v} orders`}
                    ariaLabel="Orders by hour"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB: MENU PERFORMANCE */}
          {activeTab === 'menu' && menuData && (
            <div className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Revenue by Category</h2>
                  <DonutBreakdownChart
                    segments={categoryDonut}
                    formatValue={(v) => formatMenuMoney(v, currency)}
                    ariaLabel="Category revenue breakdown"
                  />
                </div>

                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-1 text-sm font-bold text-ink">Least-Selling Established Dishes</h2>
                  <p className="mb-3 text-[11px] text-ink-muted">
                    Excludes dishes added in the last 7 days so new menu items are not misclassified.
                  </p>
                  {leastSelling.length === 0 ? (
                    <p className="py-8 text-center text-xs text-ink-muted">Not enough established dish sales yet.</p>
                  ) : (
                    <ul className="divide-y divide-stone-100 text-xs">
                      {leastSelling.map((it, idx) => (
                        <li key={idx} className="flex items-center justify-between py-2">
                          <span className="font-medium text-ink">{it.itemName}</span>
                          <span className="text-ink-secondary">
                            {it.quantitySold} sold · {formatMenuMoney(it.revenue, currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center gap-2">
                  <UtensilsCrossed className="h-4 w-4 text-brand" />
                  <h2 className="text-sm font-bold text-ink">All Dish Performance (Immutable Order Snapshots)</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-stone-200 text-ink-muted">
                      <tr>
                        <th className="py-2 pr-3">Dish</th>
                        <th className="py-2 pr-3">Category</th>
                        <th className="py-2 pr-3 text-right">Qty Sold</th>
                        <th className="py-2 pr-3 text-right">Orders</th>
                        <th className="py-2 pr-3 text-right">Avg Price</th>
                        <th className="py-2 text-right">Historical Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {(menuData.items || []).map((it, idx) => (
                        <tr key={idx}>
                          <td className="py-2 pr-3 font-medium text-ink">
                            {it.itemName}
                            {it.isNewItem && (
                              <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">New</span>
                            )}
                            {it.isArchivedOrDeleted && (
                              <span className="ml-1.5 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-600">Archived</span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-ink-secondary">{it.categoryName}</td>
                          <td className="py-2 pr-3 text-right">{it.quantitySold}</td>
                          <td className="py-2 pr-3 text-right">{it.orderCount}</td>
                          <td className="py-2 pr-3 text-right">{formatMenuMoney(it.averageSellingPrice, currency)}</td>
                          <td className="py-2 text-right font-semibold text-ink">{formatMenuMoney(it.revenue, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB: ANONYMOUS SESSIONS & SERVICE REQUESTS */}
          {activeTab === 'sessions' && sessionsData && (
            <div className="space-y-6">
              <div className="flex items-start gap-2 rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 text-xs text-ink-secondary">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                <span>{sessionsData.note}</span>
              </div>

              <div className="grid gap-4 sm:grid-cols-4">
                <KpiCard label="Total QR Sessions" value={sessionsData.sessions.totalSessions} />
                <KpiCard label="Sessions With Orders" value={sessionsData.sessions.orderingSessions} />
                <KpiCard label="Avg Orders / Session" value={sessionsData.sessions.avgOrdersPerSession} />
                <KpiCard
                  label="Avg Spend / Ordering Session"
                  value={formatMenuMoney(sessionsData.sessions.avgSpendPerOrderingSession, currency)}
                />
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Table Utilization</h2>
                  <ul className="divide-y divide-stone-100 text-xs">
                    {(sessionsData.tables || []).map((t) => (
                      <li key={t.tableId} className="flex items-center justify-between py-2">
                        <span className="font-semibold text-ink">
                          Table {t.tableNumber}{t.displayName ? ` · ${t.displayName}` : ''}
                        </span>
                        <span className="text-ink-secondary">
                          {t.sessionCount} sessions · {t.orderCount} orders ·{' '}
                          <strong className="text-ink">{formatMenuMoney(t.totalOrderValue, currency)}</strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
                  <h2 className="mb-3 text-sm font-bold text-ink">Waiter Service Requests by Type</h2>
                  {(sessionsData.serviceRequestsByType || []).length === 0 ? (
                    <p className="py-8 text-center text-xs text-ink-muted">No service requests in this period.</p>
                  ) : (
                    <ul className="divide-y divide-stone-100 text-xs">
                      {sessionsData.serviceRequestsByType.map((sr) => (
                        <li key={sr.requestType} className="flex items-center justify-between py-2">
                          <span className="font-semibold capitalize text-ink">{sr.requestType.replace('_', ' ')}</span>
                          <span className="inline-flex items-center gap-2 text-ink-secondary">
                            <span>{sr.completedCount}/{sr.totalCount} done</span>
                            {sr.avgResolutionMinutes !== null && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-stone-100 px-1.5 py-0.5 text-[11px]">
                                <Clock className="h-3 w-3" /> {sr.avgResolutionMinutes}m
                              </span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB: UPCOMING MODULES (HONEST PENDING STATES FOR PHASES 8 & 9) */}
          {activeTab === 'upcoming' && (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-6">
                <div className="flex items-center gap-2 text-sm font-bold text-ink">
                  <ShoppingBag className="h-4 w-4 text-brand" />
                  Billing, Payments &amp; Refunds (Phase 8 Pending)
                </div>
                <p className="mt-2 text-xs text-ink-secondary">
                  Collected revenue, cash/card/online breakdowns, discounts, service charges, and refund reports will activate automatically once Phase 8 (Billing &amp; Payments) tables are implemented. SmartServe never fabricates payment collections from order totals.
                </p>
              </div>
              <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-6">
                <div className="flex items-center gap-2 text-sm font-bold text-ink">
                  <BarChart3 className="h-4 w-4 text-brand" />
                  Inventory, Food Cost &amp; Profitability (Phase 9 Pending)
                </div>
                <p className="mt-2 text-xs text-ink-secondary">
                  Ingredient consumption, wastage, restocking valuation, and gross margin estimates require Phase 9 (Inventory &amp; Recipes). No synthetic cost or profit figures are displayed.
                </p>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
