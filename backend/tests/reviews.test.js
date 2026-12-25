import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateGoogleReviewUrl,
  validateGuestSubmitReviewPayload,
  validateModerateReviewPayload,
  validateReviewFilterQuery,
  validateReviewResponsePayload,
  validateReviewSettingsPayload,
} from '../src/validators/reviews.validator.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

test('reviews.validator: validates guest review submissions, allows star-only, rejects out-of-range', () => {
  const starOnly = validateGuestSubmitReviewPayload({
    orderId: UUID_A,
    idempotencyKey: UUID_B,
    overallRating: 5,
  });
  assert.equal(starOnly.overallRating, 5);
  assert.equal(starOnly.reviewTitle, null);
  assert.equal(starOnly.reviewText, null);

  const full = validateGuestSubmitReviewPayload({
    orderId: UUID_A,
    idempotencyKey: UUID_B,
    overallRating: 4,
    foodRating: 5,
    serviceRating: 4,
    valueRating: 3,
    reviewTitle: '  Great\u0000 meal  ',
    reviewText: 'Loved the ambiance\nand quick service.',
  });
  assert.equal(full.reviewTitle, 'Great meal');
  assert.equal(full.foodRating, 5);

  assert.throws(
    () =>
      validateGuestSubmitReviewPayload({
        orderId: UUID_A,
        idempotencyKey: UUID_B,
        overallRating: 6,
      }),
    (err) => err.code === 'INVALID_REVIEW_RATING'
  );

  assert.throws(
    () =>
      validateGuestSubmitReviewPayload({
        orderId: UUID_A,
        idempotencyKey: UUID_B,
        overallRating: 4.5,
      }),
    (err) => err.code === 'INVALID_REVIEW_RATING'
  );
});

test('reviews.validator: enforces strict HTTPS-only Google review URLs', () => {
  assert.equal(
    validateGoogleReviewUrl('https://g.page/r/smartserve-bistro/review'),
    'https://g.page/r/smartserve-bistro/review'
  );
  assert.equal(validateGoogleReviewUrl('   '), null);

  for (const bad of [
    'http://g.page/r/smartserve/review',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://user:pass@g.page/review',
    'https://localhost/review',
  ]) {
    assert.throws(
      () => validateGoogleReviewUrl(bad),
      (err) => err.code === 'INVALID_GOOGLE_REVIEW_URL',
      `Should reject ${bad}`
    );
  }
});

test('reviews.validator: validates moderation, responses, settings, and query filters', () => {
  const mod = validateModerateReviewPayload({
    expectedVersion: 1,
    newStatus: 'published',
    reason: 'Verified dine-in order',
  });
  assert.equal(mod.newStatus, 'published');

  assert.throws(
    () =>
      validateModerateReviewPayload({
        expectedVersion: 1,
        newStatus: 'deleted',
        reason: 'Invalid status',
      }),
    (err) => err.code === 'INVALID_REVIEW_STATUS'
  );

  assert.throws(
    () =>
      validateModerateReviewPayload({
        expectedVersion: 1,
        newStatus: 'hidden',
        reason: 'x',
      }),
    (err) => err.code === 'MODERATION_REASON_REQUIRED'
  );

  const resp = validateReviewResponsePayload({ responseText: 'Thank you for visiting!' });
  assert.equal(resp.responseText, 'Thank you for visiting!');

  const settings = validateReviewSettingsPayload({
    reviewsEnabled: true,
    googleReviewUrl: 'https://g.page/r/test-bistro/review',
    reviewAutoPublish: true,
    dimensionsEnabled: { food: true, service: false, value: true },
  });
  assert.equal(settings.dimensionsEnabled.service, false);

  const query = validateReviewFilterQuery({
    startDate: '2026-12-01',
    endDate: '2026-12-25',
    status: 'published',
    rating: '5',
    limit: '25',
  });
  assert.equal(query.rating, 5);
  assert.equal(query.limit, 25);
});
