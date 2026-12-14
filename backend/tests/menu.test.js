import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  normalizeMonetaryPrice,
  validateBulkMenuPayload,
  validateCategoryReorderPayload,
  validateMenuItemPayload,
} from '../src/validators/menu.validator.js';
import { validateAndOptimizeMenuImage } from '../src/services/menuMedia.service.js';
import { computeOperationalReadiness } from '../src/services/dashboard.service.js';

const CAT_ID = '11111111-1111-4111-8111-111111111111';
const CAT_ID_2 = '22222222-2222-4222-8222-222222222222';

test('menu.validator enforces currency minor-unit precision (JPY 0 decimals vs INR 2 decimals)', () => {
  assert.equal(normalizeMonetaryPrice(250, 'JPY'), 250);
  assert.throws(
    () => normalizeMonetaryPrice(250.5, 'JPY'),
    (err) => err.code === 'INVALID_CURRENCY_PRECISION'
  );
  assert.equal(normalizeMonetaryPrice(249.55, 'INR'), 249.55);
});

test('menu.validator rejects impossible required modifier groups and unknown fields', () => {
  assert.throws(
    () =>
      validateMenuItemPayload(
        {
          categoryId: CAT_ID,
          name: 'Truffle Pasta',
          basePrice: 450,
          restaurantId: CAT_ID_2, // forbidden
        },
        'INR'
      ),
    (err) => err.code === 'FORBIDDEN_MENU_FIELD'
  );

  assert.throws(
    () =>
      validateMenuItemPayload(
        {
          categoryId: CAT_ID,
          name: 'Truffle Pasta',
          basePrice: 450,
          modifierGroups: [
            {
              name: 'Sauce Choice',
              isRequired: true,
              minSelections: 2,
              maxSelections: 3,
              options: [
                { name: 'Marinara', additionalPrice: 0, isAvailable: true },
                { name: 'Alfredo', additionalPrice: 30, isAvailable: false },
              ],
            },
          ],
        },
        'INR'
      ),
    (err) => err.code === 'INVALID_MODIFIER_CONFIGURATION'
  );
});

test('menu.validator rejects duplicate category reorder IDs and duplicate bulk item IDs', () => {
  assert.throws(
    () => validateCategoryReorderPayload({ orderedCategoryIds: [CAT_ID, CAT_ID] }),
    (err) => err.code === 'INVALID_CATEGORY_ORDER'
  );
  assert.throws(
    () => validateBulkMenuPayload({ itemIds: [CAT_ID, CAT_ID], action: 'mark_unavailable' }),
    (err) => err.code === 'VALIDATION_ERROR'
  );
});

test('menuMedia.service rejects SVG/corrupt buffers and decodes/normalizes valid PNG to WebP', async () => {
  await assert.rejects(
    () => validateAndOptimizeMenuImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')),
    (err) => err.code === 'UNSUPPORTED_IMAGE_FORMAT'
  );

  await assert.rejects(
    () => validateAndOptimizeMenuImage(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x11, 0x22])),
    (err) => err.code === 'MALFORMED_IMAGE'
  );

  const validPng = await sharp({
    create: { width: 120, height: 90, channels: 3, background: { r: 200, g: 90, b: 50 } },
  })
    .png()
    .toBuffer();

  const optimized = await validateAndOptimizeMenuImage(validPng);
  assert.equal(optimized.mimeType, 'image/webp');
  assert.equal(optimized.width, 120);
  assert.equal(optimized.height, 90);
  assert.ok(optimized.byteSize > 0);
});

test('computeOperationalReadiness marks digital_menu complete only when active categories and valid menu items exist', () => {
  const venue = {
    name: 'Saffron Kitchen',
    description: 'Seasonal hearth dining.',
    contactEmail: 'hello@saffron.test',
    address: { city: 'Mumbai', country: 'India' },
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    taxRatePercent: 5,
  };

  const incomplete = computeOperationalReadiness(venue, {
    activeTeamCount: 2,
    pendingInvitationsCount: 0,
    activeCategoriesCount: 1,
    validReadyMenuItemsCount: 0,
  });
  const menuMilestoneIncomplete = incomplete.readiness.items.find((i) => i.id === 'digital_menu');
  assert.equal(menuMilestoneIncomplete.upcoming, false);
  assert.equal(menuMilestoneIncomplete.completed, false);

  const complete = computeOperationalReadiness(venue, {
    activeTeamCount: 2,
    pendingInvitationsCount: 0,
    activeCategoriesCount: 1,
    validReadyMenuItemsCount: 2,
  });
  const menuMilestoneComplete = complete.readiness.items.find((i) => i.id === 'digital_menu');
  assert.equal(menuMilestoneComplete.completed, true);
  assert.equal(complete.readiness.percent, 100);
});
