import test from 'node:test';
import assert from 'node:assert/strict';
import { generateQrMatrix, generateQrSvgMarkup } from '../src/utils/qrCodeSvg.js';
import { validateMenuItemDraft } from '../src/utils/menuValidation.js';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';

test('generateQrMatrix and generateQrSvgMarkup produce valid deterministic QR SVG', () => {
  const url = 'https://smartserve.app/q/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const { size, modules } = generateQrMatrix(url);
  assert.ok(size >= 29 && size <= 57, `Expected QR size in valid range, got ${size}`);
  assert.equal(modules.length, size);
  // Top-left finder pattern corner must be dark
  assert.equal(modules[0][0], 1);
  assert.equal(modules[0][6], 1);
  assert.equal(modules[6][0], 1);

  const svg = generateQrSvgMarkup(url, { pixelSize: 240 });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('width="240"'));
  assert.ok(svg.endsWith('</svg>'));
});

test('validateMenuItemDraft enforces FE-03 upper bounds for notes, variants, and modifiers', () => {
  const base = {
    name: 'Truffle Pasta',
    categoryId: 'cat-1',
    basePrice: '15.00',
    description: '',
    prepTimeMinutes: '',
    itemNotes: 'x'.repeat(251),
    variants: [],
    modifierGroups: [],
  };
  const notesErr = validateMenuItemDraft(base, 'USD');
  assert.ok(notesErr.itemNotes);

  const tooManyVariants = validateMenuItemDraft(
    {
      ...base,
      itemNotes: '',
      variants: Array.from({ length: 26 }, (_, i) => ({
        label: `Size ${i}`,
        price: '10',
        isAvailable: true,
      })),
    },
    'USD'
  );
  assert.ok(tooManyVariants.variants);

  const tooManyGroups = validateMenuItemDraft(
    {
      ...base,
      itemNotes: '',
      modifierGroups: Array.from({ length: 21 }, (_, i) => ({
        name: `Group ${i}`,
        isRequired: false,
        minSelections: 0,
        maxSelections: 1,
        options: [{ name: 'Opt', additionalPrice: '1', isAvailable: true }],
      })),
    },
    'USD'
  );
  assert.ok(tooManyGroups.modifierGroups);
});

test('getWorkspaceNavigation enables Phase 5-7 modules and enforces role isolation', () => {
  const rid = '11111111-1111-4111-8111-111111111111';

  const ownerItems = getWorkspaceNavigation('owner', rid).flatMap((g) => g.items);
  for (const id of ['menu', 'tables', 'orders', 'kitchen', 'waiter', 'settings']) {
    const found = ownerItems.find((i) => i.id === id);
    assert.ok(found && found.available === true && found.to, `Owner missing enabled nav ${id}`);
  }

  const kitchenItems = getWorkspaceNavigation('kitchen', rid).flatMap((g) => g.items);
  assert.ok(kitchenItems.some((i) => i.id === 'kitchen' && i.available === true));
  assert.ok(!kitchenItems.some((i) => i.id === 'waiter'));
  assert.ok(!kitchenItems.some((i) => i.id === 'menu'));

  const waiterItems = getWorkspaceNavigation('waiter', rid).flatMap((g) => g.items);
  assert.ok(waiterItems.some((i) => i.id === 'waiter' && i.available === true));
  assert.ok(waiterItems.some((i) => i.id === 'tables' && i.available === true));
  assert.ok(!waiterItems.some((i) => i.id === 'kitchen'));
  assert.ok(!waiterItems.some((i) => i.id === 'menu'));
});
