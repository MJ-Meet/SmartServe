import test from 'node:test';
import assert from 'node:assert/strict';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';
import { formatStockQuantity, getCompatibleUnits } from '../src/utils/inventoryUtils.js';

const REST_ID = '11111111-1111-4111-8111-111111111111';

test('workspaceUtils: exposes Inventory to owner, manager, and kitchen, and hides it from waiter', () => {
  for (const role of ['owner', 'manager', 'kitchen']) {
    const items = getWorkspaceNavigation(role, REST_ID).flatMap((g) => g.items);
    const inv = items.find((i) => i.id === 'inventory');
    assert.ok(inv, `${role} should have inventory nav item`);
    assert.equal(inv.available, true);
    assert.equal(inv.to, `/app/${REST_ID}/inventory`);
  }

  const waiterItems = getWorkspaceNavigation('waiter', REST_ID).flatMap((g) => g.items);
  assert.equal(
    waiterItems.some((i) => i.id === 'inventory'),
    false,
    'waiter must not see inventory nav item'
  );
});

test('inventoryUtils: filters compatible unit families and formats stock quantities', () => {
  assert.deepEqual(
    getCompatibleUnits('kg').map((u) => u.value),
    ['kg', 'g']
  );
  assert.deepEqual(
    getCompatibleUnits('ml').map((u) => u.value),
    ['l', 'ml']
  );
  assert.deepEqual(
    getCompatibleUnits('pcs').map((u) => u.value),
    ['pcs', 'unit']
  );

  assert.equal(formatStockQuantity(2.5, 'kg'), '2.5 kg');
  assert.equal(formatStockQuantity(0, 'pcs'), '0 pcs');
});
