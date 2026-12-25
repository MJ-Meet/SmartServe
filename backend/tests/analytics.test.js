import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  buildCsvDocument,
  escapeCsvCell,
  parseStrictIsoDate,
  validateCompareMode,
  validateDateRangeQuery,
  validateGranularity,
  validateOrdersReportQuery,
} from '../src/validators/analytics.validator.js';
import {
  getInventoryAnalyticsStatus,
  getPaymentsAnalyticsStatus,
} from '../src/services/analytics.service.js';
import { TEST_IDS, startMockSupabaseServer } from './helpers/mockSupabaseServer.js';

let mock;
let createApp;

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
  process.env.CORS_ORIGINS = 'http://localhost:5173';
  ({ createApp } = await import('../src/app.js'));
});

test.after(async () => {
  if (mock) await mock.close();
});

test('parseStrictIsoDate & validateDateRangeQuery handle leap years, month boundaries, and max 366-day cap', () => {
  assert.equal(parseStrictIsoDate('2024-02-29').iso, '2024-02-29');
  assert.throws(() => parseStrictIsoDate('2025-02-29'), /valid calendar date/);
  assert.throws(() => parseStrictIsoDate('2026-13-01'), /valid calendar date/);

  const ok = validateDateRangeQuery({ startDate: '2026-01-01', endDate: '2026-01-31' });
  assert.equal(ok.days, 31);

  assert.throws(
    () => validateDateRangeQuery({ startDate: '2026-02-10', endDate: '2026-02-01' }),
    /earlier/
  );
  assert.throws(
    () => validateDateRangeQuery({ startDate: '2025-01-01', endDate: '2026-02-01' }),
    /366 days/
  );
});

test('validateCompareMode, validateGranularity, and validateOrdersReportQuery enforce allow-lists', () => {
  assert.equal(validateCompareMode('previous_month'), 'previous_month');
  assert.throws(() => validateCompareMode('custom_sql'), /Unsupported/);

  assert.equal(validateGranularity('week'), 'week');
  assert.throws(() => validateGranularity('decade'), /Granularity/);

  const q = validateOrdersReportQuery({
    startDate: '2026-03-01',
    endDate: '2026-03-07',
    status: 'served',
    sortBy: 'total_amount',
    sortDir: 'asc',
    page: '2',
    pageSize: '50',
  });
  assert.equal(q.status, 'served');
  assert.equal(q.sortBy, 'total_amount');
  assert.equal(q.sortDir, 'asc');
  assert.equal(q.page, 2);
  assert.equal(q.pageSize, 50);

  assert.throws(
    () => validateOrdersReportQuery({ startDate: '2026-03-01', endDate: '2026-03-07', status: 'bogus' }),
    /Invalid order status/
  );
});

test('escapeCsvCell & buildCsvDocument prevent CSV formula injection and quote RFC-4180 safely', () => {
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
  assert.equal(escapeCsvCell('+SUM(A1:A5)'), `'+SUM(A1:A5)`);
  assert.equal(escapeCsvCell('-1+2'), `'-1+2`);
  assert.equal(escapeCsvCell('@HYPERLINK("http://x")'), `"'@HYPERLINK(""http://x"")"`);
  assert.equal(escapeCsvCell('Paneer, Tikka'), '"Paneer, Tikka"');

  const csv = buildCsvDocument(['Name', 'Amount'], [['=EVIL()', 120]]);
  assert.equal(csv, "Name,Amount\r\n'=EVIL(),120\r\n");
});

test('Phase 8/9 pending analytics endpoints return honest unavailable responses and enforce RBAC (401/403)', async () => {
  assert.equal(getPaymentsAnalyticsStatus().available, false);
  assert.equal(getInventoryAnalyticsStatus().available, false);

  const app = createApp();
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  try {
    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/restaurants/analytics/payments`, {
      headers: { 'X-Restaurant-Id': TEST_IDS.REST_A },
    });
    assert.equal(unauth.status, 401);

    // 2. Kitchen & Waiter -> 403
    for (const tok of ['token-active-kitchen', 'token-active-waiter']) {
      const denied = await fetch(`${baseUrl}/api/restaurants/analytics/payments`, {
        headers: { Authorization: `Bearer ${tok}`, 'X-Restaurant-Id': TEST_IDS.REST_A },
      });
      assert.equal(denied.status, 403);
    }

    // 3. Cross-tenant Manager -> 403
    const cross = await fetch(`${baseUrl}/api/restaurants/analytics/inventory`, {
      headers: { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_B },
    });
    assert.equal(cross.status, 403);

    // 4. Authorized Manager -> 200 honest pending payload
    const okPay = await fetch(`${baseUrl}/api/restaurants/analytics/payments`, {
      headers: { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_A },
    });
    assert.equal(okPay.status, 200);
    const body = await okPay.json();
    assert.equal(body.data.available, false);
    assert.equal(body.data.reason, 'PHASE_8_PENDING');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
