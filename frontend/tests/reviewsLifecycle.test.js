import test from 'node:test';
import assert from 'node:assert/strict';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';
import {
  isValidGoogleReviewUrl,
  resolveReviewDatePreset,
  validateReviewDraft,
} from '../src/utils/reviewsUtils.js';

const REST_ID = '11111111-1111-4111-8111-111111111111';

test('workspaceUtils: exposes Reviews to owner & manager only (hidden from kitchen & waiter)', () => {
  for (const role of ['owner', 'manager']) {
    const items = getWorkspaceNavigation(role, REST_ID).flatMap((g) => g.items);
    const rev = items.find((i) => i.id === 'reviews');
    assert.ok(rev, `${role} should have reviews nav item`);
    assert.equal(rev.available, true);
    assert.equal(rev.to, `/app/${REST_ID}/reviews`);
  }

  for (const role of ['kitchen', 'waiter']) {
    const items = getWorkspaceNavigation(role, REST_ID).flatMap((g) => g.items);
    assert.equal(
      items.some((i) => i.id === 'reviews'),
      false,
      `${role} must not see reviews nav item`
    );
  }
});

test('reviewsUtils: validates Google URLs, review drafts, and date presets', () => {
  assert.equal(isValidGoogleReviewUrl(''), true);
  assert.equal(isValidGoogleReviewUrl('https://g.page/r/smartserve/review'), true);
  assert.equal(isValidGoogleReviewUrl('http://g.page/r/smartserve/review'), false);
  assert.equal(isValidGoogleReviewUrl('javascript:alert(1)'), false);

  assert.equal(validateReviewDraft({ overallRating: 5 }).valid, true);
  assert.equal(validateReviewDraft({ overallRating: 0 }).valid, false);
  assert.equal(validateReviewDraft({ overallRating: 5, reviewTitle: 'a'.repeat(121) }).valid, false);

  const today = resolveReviewDatePreset('today', new Date('2026-12-25T10:00:00Z'));
  assert.deepEqual(today, { startDate: '2026-12-25', endDate: '2026-12-25' });
});
