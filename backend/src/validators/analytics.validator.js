import { AppError } from '../utils/AppError.js';

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPARE_MODES = new Set(['previous_period', 'previous_month', 'previous_year', 'none']);
const GRANULARITIES = new Set(['day', 'week', 'month']);
const ORDER_STATUSES = new Set([
  'placed',
  'accepted',
  'preparing',
  'ready',
  'served',
  'rejected',
  'cancelled',
]);
const ORDER_SORT_FIELDS = new Set(['placed_at', 'total_amount', 'status', 'order_number']);
const MAX_RANGE_DAYS = 366;

export const parseStrictIsoDate = (raw, fieldName = 'date') => {
  if (typeof raw !== 'string' || !ISO_DATE_REGEX.test(raw.trim())) {
    throw new AppError(`${fieldName} must be in YYYY-MM-DD format.`, 400, 'INVALID_DATE_RANGE');
  }
  const clean = raw.trim();
  const [, yStr, mStr, dStr] = clean.match(ISO_DATE_REGEX);
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AppError(`${fieldName} is not a valid calendar date.`, 400, 'INVALID_DATE_RANGE');
  }
  return { iso: clean, utcMs: dt.getTime() };
};

export const validateDateRangeQuery = (query) => {
  const todayUtc = new Date();
  const defaultEnd = todayUtc.toISOString().slice(0, 10);
  const defaultStart = new Date(todayUtc.getTime() - 6 * 86400_000).toISOString().slice(0, 10);

  const start = parseStrictIsoDate(query?.startDate || defaultStart, 'startDate');
  const end = parseStrictIsoDate(query?.endDate || defaultEnd, 'endDate');

  if (end.utcMs < start.utcMs) {
    throw new AppError('endDate cannot be earlier than startDate.', 400, 'INVALID_DATE_RANGE');
  }

  const days = Math.floor((end.utcMs - start.utcMs) / 86400_000) + 1;
  if (days > MAX_RANGE_DAYS) {
    throw new AppError(
      `Date range cannot exceed ${MAX_RANGE_DAYS} days.`,
      400,
      'DATE_RANGE_TOO_LARGE'
    );
  }

  return { startDate: start.iso, endDate: end.iso, days };
};

export const validateCompareMode = (raw) => {
  if (!raw) return 'previous_period';
  const clean = String(raw).trim().toLowerCase();
  if (!COMPARE_MODES.has(clean)) {
    throw new AppError('Unsupported comparison mode.', 400, 'INVALID_COMPARE_MODE');
  }
  return clean;
};

export const validateGranularity = (raw) => {
  if (!raw) return 'day';
  const clean = String(raw).trim().toLowerCase();
  if (!GRANULARITIES.has(clean)) {
    throw new AppError('Granularity must be day, week, or month.', 400, 'INVALID_GRANULARITY');
  }
  return clean;
};

export const validateOptionalCategoryId = (raw) => {
  if (!raw) return null;
  const clean = String(raw).trim();
  if (!UUID_REGEX.test(clean)) {
    throw new AppError('categoryId must be a valid UUID.', 400, 'INVALID_IDENTIFIER');
  }
  return clean;
};

export const validateOrdersReportQuery = (query, { forExport = false } = {}) => {
  const range = validateDateRangeQuery(query);

  let status = null;
  if (typeof query?.status === 'string' && query.status.trim()) {
    const s = query.status.trim().toLowerCase();
    if (!ORDER_STATUSES.has(s)) {
      throw new AppError('Invalid order status filter.', 400, 'INVALID_ORDER_STATUS');
    }
    status = s;
  }

  const search =
    typeof query?.search === 'string' && query.search.trim()
      ? query.search.trim().slice(0, 60)
      : null;

  const sortByRaw = typeof query?.sortBy === 'string' ? query.sortBy.trim().toLowerCase() : 'placed_at';
  const sortBy = ORDER_SORT_FIELDS.has(sortByRaw) ? sortByRaw : 'placed_at';

  const sortDirRaw = typeof query?.sortDir === 'string' ? query.sortDir.trim().toLowerCase() : 'desc';
  const sortDir = sortDirRaw === 'asc' ? 'asc' : 'desc';

  const page = forExport ? 1 : Math.max(1, Number.parseInt(query?.page || '1', 10) || 1);
  const maxPageSize = forExport ? 500 : 100;
  const requestedSize = Number.parseInt(query?.pageSize || (forExport ? '500' : '25'), 10);
  const pageSize = Math.min(maxPageSize, Math.max(1, Number.isFinite(requestedSize) ? requestedSize : 25));

  return { ...range, status, search, sortBy, sortDir, page, pageSize };
};

/**
 * Escapes a single CSV cell per RFC-4180 and neutralizes spreadsheet formula
 * injection (`=`, `+`, `-`, `@`, tab, CR) by prefixing an apostrophe.
 */
export const escapeCsvCell = (value) => {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

export const buildCsvDocument = (headers, rows) => {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
};
