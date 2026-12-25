import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  BellRing,
  CheckCircle2,
  ChefHat,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Star,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { guestQrService } from '../services/operationsService';
import { createRealtimeSocket } from '../services/socketClient';
import { DIETARY_OPTIONS, formatMenuMoney } from '../utils/menuValidation';
import { StarRatingInput } from '../components/reviews/StarRatingInput';
import { validateReviewDraft } from '../utils/reviewsUtils';

const DIETARY_LABELS = Object.fromEntries(DIETARY_OPTIONS.map((d) => [d.value, d.label]));

const SERVICE_QUICK_ACTIONS = [
  { type: 'call_waiter', label: 'Call Waiter' },
  { type: 'water', label: 'Request Water' },
  { type: 'cutlery', label: 'Need Cutlery' },
  { type: 'napkins', label: 'Need Napkins' },
  { type: 'bill', label: 'Request Bill' },
  { type: 'assistance', label: 'Table Assistance' },
];

const ORDER_STATUS_META = {
  placed: { label: 'Order Placed', color: 'bg-blue-50 text-blue-800 border-blue-200' },
  accepted: { label: 'Accepted by Kitchen', color: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  preparing: { label: 'Preparing', color: 'bg-amber-50 text-amber-900 border-amber-200' },
  ready: { label: 'Ready to Serve', color: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  served: { label: 'Served', color: 'bg-stone-100 text-stone-700 border-stone-200' },
  rejected: { label: 'Declined', color: 'bg-red-50 text-red-800 border-red-200' },
  cancelled: { label: 'Cancelled', color: 'bg-stone-100 text-stone-600 border-stone-200' },
};

const sessionKeyForQr = (qrToken) => `smartserve_guest_session_${qrToken.slice(0, 16)}`;
const cartKeyForSession = (sessionId) => `smartserve_guest_cart_${sessionId}`;

const makeUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

export function GuestQrPage() {
  const { qrToken } = useParams();
  const [sessionToken, setSessionToken] = useState('');
  const [sessionInfo, setSessionInfo] = useState(null);
  const [restaurant, setRestaurant] = useState(null);
  const [table, setTable] = useState(null);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fatalError, setFatalError] = useState('');

  const [activeTab, setActiveTab] = useState('menu'); // 'menu' | 'orders' | 'service'
  const [activeCategoryId, setActiveCategoryId] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Customization modal
  const [selectedItem, setSelectedItem] = useState(null);
  const [chosenVariantId, setChosenVariantId] = useState('');
  const [chosenModifiers, setChosenModifiers] = useState({});
  const [itemQty, setItemQty] = useState(1);
  const [itemNotes, setItemNotes] = useState('');
  const [modalError, setModalError] = useState('');

  // Cart & order submission
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [orderNotes, setOrderNotes] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [orderSuccess, setOrderSuccess] = useState('');

  // Live orders, bills, reviews & service requests
  const [orders, setOrders] = useState([]);
  const [bills, setBills] = useState([]);
  const [reviewConfig, setReviewConfig] = useState({
    reviewsEnabled: true,
    googleReviewUrl: null,
    dimensionsEnabled: { food: true, service: true, value: true },
  });
  const [submittedReviews, setSubmittedReviews] = useState([]);
  const [reviewOrderTarget, setReviewOrderTarget] = useState(null);
  const [revOverall, setRevOverall] = useState(0);
  const [revFood, setRevFood] = useState(0);
  const [revService, setRevService] = useState(0);
  const [revValue, setRevValue] = useState(0);
  const [revTitle, setRevTitle] = useState('');
  const [revText, setRevText] = useState('');
  const [revBusy, setRevBusy] = useState(false);
  const [revError, setRevError] = useState('');
  const [revDoneResult, setRevDoneResult] = useState(null);
  const reviewIdemRef = useRef(null);
  const [serviceRequests, setServiceRequests] = useState([]);
  const [customReqMsg, setCustomReqMsg] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [reqNotice, setReqNotice] = useState('');
  const [reqError, setReqError] = useState('');

  const pendingIdemKeyRef = useRef(null);

  const refreshLiveState = useCallback(async (tok) => {
    if (!tok) return;
    try {
      const [ordList, reqList, billList, revData] = await Promise.all([
        guestQrService.listOrders(tok),
        guestQrService.listServiceRequests(tok),
        guestQrService.getBills(tok).catch(() => []),
        guestQrService.getReviews(tok).catch(() => null),
      ]);
      setOrders(ordList);
      setServiceRequests(reqList);
      setBills(billList);
      if (revData?.config) setReviewConfig(revData.config);
      if (Array.isArray(revData?.reviews)) setSubmittedReviews(revData.reviews);
    } catch {
      // Silent refresh error; next tick will retry
    }
  }, []);

  const reviewedOrderIds = useMemo(
    () => new Set(submittedReviews.map((r) => r.orderId)),
    [submittedReviews]
  );

  const openReviewModal = (ord) => {
    reviewIdemRef.current = makeUuid();
    setReviewOrderTarget(ord);
    setRevOverall(0);
    setRevFood(0);
    setRevService(0);
    setRevValue(0);
    setRevTitle('');
    setRevText('');
    setRevError('');
    setRevDoneResult(null);
  };

  const handleSubmitReview = async (e) => {
    e.preventDefault();
    if (!sessionToken || !reviewOrderTarget || revBusy) return;
    const check = validateReviewDraft({
      overallRating: revOverall,
      reviewTitle: revTitle,
      reviewText: revText,
    });
    if (!check.valid) {
      setRevError(check.error);
      return;
    }
    setRevBusy(true);
    setRevError('');
    try {
      const data = await guestQrService.submitReview(sessionToken, {
        orderId: reviewOrderTarget.id,
        idempotencyKey: reviewIdemRef.current || makeUuid(),
        overallRating: revOverall,
        foodRating: revFood || null,
        serviceRating: revService || null,
        valueRating: revValue || null,
        reviewTitle: revTitle.trim() || null,
        reviewText: revText.trim() || null,
      });
      setRevDoneResult(data);
      await refreshLiveState(sessionToken);
    } catch (err) {
      setRevError(
        err?.response?.data?.error?.message ||
          'Unable to submit feedback right now. Please try again.'
      );
    } finally {
      setRevBusy(false);
    }
  };

  // Bootstrap QR session
  useEffect(() => {
    if (!qrToken) {
      setFatalError('Missing table QR code.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      setFatalError('');
      try {
        // Attempt to reuse an existing session for this QR token first
        const storedRaw = sessionStorage.getItem(sessionKeyForQr(qrToken));
        if (storedRaw) {
          try {
            const parsed = JSON.parse(storedRaw);
            if (parsed?.sessionToken) {
              const menuRes = await guestQrService.getMenu(parsed.sessionToken);
              if (cancelled) return;
              setSessionToken(parsed.sessionToken);
              setSessionInfo(menuRes.session);
              setRestaurant(menuRes.restaurant);
              setTable(menuRes.table);
              setCategories(menuRes.categories || []);
              refreshLiveState(parsed.sessionToken);
              setLoading(false);
              return;
            }
          } catch {
            sessionStorage.removeItem(sessionKeyForQr(qrToken));
          }
        }

        const res = await guestQrService.openSession(qrToken);
        if (cancelled) return;
        sessionStorage.setItem(
          sessionKeyForQr(qrToken),
          JSON.stringify({ sessionToken: res.sessionToken, sessionId: res.session.sessionId })
        );
        setSessionToken(res.sessionToken);
        setSessionInfo(res.session);
        setRestaurant(res.restaurant);
        setTable(res.table);
        setCategories(res.categories || []);
        refreshLiveState(res.sessionToken);
      } catch (err) {
        if (cancelled) return;
        setFatalError(
          err?.response?.data?.error?.message ||
            'Unable to open table menu. Please scan the latest QR code on your table.'
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    init();
    return () => {
      cancelled = true;
    };
  }, [qrToken, refreshLiveState]);

  // Hydrate / persist cart per session
  useEffect(() => {
    if (!sessionInfo?.sessionId) return;
    try {
      const saved = sessionStorage.getItem(cartKeyForSession(sessionInfo.sessionId));
      if (saved) setCart(JSON.parse(saved));
    } catch {
      // Ignore storage error
    }
  }, [sessionInfo?.sessionId]);

  useEffect(() => {
    if (!sessionInfo?.sessionId) return;
    try {
      sessionStorage.setItem(cartKeyForSession(sessionInfo.sessionId), JSON.stringify(cart));
    } catch {
      // Ignore storage error
    }
  }, [cart, sessionInfo?.sessionId]);

  // Real-time Socket.IO guest room + polling fallback
  useEffect(() => {
    if (!sessionToken) return undefined;
    const sock = createRealtimeSocket({
      authPayload: { guestSessionToken: sessionToken },
      onEvent: (eventName) => {
        if (
          eventName === 'order:status_updated' ||
          eventName === 'service_request:updated' ||
          eventName === 'bill:created' ||
          eventName === 'bill:updated' ||
          eventName === 'payment:updated'
        ) {
          refreshLiveState(sessionToken);
        } else if (eventName === 'session:revoked') {
          setFatalError('Your table session ended. Please scan the table QR code again.');
        }
      },
    });
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshLiveState(sessionToken);
      }
    }, 10_000);
    return () => {
      sock.close();
      clearInterval(poll);
    };
  }, [sessionToken, refreshLiveState]);

  useEffect(() => {
    if (!selectedItem && !cartOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (selectedItem) setSelectedItem(null);
        else if (cartOpen && !submittingOrder) setCartOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedItem, cartOpen, submittingOrder]);

  const currency = restaurant?.currency || 'INR';
  const taxRate = Number(restaurant?.taxRatePercent || 0);

  const openItemModal = (item) => {
    setSelectedItem(item);
    setChosenVariantId(item.variants?.[0]?.id || '');
    setChosenModifiers({});
    setItemQty(1);
    setItemNotes('');
    setModalError('');
  };

  const toggleModifierOption = (group, optionId) => {
    setChosenModifiers((prev) => {
      const current = prev[group.id] || [];
      if (group.maxSelections === 1) {
        return { ...prev, [group.id]: current.includes(optionId) ? [] : [optionId] };
      }
      if (current.includes(optionId)) {
        return { ...prev, [group.id]: current.filter((id) => id !== optionId) };
      }
      if (current.length >= group.maxSelections) return prev;
      return { ...prev, [group.id]: [...current, optionId] };
    });
  };

  const handleAddToCart = () => {
    if (!selectedItem) return;
    for (const g of selectedItem.modifierGroups || []) {
      const count = (chosenModifiers[g.id] || []).length;
      if (g.isRequired && count < g.minSelections) {
        setModalError(`Please select at least ${g.minSelections} option(s) for "${g.name}".`);
        return;
      }
    }

    const variant = (selectedItem.variants || []).find((v) => v.id === chosenVariantId) || null;
    const modOptionIds = [];
    const modLabels = [];
    let modExtra = 0;

    for (const g of selectedItem.modifierGroups || []) {
      const picked = chosenModifiers[g.id] || [];
      for (const opt of g.options || []) {
        if (picked.includes(opt.id)) {
          modOptionIds.push(opt.id);
          modLabels.push(opt.name);
          modExtra += Number(opt.additionalPrice || 0);
        }
      }
    }

    const unitBase = variant ? Number(variant.price) : Number(selectedItem.basePrice);
    const unitEstimate = unitBase + modExtra;

    setCart((prev) => [
      ...prev,
      {
        cartKey: makeUuid(),
        menuItemId: selectedItem.id,
        name: selectedItem.name,
        variantId: variant?.id || null,
        variantLabel: variant?.label || null,
        modifierOptionIds: modOptionIds,
        modifierLabels: modLabels,
        quantity: itemQty,
        unitEstimate,
        itemInstructions: itemNotes.trim() || null,
      },
    ]);
    pendingIdemKeyRef.current = null;
    setSelectedItem(null);
  };

  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);
  const cartSubtotal = cart.reduce((s, c) => s + c.unitEstimate * c.quantity, 0);
  const cartTax = cartSubtotal * (taxRate / 100);
  const cartTotal = cartSubtotal + cartTax;

  const handleSubmitOrder = async () => {
    if (!sessionToken || cart.length === 0) return;
    setSubmittingOrder(true);
    setOrderError('');
    setOrderSuccess('');
    try {
      if (!pendingIdemKeyRef.current) {
        pendingIdemKeyRef.current = makeUuid();
      }
      const res = await guestQrService.placeOrder(sessionToken, {
        idempotencyKey: pendingIdemKeyRef.current,
        customerNotes: orderNotes.trim() || null,
        items: cart.map((c) => ({
          menuItemId: c.menuItemId,
          quantity: c.quantity,
          variantId: c.variantId,
          modifierOptionIds: c.modifierOptionIds,
          itemInstructions: c.itemInstructions,
        })),
      });
      pendingIdemKeyRef.current = null;
      setCart([]);
      setOrderNotes('');
      setCartOpen(false);
      setOrderSuccess(`Order ${res.order.orderNumber} sent to the kitchen!`);
      setActiveTab('orders');
      await refreshLiveState(sessionToken);
    } catch (err) {
      setOrderError(
        err?.response?.data?.error?.message || 'Unable to submit your order. Please try again.'
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleSendServiceRequest = async (requestType, customMessage = null) => {
    if (!sessionToken) return;
    setReqBusy(true);
    setReqError('');
    setReqNotice('');
    try {
      await guestQrService.createServiceRequest(sessionToken, { requestType, customMessage });
      setReqNotice('Request sent! A team member will be with you shortly.');
      if (requestType === 'custom') setCustomReqMsg('');
      await refreshLiveState(sessionToken);
    } catch (err) {
      setReqError(err?.response?.data?.error?.message || 'Unable to send service request.');
    } finally {
      setReqBusy(false);
    }
  };

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return categories
      .filter((c) => activeCategoryId === 'all' || c.id === activeCategoryId)
      .map((c) => ({
        ...c,
        items: (c.items || []).filter(
          (i) =>
            !q ||
            i.name.toLowerCase().includes(q) ||
            (i.description || '').toLowerCase().includes(q)
        ),
      }))
      .filter((c) => c.items.length > 0);
  }, [categories, activeCategoryId, searchQuery]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F6F2] p-6">
        <div className="text-center">
          <UtensilsCrossed className="mx-auto h-8 w-8 animate-pulse text-brand" />
          <p className="mt-3 text-sm font-medium text-ink">Loading your table menu…</p>
        </div>
      </div>
    );
  }

  if (fatalError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F6F2] p-6">
        <div className="max-w-sm rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-ink">Table Session Unavailable</h1>
          <p className="mt-2 text-sm text-ink-secondary">{fatalError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8F6F2] pb-24">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-brand">
              Table {table?.tableNumber}
              {table?.displayName ? ` · ${table.displayName}` : ''}
            </p>
            <h1 className="text-lg font-bold text-ink">{restaurant?.name}</h1>
          </div>
          <div className="flex items-center gap-1.5 rounded-xl bg-stone-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setActiveTab('menu')}
              className={`rounded-lg px-2.5 py-1.5 ${
                activeTab === 'menu' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              Menu
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className={`rounded-lg px-2.5 py-1.5 ${
                activeTab === 'orders' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              Orders ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bill')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
                activeTab === 'bill' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              <Receipt className="h-3.5 w-3.5" /> Bill
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('service')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
                activeTab === 'service' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              <BellRing className="h-3.5 w-3.5" /> Service
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-4">
        {orderSuccess && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0" /> {orderSuccess}
          </div>
        )}

        {/* TAB 1: MENU */}
        {activeTab === 'menu' && (
          <div className="space-y-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search dishes…"
                className="w-full rounded-xl border border-stone-200 bg-white py-2.5 pl-9 pr-4 text-sm focus:border-brand focus:outline-none"
              />
            </div>

            <div className="flex gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setActiveCategoryId('all')}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                  activeCategoryId === 'all'
                    ? 'bg-ink text-white'
                    : 'border border-stone-200 bg-white text-ink-secondary'
                }`}
              >
                All
              </button>
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setActiveCategoryId(c.id)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                    activeCategoryId === c.id
                      ? 'bg-ink text-white'
                      : 'border border-stone-200 bg-white text-ink-secondary'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>

            {filteredCategories.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-ink-muted">
                No dishes match your filter.
              </div>
            ) : (
              filteredCategories.map((cat) => (
                <section key={cat.id} className="space-y-2.5">
                  <h2 className="text-base font-bold text-ink">{cat.name}</h2>
                  {cat.items.map((item) => {
                    const unavailable = item.availabilityStatus !== 'available';
                    return (
                      <article
                        key={item.id}
                        className={`flex gap-3 rounded-2xl border border-stone-200 bg-white p-3.5 ${
                          unavailable ? 'opacity-65' : ''
                        }`}
                      >
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            loading="lazy"
                            className="h-20 w-24 shrink-0 rounded-xl object-cover"
                          />
                        ) : (
                          <div className="flex h-20 w-24 shrink-0 items-center justify-center rounded-xl bg-stone-100 text-ink-muted">
                            <ImageIcon className="h-5 w-5" />
                          </div>
                        )}
                        <div className="flex min-w-0 flex-1 flex-col justify-between">
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <h3 className="text-sm font-semibold text-ink">{item.name}</h3>
                              <span className="shrink-0 text-sm font-bold text-ink">
                                {formatMenuMoney(item.basePrice, currency)}
                              </span>
                            </div>
                            {item.description && (
                              <p className="mt-0.5 line-clamp-2 text-xs text-ink-secondary">
                                {item.description}
                              </p>
                            )}
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <div className="flex flex-wrap gap-1 text-[10px]">
                              {item.dietaryType !== 'unspecified' && (
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 font-medium text-ink-secondary">
                                  {DIETARY_LABELS[item.dietaryType]}
                                </span>
                              )}
                              {(item.allergens || []).length > 0 && (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-900">
                                  Contains: {item.allergens.join(', ')}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={unavailable}
                              onClick={() => openItemModal(item)}
                              className="shrink-0 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:bg-stone-300"
                            >
                              {unavailable ? 'Sold Out' : 'Add'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </section>
              ))
            )}
          </div>
        )}

        {/* TAB 2: LIVE ORDERS */}
        {activeTab === 'orders' && (
          <div className="space-y-3">
            {orders.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center">
                <ChefHat className="mx-auto h-8 w-8 text-ink-muted" />
                <p className="mt-2 text-sm font-medium text-ink">No orders placed yet</p>
                <p className="mt-1 text-xs text-ink-secondary">
                  Browse the menu and add dishes to place your first order.
                </p>
              </div>
            ) : (
              orders.map((ord) => {
                const meta = ORDER_STATUS_META[ord.status] || ORDER_STATUS_META.placed;
                return (
                  <div key={ord.id} className="rounded-2xl border border-stone-200 bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-ink">{ord.orderNumber}</p>
                        <p className="text-[11px] text-ink-muted">
                          {new Date(ord.placedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${meta.color}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    {ord.rejectionReason && (
                      <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
                        Kitchen note: {ord.rejectionReason}
                      </p>
                    )}
                    <ul className="mt-3 divide-y divide-stone-100 text-xs">
                      {(ord.items || []).map((it) => (
                        <li key={it.id} className="flex justify-between py-1.5">
                          <span>
                            <strong>{it.quantity}×</strong> {it.name}
                            {it.variantLabel ? ` (${it.variantLabel})` : ''}
                          </span>
                          <span className="font-medium">
                            {formatMenuMoney(it.lineTotalAmount, ord.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-2 flex justify-between border-t border-stone-100 pt-2 text-xs font-bold text-ink">
                      <span>Total (incl. tax)</span>
                      <span>{formatMenuMoney(ord.totalAmount, ord.currency)}</span>
                    </div>
                    {ord.status === 'served' && reviewConfig?.reviewsEnabled !== false && (
                      <div className="mt-3 flex items-center justify-between border-t border-stone-100 pt-2.5">
                        {reviewedOrderIds.has(ord.id) ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Feedback submitted — thank you!
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openReviewModal(ord)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" /> Rate Your Experience
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 3: BILL & RECEIPT */}
        {activeTab === 'bill' && (
          <div className="space-y-3">
            {bills.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center">
                <Receipt className="mx-auto h-8 w-8 text-ink-muted" />
                <p className="mt-2 text-sm font-medium text-ink">No invoice issued yet</p>
                <p className="mt-1 text-xs text-ink-secondary">
                  When you are ready to settle, tap “Request Bill” under Service and our staff will issue your table bill here.
                </p>
              </div>
            ) : (
              bills.map((b) => (
                <div key={b.id} className="rounded-2xl border border-stone-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-bold text-brand">{b.billNumber}</p>
                      <p className="text-[11px] text-ink-muted">
                        Issued {b.issuedAt ? new Date(b.issuedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                      </p>
                    </div>
                    <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-semibold capitalize text-ink">
                      {String(b.status || '').replace('_', ' ')}
                    </span>
                  </div>
                  <ul className="mt-3 divide-y divide-stone-100 text-xs">
                    {(b.items || []).map((it) => (
                      <li key={it.id} className="flex justify-between py-1.5">
                        <span>
                          <strong>{it.quantity}×</strong> {it.name || it.itemName}
                          {it.variantLabel ? ` (${it.variantLabel})` : ''}
                        </span>
                        <span className="font-medium">
                          {formatMenuMoney(it.lineTotal, b.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 space-y-1 border-t border-stone-100 pt-2 text-xs">
                    <div className="flex justify-between text-ink-secondary">
                      <span>Subtotal</span>
                      <span>{formatMenuMoney(b.subtotalAmount, b.currency)}</span>
                    </div>
                    {Number(b.discountAmount) > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Discount</span>
                        <span>-{formatMenuMoney(b.discountAmount, b.currency)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-ink-secondary">
                      <span>Tax ({b.taxRatePercent}%)</span>
                      <span>{formatMenuMoney(b.taxAmount, b.currency)}</span>
                    </div>
                    {Number(b.serviceChargeAmount) > 0 && (
                      <div className="flex justify-between text-ink-secondary">
                        <span>Service Charge ({b.serviceChargePercent}%)</span>
                        <span>{formatMenuMoney(b.serviceChargeAmount, b.currency)}</span>
                      </div>
                    )}
                    <div className="flex justify-between pt-1 text-sm font-bold text-ink">
                      <span>Total</span>
                      <span>{formatMenuMoney(b.totalAmount, b.currency)}</span>
                    </div>
                    <div className="flex justify-between text-emerald-700">
                      <span>Verified Paid</span>
                      <span>{formatMenuMoney(b.paidAmount ?? b.amountPaid ?? 0, b.currency)}</span>
                    </div>
                    <div className="flex justify-between font-bold text-amber-800">
                      <span>Balance Due</span>
                      <span>{formatMenuMoney(b.balanceDue, b.currency)}</span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 4: SERVICE REQUESTS */}
        {activeTab === 'service' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <h2 className="text-sm font-bold text-ink">Need something at Table {table?.tableNumber}?</h2>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Tap any request below to alert our floor team instantly.
              </p>
              {reqNotice && (
                <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                  {reqNotice}
                </div>
              )}
              {reqError && (
                <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                  {reqError}
                </div>
              )}
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                {SERVICE_QUICK_ACTIONS.map((a) => (
                  <button
                    key={a.type}
                    type="button"
                    disabled={reqBusy}
                    onClick={() => handleSendServiceRequest(a.type)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-3 text-xs font-semibold text-ink hover:border-brand hover:bg-brand-soft disabled:opacity-50"
                  >
                    {a.type === 'bill' ? <Receipt className="h-4 w-4 text-brand" /> : <BellRing className="h-4 w-4 text-brand" />}
                    {a.label}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!customReqMsg.trim()) return;
                  handleSendServiceRequest('custom', customReqMsg.trim());
                }}
                className="mt-3 flex gap-2"
              >
                <input
                  type="text"
                  maxLength={200}
                  value={customReqMsg}
                  onChange={(e) => setCustomReqMsg(e.target.value)}
                  placeholder="Or type a short request (e.g. extra chairs)…"
                  className="flex-1 rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-brand focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={reqBusy || !customReqMsg.trim()}
                  className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  Send
                </button>
              </form>
            </div>

            {serviceRequests.length > 0 && (
              <div className="rounded-2xl border border-stone-200 bg-white p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Your Table Requests
                </h3>
                <ul className="mt-2 divide-y divide-stone-100">
                  {serviceRequests.map((r) => (
                    <li key={r.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <p className="font-semibold capitalize text-ink">
                          {r.requestType.replace('_', ' ')}
                        </p>
                        {r.customMessage && (
                          <p className="text-ink-secondary">{r.customMessage}</p>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-0.5 font-semibold capitalize text-ink-secondary">
                        <Clock className="h-3 w-3" /> {r.status.replace('_', ' ')}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Floating Cart Bar */}
      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white/95 p-3 shadow-lg backdrop-blur">
          <div className="mx-auto max-w-2xl">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="flex w-full items-center justify-between rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-white hover:bg-brand-hover"
            >
              <span className="inline-flex items-center gap-2">
                <ShoppingBag className="h-4 w-4" /> View Cart ({cartCount} item{cartCount === 1 ? '' : 's'})
              </span>
              <span>{formatMenuMoney(cartTotal, currency)}</span>
            </button>
          </div>
        </div>
      )}

      {/* Dish Customization Modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-item-modal-title"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="guest-item-modal-title" className="text-base font-bold text-ink">{selectedItem.name}</h2>
                {selectedItem.description && (
                  <p className="mt-0.5 text-xs text-ink-secondary">{selectedItem.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="rounded-lg p-1 text-ink-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
                {modalError}
              </div>
            )}

            {(selectedItem.variants || []).length > 0 && (
              <div className="mt-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                  Choose Portion
                </p>
                {selectedItem.variants.map((v) => (
                  <label
                    key={v.id}
                    className="flex items-center justify-between rounded-xl border border-stone-200 px-3 py-2 text-xs"
                  >
                    <span className="inline-flex items-center gap-2 font-medium text-ink">
                      <input
                        type="radio"
                        name="variant"
                        checked={chosenVariantId === v.id}
                        onChange={() => setChosenVariantId(v.id)}
                      />
                      {v.label}
                    </span>
                    <span className="font-semibold text-ink">
                      {formatMenuMoney(v.price, currency)}
                    </span>
                  </label>
                ))}
              </div>
            )}

            {(selectedItem.modifierGroups || []).map((g) => (
              <div key={g.id} className="mt-4 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                    {g.name}
                  </p>
                  <span className="text-[11px] text-ink-muted">
                    {g.isRequired ? `Required (min ${g.minSelections})` : 'Optional'} · Max {g.maxSelections}
                  </span>
                </div>
                {(g.options || []).map((opt) => {
                  const checked = (chosenModifiers[g.id] || []).includes(opt.id);
                  return (
                    <label
                      key={opt.id}
                      className="flex items-center justify-between rounded-xl border border-stone-200 px-3 py-2 text-xs"
                    >
                      <span className="inline-flex items-center gap-2 text-ink">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleModifierOption(g, opt.id)}
                        />
                        {opt.name}
                      </span>
                      {Number(opt.additionalPrice) > 0 && (
                        <span className="text-ink-secondary">
                          +{formatMenuMoney(opt.additionalPrice, currency)}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            ))}

            <div className="mt-4">
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                Special instructions (optional)
              </label>
              <input
                type="text"
                maxLength={250}
                value={itemNotes}
                onChange={(e) => setItemNotes(e.target.value)}
                placeholder="e.g. Less spicy, no onions"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-brand focus:outline-none"
              />
            </div>

            <div className="mt-5 flex items-center justify-between gap-3">
              <div className="inline-flex items-center gap-3 rounded-xl border border-stone-200 px-3 py-1.5">
                <button
                  type="button"
                  onClick={() => setItemQty((q) => Math.max(1, q - 1))}
                  className="text-ink"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="text-sm font-bold text-ink">{itemQty}</span>
                <button
                  type="button"
                  onClick={() => setItemQty((q) => Math.min(50, q + 1))}
                  className="text-ink"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleAddToCart}
                className="flex-1 rounded-xl bg-brand py-2.5 text-sm font-semibold text-white hover:bg-brand-hover"
              >
                Add to Cart
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-cart-modal-title"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h2 id="guest-cart-modal-title" className="text-base font-bold text-ink">Your Order · Table {table?.tableNumber}</h2>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="rounded-lg p-1 text-ink-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {orderError && (
              <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">
                {orderError}
              </div>
            )}

            <ul className="mt-4 divide-y divide-stone-100">
              {cart.map((c) => (
                <li key={c.cartKey} className="flex items-start justify-between gap-3 py-3 text-xs">
                  <div>
                    <p className="font-semibold text-ink">
                      {c.quantity}× {c.name}
                      {c.variantLabel ? ` (${c.variantLabel})` : ''}
                    </p>
                    {c.modifierLabels.length > 0 && (
                      <p className="text-ink-secondary">{c.modifierLabels.join(', ')}</p>
                    )}
                    {c.itemInstructions && (
                      <p className="italic text-ink-muted">“{c.itemInstructions}”</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">
                      {formatMenuMoney(c.unitEstimate * c.quantity, currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setCart((prev) => prev.filter((item) => item.cartKey !== c.cartKey))
                      }
                      aria-label="Remove item"
                      className="rounded p-1 text-ink-muted hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="mt-3">
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                Order notes for kitchen (optional)
              </label>
              <input
                type="text"
                maxLength={300}
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                placeholder="Any allergy alerts or serving preferences"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-brand focus:outline-none"
              />
            </div>

            <div className="mt-4 space-y-1 rounded-xl bg-stone-50 p-3 text-xs">
              <div className="flex justify-between text-ink-secondary">
                <span>Subtotal</span>
                <span>{formatMenuMoney(cartSubtotal, currency)}</span>
              </div>
              {taxRate > 0 && (
                <div className="flex justify-between text-ink-secondary">
                  <span>Estimated Tax ({taxRate}%)</span>
                  <span>{formatMenuMoney(cartTax, currency)}</span>
                </div>
              )}
              <div className="flex justify-between pt-1 text-sm font-bold text-ink">
                <span>Estimated Total</span>
                <span>{formatMenuMoney(cartTotal, currency)}</span>
              </div>
              <p className="pt-1 text-[10px] text-ink-muted">
                Final prices & tax are verified authoritatively by the restaurant upon submission.
              </p>
            </div>

            <button
              type="button"
              disabled={submittingOrder || cart.length === 0}
              onClick={handleSubmitOrder}
              className="mt-4 w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              {submittingOrder ? 'Sending to Kitchen…' : 'Place Order'}
            </button>
          </div>
        </div>
      )}
      {/* CUSTOMER FEEDBACK / REVIEW MODAL */}
      {reviewOrderTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-review-modal-title"
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h2 id="guest-review-modal-title" className="text-base font-bold text-ink">
                Rate Your Order · {reviewOrderTarget.orderNumber}
              </h2>
              <button
                type="button"
                onClick={() => setReviewOrderTarget(null)}
                className="rounded-lg p-1 text-ink-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {revDoneResult ? (
              <div className="mt-4 space-y-4 text-center">
                <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-ink">Thank you for your feedback!</h3>
                  <p className="mt-1 text-xs text-ink-secondary">
                    Your review has been recorded for {restaurant?.name}.
                  </p>
                </div>
                {revDoneResult.googleReviewUrl && (
                  <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5">
                    <p className="text-xs text-ink-secondary">
                      Would you also like to share your experience publicly?
                    </p>
                    <a
                      href={revDoneResult.googleReviewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
                    >
                      Share your experience on Google <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setReviewOrderTarget(null)}
                  className="w-full rounded-xl border border-stone-300 py-2.5 text-xs font-semibold text-ink"
                >
                  Done
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitReview} className="mt-4 space-y-4">
                {revError && (
                  <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{revError}</div>
                )}
                <StarRatingInput
                  label="Overall Experience"
                  value={revOverall}
                  onChange={setRevOverall}
                  required
                />
                {reviewConfig?.dimensionsEnabled?.food !== false && (
                  <StarRatingInput
                    label="Food Quality (optional)"
                    value={revFood}
                    onChange={setRevFood}
                    size="sm"
                  />
                )}
                {reviewConfig?.dimensionsEnabled?.service !== false && (
                  <StarRatingInput
                    label="Service Quality (optional)"
                    value={revService}
                    onChange={setRevService}
                    size="sm"
                  />
                )}
                {reviewConfig?.dimensionsEnabled?.value !== false && (
                  <StarRatingInput
                    label="Value for Money (optional)"
                    value={revValue}
                    onChange={setRevValue}
                    size="sm"
                  />
                )}
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    Title (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={revTitle}
                    onChange={(e) => setRevTitle(e.target.value)}
                    placeholder="Summarize your visit"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    Written Feedback (optional)
                  </label>
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={revText}
                    onChange={(e) => setRevText(e.target.value)}
                    placeholder="Tell us what you enjoyed or what we can improve…"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={revBusy || revOverall < 1}
                  className="w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {revBusy ? 'Submitting Feedback…' : 'Submit Review'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
