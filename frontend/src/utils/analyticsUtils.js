/**
 * Timezone-aware date preset helpers & formatting utilities for Phase 10 Analytics.
 * Computes today's date in the restaurant's authoritative IANA timezone rather than
 * relying on the browser's local timezone.
 */

export const DATE_PRESETS = Object.freeze([
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last_7_days', label: 'Last 7 Days' },
  { id: 'last_30_days', label: 'Last 30 Days' },
  { id: 'this_month', label: 'This Month' },
  { id: 'previous_month', label: 'Previous Month' },
  { id: 'custom', label: 'Custom' },
]);

export const COMPARE_MODE_OPTIONS = Object.freeze([
  { value: 'previous_period', label: 'Previous Equivalent Period' },
  { value: 'previous_month', label: 'Previous Month' },
  { value: 'previous_year', label: 'Previous Year' },
  { value: 'none', label: 'No Comparison' },
]);

export const DOW_LABELS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

export const getTodayInTimezone = (timezone = 'UTC', now = new Date()) => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC
  }
  return now.toISOString().slice(0, 10);
};

const shiftIsoDate = (isoDate, deltaDays) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
};

export const resolvePresetDateRange = (presetId, timezone = 'UTC', now = new Date()) => {
  const today = getTodayInTimezone(timezone, now);
  const [y, m] = today.split('-').map(Number);

  switch (presetId) {
    case 'today':
      return { startDate: today, endDate: today };
    case 'yesterday': {
      const yest = shiftIsoDate(today, -1);
      return { startDate: yest, endDate: yest };
    }
    case 'last_7_days':
      return { startDate: shiftIsoDate(today, -6), endDate: today };
    case 'last_30_days':
      return { startDate: shiftIsoDate(today, -29), endDate: today };
    case 'this_month': {
      const first = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
      return { startDate: first, endDate: today };
    }
    case 'previous_month': {
      const firstPrev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
      const lastPrev = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      return { startDate: firstPrev, endDate: lastPrev };
    }
    default:
      return { startDate: shiftIsoDate(today, -6), endDate: today };
  }
};

export const computePercentDelta = (current, previous) => {
  const c = Number(current ?? 0);
  const p = Number(previous ?? 0);
  if (!Number.isFinite(c) || !Number.isFinite(p)) return null;
  if (p === 0) {
    return c === 0 ? 0 : null;
  }
  return Math.round(((c - p) / Math.abs(p)) * 1000) / 10;
};

export const formatHourLabel = (hour) => {
  const h = Number(hour);
  if (!Number.isInteger(h) || h < 0 || h > 23) return '';
  if (h === 0) return '12a';
  if (h < 12) return `${h}a`;
  if (h === 12) return '12p';
  return `${h - 12}p`;
};
