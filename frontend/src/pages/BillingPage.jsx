import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CreditCard,
  FileText,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import {
  BILL_STATUS_META,
  PAYMENT_METHOD_LABELS,
  buildPrintableInvoiceHtml,
  createBillingService,
  formatBillingMoney,
  makeBillingUuid,
  validatePaymentInput,
} from '../services/billingService';
import { createRealtimeSocket } from '../services/socketClient';

const STATUS_FILTERS = [
  { id: 'all', label: 'All Bills' },
  { id: 'issued', label: 'Issued' },
  { id: 'partially_paid', label: 'Partially Paid' },
  { id: 'paid', label: 'Paid' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'refunded', label: 'Refunded' },
];

export function BillingPage() {
  const { activeRestaurant, activeRole, getTenantApiClient } = useAppContext();
  const { session, sessionEpoch = 0 } = useAuth();
  const restaurantId = activeRestaurant?.id || null;
  const currency = activeRestaurant?.currency || 'INR';

  const canAccessBilling = ['owner', 'manager', 'waiter'].includes(activeRole);
  const canAdminBilling = ['owner', 'manager'].includes(activeRole);

  const billingService = useMemo(() => {
    if (!restaurantId || !canAccessBilling) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurantId;
    return createBillingService(client);
  }, [restaurantId, canAccessBilling, getTenantApiClient, sessionEpoch]);

  const [sessions, setSessions] = useState([]);
  const [bills, setBills] = useState([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [socketLive, setSocketLive] = useState(false);

  // Selected bill detail
  const [selectedBillId, setSelectedBillId] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Generate Bill modal
  const [genSession, setGenSession] = useState(null);
  const [genDiscount, setGenDiscount] = useState('0');
  const [genDiscountReason, setGenDiscountReason] = useState('');
  const [genServiceCharge, setGenServiceCharge] = useState('0');
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState('');
  const genIdemRef = useRef(null);

  // Manual Payment modal
  const [payBill, setPayBill] = useState(null);
  const [payMethod, setPayMethod] = useState('cash');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payCloseSession, setPayCloseSession] = useState(true);
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');
  const payIdemRef = useRef(null);

  // Cancel Bill modal
  const [cancelBillTarget, setCancelBillTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');

  // Refund modal
  const [refundTarget, setRefundTarget] = useState(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState('');
  const refundIdemRef = useRef(null);

  const loadGenRef = useRef(0);
  const abortRef = useRef(null);

  const loadBillingData = useCallback(
    async ({ silent = false } = {}) => {
      if (!billingService || !restaurantId || !canAccessBilling) return;
      const gen = ++loadGenRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (!silent) setLoading(true);
      setError('');
      try {
        const [unbilledList, billList] = await Promise.all([
          billingService.listUnbilledSessions(controller.signal),
          billingService.listBills(statusFilter, controller.signal),
        ]);
        if (gen !== loadGenRef.current) return;
        setSessions(unbilledList);
        setBills(billList);
      } catch (err) {
        if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
        if (gen !== loadGenRef.current) return;
        setError(
          err?.response?.data?.error?.message || 'Unable to load billing workspace.'
        );
      } finally {
        if (gen === loadGenRef.current) setLoading(false);
      }
    },
    [billingService, restaurantId, canAccessBilling, statusFilter]
  );

  const loadBillDetail = useCallback(
    async (billId) => {
      if (!billingService || !billId || !canAccessBilling) return;
      setSelectedBillId(billId);
      setDetailLoading(true);
      try {
        const detail = await billingService.getBillDetail(billId);
        setSelectedDetail(detail);
      } catch (err) {
        setError(err?.response?.data?.error?.message || 'Unable to load bill details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [billingService, canAccessBilling]
  );

  // Reset state on workspace switch
  useEffect(() => {
    setSessions([]);
    setBills([]);
    setSelectedBillId(null);
    setSelectedDetail(null);
    setNotice('');
    setError('');
  }, [restaurantId]);

  useEffect(() => {
    loadBillingData();
    return () => abortRef.current?.abort();
  }, [loadBillingData]);

  // Real-time Socket.IO subscription
  useEffect(() => {
    if (!restaurantId || !session?.access_token || !canAccessBilling) return undefined;
    const sock = createRealtimeSocket({
      authPayload: {
        token: session.access_token,
        restaurantId,
      },
      onStatusChange: (st) => setSocketLive(st === 'connected'),
      onEvent: (eventName) => {
        if (
          eventName === 'bill:created' ||
          eventName === 'bill:updated' ||
          eventName === 'payment:updated'
        ) {
          loadBillingData({ silent: true });
          if (selectedBillId) {
            loadBillDetail(selectedBillId);
          }
        }
      },
    });
    return () => sock.close();
  }, [restaurantId, session?.access_token, canAccessBilling, loadBillingData, selectedBillId, loadBillDetail]);

  const kpis = useMemo(() => {
    let openCount = 0;
    let collected = 0;
    let outstanding = 0;
    for (const b of bills) {
      if (b.status === 'issued' || b.status === 'partially_paid') {
        openCount += 1;
        outstanding += Number(b.balanceDue || 0);
      }
      if (b.status !== 'cancelled') {
        collected += Number(b.paidAmount ?? b.amountPaid ?? 0);
      }
    }
    return {
      unbilledCount: sessions.length,
      openCount,
      collected,
      outstanding,
    };
  }, [sessions, bills]);

  const openGenerateModal = (sess) => {
    genIdemRef.current = makeBillingUuid();
    setGenSession(sess);
    setGenDiscount('0');
    setGenDiscountReason('');
    setGenServiceCharge('0');
    setGenError('');
  };

  const handleGenerateBill = async (e) => {
    e.preventDefault();
    if (!billingService || !genSession || genBusy) return;
    setGenBusy(true);
    setGenError('');
    try {
      const res = await billingService.generateBill({
        sessionId: genSession.sessionId,
        idempotencyKey: genIdemRef.current || makeBillingUuid(),
        discountAmount: canAdminBilling ? Number(genDiscount || 0) : 0,
        discountReason: canAdminBilling && genDiscountReason.trim() ? genDiscountReason.trim() : null,
        serviceChargePercent: canAdminBilling ? Number(genServiceCharge || 0) : 0,
      });
      setGenSession(null);
      setNotice(`Invoice ${res?.bill?.billNumber || ''} generated.`);
      await loadBillingData({ silent: true });
      if (res?.bill?.id) {
        await loadBillDetail(res.bill.id);
      }
    } catch (err) {
      setGenError(err?.response?.data?.error?.message || 'Unable to generate bill.');
    } finally {
      setGenBusy(false);
    }
  };

  const openPaymentModal = (bill) => {
    payIdemRef.current = makeBillingUuid();
    setPayBill(bill);
    setPayMethod('cash');
    setPayAmount(Number(bill.balanceDue || 0).toFixed(2));
    setPayRef('');
    setPayNotes('');
    setPayCloseSession(true);
    setPayError('');
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!billingService || !payBill || payBusy) return;
    const validation = validatePaymentInput({
      amount: payAmount,
      balanceDue: payBill.balanceDue,
    });
    if (!validation.valid) {
      setPayError(validation.error);
      return;
    }

    setPayBusy(true);
    setPayError('');
    try {
      await billingService.recordManualPayment(payBill.id, {
        idempotencyKey: payIdemRef.current || makeBillingUuid(),
        method: payMethod,
        amount: Number(payAmount),
        referenceCode: payRef.trim() || null,
        notes: payNotes.trim() || null,
        closeSessionIfPaid: payCloseSession,
      });
      const paidId = payBill.id;
      setPayBill(null);
      setNotice('Payment recorded successfully.');
      await loadBillingData({ silent: true });
      await loadBillDetail(paidId);
    } catch (err) {
      setPayError(err?.response?.data?.error?.message || 'Unable to record payment.');
    } finally {
      setPayBusy(false);
    }
  };

  const handleCancelBill = async (e) => {
    e.preventDefault();
    if (!billingService || !cancelBillTarget || cancelBusy) return;
    setCancelBusy(true);
    setCancelError('');
    try {
      await billingService.cancelBill(cancelBillTarget.id, {
        expectedVersion: cancelBillTarget.version,
        reason: cancelReason.trim(),
      });
      const cancelledId = cancelBillTarget.id;
      setCancelBillTarget(null);
      setCancelReason('');
      setNotice('Bill cancelled.');
      await loadBillingData({ silent: true });
      await loadBillDetail(cancelledId);
    } catch (err) {
      setCancelError(err?.response?.data?.error?.message || 'Unable to cancel bill.');
    } finally {
      setCancelBusy(false);
    }
  };

  const openRefundModal = (payment) => {
    refundIdemRef.current = makeBillingUuid();
    setRefundTarget(payment);
    setRefundAmount(Number(payment.amount || 0).toFixed(2));
    setRefundReason('');
    setRefundError('');
  };

  const handleCreateRefund = async (e) => {
    e.preventDefault();
    if (!billingService || !refundTarget || refundBusy) return;
    setRefundBusy(true);
    setRefundError('');
    try {
      await billingService.createRefund({
        paymentId: refundTarget.id,
        idempotencyKey: refundIdemRef.current || makeBillingUuid(),
        amount: Number(refundAmount),
        reason: refundReason.trim(),
      });
      setRefundTarget(null);
      setNotice('Refund recorded.');
      await loadBillingData({ silent: true });
      if (selectedBillId) {
        await loadBillDetail(selectedBillId);
      }
    } catch (err) {
      setRefundError(err?.response?.data?.error?.message || 'Unable to process refund.');
    } finally {
      setRefundBusy(false);
    }
  };

  const handlePrintInvoice = () => {
    if (!selectedDetail) return;
    const html = buildPrintableInvoiceHtml(selectedDetail, activeRestaurant?.name);
    const win = window.open('', '_blank', 'width=560,height=720');
    if (!win) {
      setError('Popup blocked. Please allow popups to print invoices.');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  // Kitchen role guard — render clear restriction without making unauthorized API calls
  if (!canAccessBilling) {
    return (
      <div className="mx-auto max-w-xl py-12">
        <div className="surface-card space-y-4 p-6 text-center">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
          <h1 className="text-lg font-bold text-ink">Billing Access Restricted</h1>
          <p className="text-sm text-ink-secondary">
            Billing, invoicing, and payment settlement are available to Owners, Managers, and Waiters.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
            <Receipt className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-ink">Billing & Payments</h1>
            <p className="text-xs text-ink-secondary">
              Server-authoritative invoicing, partial payments, and settlement for {activeRestaurant?.name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
              socketLive
                ? 'bg-emerald-50 text-emerald-800'
                : 'bg-stone-100 text-stone-600'
            }`}
          >
            {socketLive ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {socketLive ? 'Live' : 'Syncing'}
          </span>
          <button
            type="button"
            onClick={() => loadBillingData()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas-subtle"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="surface-card p-4">
          <p className="text-xs font-medium text-ink-muted">Unbilled Sessions</p>
          <p className="mt-1 text-2xl font-bold text-ink">{kpis.unbilledCount}</p>
        </div>
        <div className="surface-card p-4">
          <p className="text-xs font-medium text-ink-muted">Open Bills</p>
          <p className="mt-1 text-2xl font-bold text-ink">{kpis.openCount}</p>
        </div>
        <div className="surface-card p-4">
          <p className="text-xs font-medium text-ink-muted">Collected (Filtered)</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {formatBillingMoney(kpis.collected, currency)}
          </p>
        </div>
        <div className="surface-card p-4">
          <p className="text-xs font-medium text-ink-muted">Outstanding Balance</p>
          <p className="mt-1 text-2xl font-bold text-amber-700">
            {formatBillingMoney(kpis.outstanding, currency)}
          </p>
        </div>
      </div>

      {/* Unbilled Sessions Ready to Invoice */}
      <section className="surface-card p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-ink">Active Sessions Ready for Billing</h2>
            <p className="text-xs text-ink-secondary">
              Tables with confirmed orders that have not yet been invoiced.
            </p>
          </div>
        </div>
        {loading ? (
          <p className="py-4 text-center text-xs text-ink-muted">Loading unbilled sessions…</p>
        ) : sessions.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line py-6 text-center text-xs text-ink-muted">
            All active table sessions with eligible orders have been billed.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {sessions.map((s) => (
              <div
                key={s.sessionId}
                className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas p-4"
              >
                <div>
                  <p className="text-sm font-bold text-ink">
                    Table {s.tableNumber}
                    {s.tableDisplayName ? ` · ${s.tableDisplayName}` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    {s.unbilledOrderCount} order{s.unbilledOrderCount === 1 ? '' : 's'} ·{' '}
                    <strong className="text-ink">
                      {formatBillingMoney(s.unbilledTotal, currency)}
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openGenerateModal(s)}
                  className="shrink-0 rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
                >
                  Generate Bill
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bills Table & Detail Split */}
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="surface-card p-5 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-ink">Invoices & Settlement</h2>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                    statusFilter === f.id
                      ? 'bg-ink text-canvas-surface'
                      : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p className="py-8 text-center text-xs text-ink-muted">Loading bills…</p>
          ) : bills.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line py-10 text-center text-xs text-ink-muted">
              No bills match the current filter.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                    <th className="py-2 pr-3">Invoice</th>
                    <th className="py-2 pr-3">Table</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {bills.map((b) => {
                    const meta = BILL_STATUS_META[b.status] || BILL_STATUS_META.issued;
                    const isSelected = selectedBillId === b.id;
                    return (
                      <tr
                        key={b.id}
                        onClick={() => loadBillDetail(b.id)}
                        className={`cursor-pointer transition-colors hover:bg-canvas-subtle ${
                          isSelected ? 'bg-brand/5' : ''
                        }`}
                      >
                        <td className="py-3 pr-3 font-mono font-semibold text-ink">
                          {b.billNumber}
                        </td>
                        <td className="py-3 pr-3 text-ink-secondary">T-{b.tableNumber}</td>
                        <td className="py-3 pr-3">
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.tone}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 pr-3 text-right font-semibold text-ink">
                          {formatBillingMoney(b.totalAmount, b.currency)}
                        </td>
                        <td className="py-3 text-right font-semibold text-amber-800">
                          {formatBillingMoney(b.balanceDue, b.currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Bill Detail Panel */}
        <aside className="surface-card p-5 lg:col-span-5">
          {!selectedBillId ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center text-ink-muted">
              <FileText className="h-8 w-8 opacity-50" />
              <p className="mt-2 text-xs font-medium">Select an invoice to inspect details, record payment, or print.</p>
            </div>
          ) : detailLoading || !selectedDetail?.bill ? (
            <p className="py-10 text-center text-xs text-ink-muted">Loading invoice details…</p>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-mono text-xs font-bold text-brand">
                    {selectedDetail.bill.billNumber}
                  </p>
                  <h3 className="text-base font-bold text-ink">
                    Table {selectedDetail.bill.tableNumber}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={handlePrintInvoice}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-canvas-subtle"
                >
                  <Printer className="h-3.5 w-3.5" /> Print
                </button>
              </div>

              {/* Line Items */}
              <div className="rounded-xl border border-line bg-canvas p-3">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Itemized Breakdown
                </p>
                <ul className="divide-y divide-line text-xs">
                  {(selectedDetail.bill.items || selectedDetail.items || []).map((it) => (
                    <li key={it.id} className="flex justify-between gap-2 py-1.5">
                      <span>
                        <strong>{it.quantity}×</strong> {it.name || it.itemName}
                        {it.variantLabel ? ` (${it.variantLabel})` : ''}
                      </span>
                      <span className="font-medium">
                        {formatBillingMoney(it.lineTotal, selectedDetail.bill.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
                  <div className="flex justify-between text-ink-secondary">
                    <span>Subtotal</span>
                    <span>{formatBillingMoney(selectedDetail.bill.subtotalAmount, selectedDetail.bill.currency)}</span>
                  </div>
                  {Number(selectedDetail.bill.discountAmount) > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount</span>
                      <span>-{formatBillingMoney(selectedDetail.bill.discountAmount, selectedDetail.bill.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-ink-secondary">
                    <span>Tax ({selectedDetail.bill.taxRatePercent}%)</span>
                    <span>{formatBillingMoney(selectedDetail.bill.taxAmount, selectedDetail.bill.currency)}</span>
                  </div>
                  {Number(selectedDetail.bill.serviceChargeAmount) > 0 && (
                    <div className="flex justify-between text-ink-secondary">
                      <span>Service Charge ({selectedDetail.bill.serviceChargePercent}%)</span>
                      <span>{formatBillingMoney(selectedDetail.bill.serviceChargeAmount, selectedDetail.bill.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-1 text-sm font-bold text-ink">
                    <span>Total</span>
                    <span>{formatBillingMoney(selectedDetail.bill.totalAmount, selectedDetail.bill.currency)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700">
                    <span>Paid</span>
                    <span>{formatBillingMoney(selectedDetail.bill.paidAmount ?? selectedDetail.bill.amountPaid ?? 0, selectedDetail.bill.currency)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-amber-800">
                    <span>Balance Due</span>
                    <span>{formatBillingMoney(selectedDetail.bill.balanceDue, selectedDetail.bill.currency)}</span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap gap-2">
                {['issued', 'partially_paid'].includes(selectedDetail.bill.status) &&
                  Number(selectedDetail.bill.balanceDue) > 0 && (
                    <button
                      type="button"
                      onClick={() => openPaymentModal(selectedDetail.bill)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
                    >
                      <Banknote className="h-4 w-4" /> Record Payment
                    </button>
                  )}
                {canAdminBilling &&
                  selectedDetail.bill.status === 'issued' &&
                  Number(selectedDetail.bill.paidAmount ?? selectedDetail.bill.amountPaid ?? 0) === 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCancelBillTarget(selectedDetail.bill);
                        setCancelReason('');
                        setCancelError('');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
                    >
                      <XCircle className="h-4 w-4" /> Cancel Bill
                    </button>
                  )}
              </div>

              {/* Payments & Refunds History */}
              {(selectedDetail.bill.payments || selectedDetail.payments || []).length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Payments
                  </p>
                  <ul className="space-y-2 text-xs">
                    {(selectedDetail.bill.payments || selectedDetail.payments || []).map((p) => {
                      const methodKey = p.paymentMethod || p.method;
                      const refCode = p.providerReference || p.referenceCode;
                      return (
                        <li
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-line bg-canvas px-3 py-2"
                        >
                          <div>
                            <p className="font-semibold text-ink">
                              {PAYMENT_METHOD_LABELS[methodKey] || methodKey} ·{' '}
                              {formatBillingMoney(p.amount, p.currency)}
                            </p>
                            <p className="text-[11px] text-ink-muted">
                              Status: {p.status}
                              {refCode ? ` · Ref: ${refCode}` : ''}
                            </p>
                          </div>
                          {canAdminBilling && p.status === 'succeeded' && (
                            <button
                              type="button"
                              onClick={() => openRefundModal(p)}
                              className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-ink hover:bg-canvas-subtle"
                            >
                              <RotateCcw className="h-3 w-3" /> Refund
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {(selectedDetail.bill.refunds || selectedDetail.refunds || []).length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Refunds
                  </p>
                  <ul className="space-y-1.5 text-xs">
                    {(selectedDetail.bill.refunds || selectedDetail.refunds || []).map((r) => (
                      <li
                        key={r.id}
                        className="flex justify-between rounded-xl border border-purple-200 bg-purple-50/60 px-3 py-2 text-purple-900"
                      >
                        <span>{r.reason}</span>
                        <strong>-{formatBillingMoney(r.amount, selectedDetail.bill.currency)}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* MODAL: GENERATE BILL */}
      {genSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleGenerateBill} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">
                Generate Bill · Table {genSession.tableNumber}
              </h2>
              <button type="button" onClick={() => setGenSession(null)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-ink-secondary">
              Includes {genSession.unbilledOrderCount} eligible order(s). Exact subtotal and tax are computed server-side.
            </p>
            {genError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{genError}</div>}
            {canAdminBilling && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink">Discount Amount ({currency})</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={genDiscount}
                    onChange={(e) => setGenDiscount(e.target.value)}
                    className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink">Discount Reason (optional)</label>
                  <input
                    type="text"
                    maxLength={200}
                    value={genDiscountReason}
                    onChange={(e) => setGenDiscountReason(e.target.value)}
                    placeholder="e.g., Loyalty discount"
                    className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink">Service Charge (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="0.1"
                    value={genServiceCharge}
                    onChange={(e) => setGenServiceCharge(e.target.value)}
                    className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGenSession(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={genBusy}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {genBusy ? 'Generating…' : 'Issue Invoice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: RECORD MANUAL PAYMENT */}
      {payBill && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleRecordPayment} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">
                Record Payment · {payBill.billNumber}
              </h2>
              <button type="button" onClick={() => setPayBill(null)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-ink-secondary">
              Remaining balance due:{' '}
              <strong className="text-ink">
                {formatBillingMoney(payBill.balanceDue, payBill.currency)}
              </strong>
            </p>
            {payError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{payError}</div>}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPayMethod('cash')}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                  payMethod === 'cash'
                    ? 'border-brand bg-brand/10 text-brand'
                    : 'border-line text-ink-secondary'
                }`}
              >
                <Banknote className="h-4 w-4" /> Cash
              </button>
              <button
                type="button"
                onClick={() => setPayMethod('card_manual')}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                  payMethod === 'card_manual'
                    ? 'border-brand bg-brand/10 text-brand'
                    : 'border-line text-ink-secondary'
                }`}
              >
                <CreditCard className="h-4 w-4" /> Card (POS)
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Amount ({payBill.currency})</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Reference / POS Receipt # (optional)</label>
              <input
                type="text"
                maxLength={100}
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="e.g., POS-98421"
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Notes (optional)</label>
              <input
                type="text"
                maxLength={250}
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={payCloseSession}
                onChange={(e) => setPayCloseSession(e.target.checked)}
              />
              Close dining session automatically once bill is fully paid
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayBill(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={payBusy}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {payBusy ? 'Recording…' : 'Confirm Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: CANCEL BILL */}
      {cancelBillTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleCancelBill} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <h2 className="text-base font-bold text-ink">Cancel {cancelBillTarget.billNumber}</h2>
            {cancelError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{cancelError}</div>}
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Cancellation Reason *</label>
              <input
                type="text"
                required
                maxLength={250}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g., Recalculating discount"
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelBillTarget(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Keep Bill
              </button>
              <button
                type="submit"
                disabled={cancelBusy || !cancelReason.trim()}
                className="rounded-xl bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {cancelBusy ? 'Cancelling…' : 'Cancel Invoice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: REFUND PAYMENT */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleCreateRefund} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <h2 className="text-base font-bold text-ink">Record Refund</h2>
            {refundError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{refundError}</div>}
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Refund Amount ({refundTarget.currency})</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Refund Reason *</label>
              <input
                type="text"
                required
                maxLength={250}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g., Duplicate charge"
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={refundBusy || !refundReason.trim()}
                className="rounded-xl bg-purple-700 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-800 disabled:opacity-50"
              >
                {refundBusy ? 'Processing…' : 'Confirm Refund'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
