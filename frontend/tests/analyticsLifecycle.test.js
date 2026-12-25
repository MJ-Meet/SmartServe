import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePercentDelta,
  formatHourLabel,
  getTodayInTimezone,
  resolvePresetDateRange,
} from '../src/utils/analyticsUtils.js';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';

test('getTodayInTimezone & resolvePresetDateRange respect restaurant IANA timezone over UTC', () => {
  // 2026-02-28 20:00:00Z is already 2026-03-01 01:30:00 in Asia/Kolkata (UTC+5:30)
  const instant = new Date('2026-02-28T20:00:00.000Z');
  assert.equal(getTodayInTimezone('UTC', instant), '2026-02-28');
  assert.equal(getTodayInTimezone('Asia/Kolkata', instant), '2026-03-01');

  const todayIst = resolvePresetDateRange('today', 'Asia/Kolkata', instant);
  assert.deepEqual(todayIst, { startDate: '2026-03-01', endDate: '2026-03-01' });

  const prevMonthIst = resolvePresetDateRange('previous_month', 'Asia/Kolkata', instant);
  assert.deepEqual(prevMonthIst, { startDate: '2026-02-01', endDate: '2026-02-28' });

  // Leap year Feb 2024
  const marchLeap = new Date('2024-03-10T12:00:00.000Z');
  const prevMonthLeap = resolvePresetDateRange('previous_month', 'UTC', marchLeap);
  assert.deepEqual(prevMonthLeap, { startDate: '2024-02-01', endDate: '2024-02-29' });
});

test('computePercentDelta & formatHourLabel handle zero baselines and 24-hour labels', () => {
  assert.equal(computePercentDelta(150, 100), 50);
  assert.equal(computePercentDelta(80, 100), -20);
  assert.equal(computePercentDelta(0, 0), 0);
  assert.equal(computePercentDelta(50, 0), null);

  assert.equal(formatHourLabel(0), '12a');
  assert.equal(formatHourLabel(12), '12p');
  assert.equal(formatHourLabel(18), '6p');
});

test('getWorkspaceNavigation enables Analytics & Reports for owner/manager only (hidden from kitchen/waiter)', () => {
  const rid = '11111111-1111-4111-8111-111111111111';
  const ownerNav = getWorkspaceNavigation('owner', rid).flatMap((g) => g.items);
  assert.ok(ownerNav.some((i) => i.id === 'analytics' && i.available === true));
  assert.ok(ownerNav.some((i) => i.id === 'reports' && i.available === true));

  const kitchenNav = getWorkspaceNavigation('kitchen', rid).flatMap((g) => g.items);
  assert.ok(!kitchenNav.some((i) => i.id === 'analytics' || i.id === 'reports'));

  const waiterNav = getWorkspaceNavigation('waiter', rid).flatMap((g) => g.items);
  assert.ok(!waiterNav.some((i) => i.id === 'analytics' || i.id === 'reports'));
});
