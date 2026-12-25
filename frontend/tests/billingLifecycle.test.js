import test from 'node:test';
import assert from 'node:assert/strict';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';
import {
  buildPrintableInvoiceHtml,
  escapePrintHtml,
  validatePaymentInput,
} from '../src/utils/billingUtils.js';

const REST_ID = '11111111-1111-4111-8111-111111111111';

test('workspaceUtils: exposes Billing to owner, manager, and waiter, and hides it from kitchen', () => {
  for (const role of ['owner', 'manager', 'waiter']) {
    const groups = getWorkspaceNavigation(role, REST_ID);
    const items = groups.flatMap((g) => g.items);
    const billing = items.find((i) => i.id === 'billing');
    assert.ok(billing, `${role} should have billing nav item`);
    assert.equal(billing.available, true);
    assert.equal(billing.to, `/app/${REST_ID}/billing`);
  }

  const kitchenItems = getWorkspaceNavigation('kitchen', REST_ID).flatMap((g) => g.items);
  assert.equal(
    kitchenItems.some((i) => i.id === 'billing'),
    false,
    'kitchen must not see billing nav item'
  );
});

test('billingService: validates partial/full payment amounts and blocks overpayment', () => {
  assert.equal(validatePaymentInput({ amount: 100, balanceDue: 250 }).valid, true);
  assert.equal(validatePaymentInput({ amount: 250, balanceDue: 250 }).valid, true);
  assert.equal(validatePaymentInput({ amount: 0, balanceDue: 250 }).valid, false);
  assert.equal(validatePaymentInput({ amount: -10, balanceDue: 250 }).valid, false);
  assert.equal(validatePaymentInput({ amount: 250.5, balanceDue: 250 }).valid, false);
});

test('billingService: escapes untrusted strings in printable invoice HTML', () => {
  assert.equal(escapePrintHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const html = buildPrintableInvoiceHtml(
    {
      bill: {
        billNumber: 'INV-0001',
        tableNumber: 'T-01',
        status: 'paid',
        currency: 'INR',
        subtotalAmount: 200,
        discountAmount: 0,
        taxRatePercent: 5,
        taxAmount: 10,
        serviceChargePercent: 0,
        serviceChargeAmount: 0,
        totalAmount: 210,
        amountPaid: 210,
        balanceDue: 0,
      },
      items: [
        {
          itemName: '<img src=x onerror=alert(1)>',
          quantity: 1,
          unitPrice: 200,
          lineTotal: 200,
        },
      ],
      payments: [],
    },
    '<b>Evil Bistro</b>'
  );

  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<b>Evil Bistro</b>'), false);
  assert.equal(html.includes('&lt;b&gt;Evil Bistro&lt;/b&gt;'), true);
});
