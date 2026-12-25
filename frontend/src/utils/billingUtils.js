export const BILL_STATUS_META = Object.freeze({
  draft: { label: 'Draft', tone: 'bg-stone-100 text-stone-700 border-stone-200' },
  issued: { label: 'Issued', tone: 'bg-blue-50 text-blue-800 border-blue-200' },
  partially_paid: { label: 'Partially Paid', tone: 'bg-amber-50 text-amber-900 border-amber-200' },
  paid: { label: 'Paid', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  cancelled: { label: 'Cancelled', tone: 'bg-stone-100 text-stone-600 border-stone-200' },
  refunded: { label: 'Refunded', tone: 'bg-purple-50 text-purple-800 border-purple-200' },
});

export const PAYMENT_METHOD_LABELS = Object.freeze({
  cash: 'Cash',
  card_manual: 'Card (POS)',
  upi: 'UPI',
  card_online: 'Card (Online)',
  wallet: 'Wallet',
});

export const makeBillingUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

export const validatePaymentInput = ({ amount, balanceDue }) => {
  const numericAmount = Number(amount);
  const numericBalance = Number(balanceDue);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return { valid: false, error: 'Payment amount must be greater than zero.' };
  }
  if (!Number.isFinite(numericBalance) || numericBalance <= 0) {
    return { valid: false, error: 'This bill has no remaining balance due.' };
  }
  if (numericAmount - numericBalance > 0.001) {
    return {
      valid: false,
      error: 'Payment amount cannot exceed the remaining balance due.',
    };
  }
  return { valid: true, error: '' };
};

export const escapePrintHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const formatBillingMoney = (amount, currency = 'INR') => {
  const num = Number(amount ?? 0);
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: String(currency || 'INR').toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number.isFinite(num) ? num : 0);
  } catch {
    return `${currency || 'INR'} ${(Number.isFinite(num) ? num : 0).toFixed(2)}`;
  }
};

export const buildPrintableInvoiceHtml = (detail, restaurantName = 'SmartServe Restaurant') => {
  const bill = detail?.bill || {};
  const items = Array.isArray(bill.items)
    ? bill.items
    : Array.isArray(detail?.items)
      ? detail.items
      : [];
  const payments = Array.isArray(bill.payments)
    ? bill.payments
    : Array.isArray(detail?.payments)
      ? detail.payments
      : [];
  const currency = bill.currency || 'INR';
  const paidAmount = bill.paidAmount ?? bill.amountPaid ?? 0;

  const rowsHtml = items
    .map(
      (it) => `
      <tr>
        <td>${escapePrintHtml(it.name || it.itemName)}${it.variantLabel ? ` (${escapePrintHtml(it.variantLabel)})` : ''}</td>
        <td style="text-align:center;">${escapePrintHtml(it.quantity)}</td>
        <td style="text-align:right;">${escapePrintHtml(formatBillingMoney(it.unitPrice, currency))}</td>
        <td style="text-align:right;">${escapePrintHtml(formatBillingMoney(it.lineTotal, currency))}</td>
      </tr>`
    )
    .join('');

  const paymentsHtml = payments
    .filter((p) => p.status === 'succeeded')
    .map(
      (p) => {
        const methodKey = p.paymentMethod || p.method;
        const refCode = p.providerReference || p.referenceCode;
        return `
      <tr>
        <td>${escapePrintHtml(PAYMENT_METHOD_LABELS[methodKey] || methodKey)}${refCode ? ` (${escapePrintHtml(refCode)})` : ''}</td>
        <td style="text-align:right;">${escapePrintHtml(formatBillingMoney(p.amount, p.currency || currency))}</td>
      </tr>`;
      }
    )
    .join('');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Invoice ${escapePrintHtml(bill.billNumber || '')}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; color: #1c1917; max-width: 480px; margin: 24px auto; padding: 16px; }
      h1 { font-size: 20px; margin: 0 0 4px; }
      .meta { font-size: 12px; color: #57534e; margin-bottom: 16px; }
      table { width: 100%; border-collapse: collapse; font-size: 13px; margin: 12px 0; }
      th, td { padding: 6px 4px; border-bottom: 1px solid #e7e5e4; text-align: left; }
      th { font-size: 11px; text-transform: uppercase; color: #78716c; }
      .totals td { border-bottom: none; padding: 3px 4px; }
      .grand { font-weight: 700; font-size: 15px; border-top: 2px solid #1c1917 !important; padding-top: 8px !important; }
      @media print { body { margin: 0; } }
    </style>
  </head>
  <body>
    <h1>${escapePrintHtml(restaurantName)}</h1>
    <div class="meta">
      <div><strong>Invoice:</strong> ${escapePrintHtml(bill.billNumber || '—')}</div>
      <div><strong>Table:</strong> ${escapePrintHtml(bill.tableNumber || '—')}</div>
      <div><strong>Status:</strong> ${escapePrintHtml(BILL_STATUS_META[bill.status]?.label || bill.status || '—')}</div>
      <div><strong>Issued:</strong> ${escapePrintHtml(bill.issuedAt ? new Date(bill.issuedAt).toLocaleString() : '—')}</div>
    </div>
    <table>
      <thead>
        <tr><th>Item</th><th style="text-align:center;">Qty</th><th style="text-align:right;">Unit</th><th style="text-align:right;">Total</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <table class="totals">
      <tbody>
        <tr><td>Subtotal</td><td style="text-align:right;">${escapePrintHtml(formatBillingMoney(bill.subtotalAmount, currency))}</td></tr>
        ${Number(bill.discountAmount) > 0 ? `<tr><td>Discount${bill.discountReason ? ` (${escapePrintHtml(bill.discountReason)})` : ''}</td><td style="text-align:right;">-${escapePrintHtml(formatBillingMoney(bill.discountAmount, currency))}</td></tr>` : ''}
        <tr><td>Tax (${escapePrintHtml(bill.taxRatePercent ?? 0)}%)</td><td style="text-align:right;">${escapePrintHtml(formatBillingMoney(bill.taxAmount, currency))}</td></tr>
        ${Number(bill.serviceChargeAmount) > 0 ? `<tr><td>Service Charge (${escapePrintHtml(bill.serviceChargePercent ?? 0)}%)</td><td style="text-align:right;">${escapePrintHtml(formatBillingMoney(bill.serviceChargeAmount, currency))}</td></tr>` : ''}
        <tr class="grand"><td>Total</td><td style="text-align:right;">${escapePrintHtml(formatBillingMoney(bill.totalAmount, currency))}</td></tr>
        <tr><td>Paid</td><td style="text-align:right;">${escapePrintHtml(formatBillingMoney(paidAmount, currency))}</td></tr>
        <tr><td><strong>Balance Due</strong></td><td style="text-align:right;"><strong>${escapePrintHtml(formatBillingMoney(bill.balanceDue, currency))}</strong></td></tr>
      </tbody>
    </table>
    ${paymentsHtml ? `<h2 style="font-size:13px;margin-top:16px;">Verified Payments</h2><table><tbody>${paymentsHtml}</tbody></table>` : ''}
    <p style="font-size:11px;color:#78716c;text-align:center;margin-top:24px;">Thank you for dining with us!</p>
  </body>
</html>`;
};
