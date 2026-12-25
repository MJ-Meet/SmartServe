import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Clock,
  RefreshCw,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { createOrdersService } from '../services/operationsService';
import { createRealtimeSocket } from '../services/socketClient';
import { formatMenuMoney } from '../utils/menuValidation';

const playChime = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Ignore autoplay restriction
  }
};

const formatElapsed = (iso, nowMs) => {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
};

export function KitchenDisplayPage() {
  const {
    activeRestaurant,
    activeWorkspace,
    activeRole,
    getTenantApiClient,
    registerWorkspaceSocketCleanup,
  } = useAppContext();
  const { session, sessionEpoch } = useAuth();
  const restaurant = activeRestaurant || activeWorkspace?.restaurant || null;
  const role = activeRole || activeWorkspace?.membership?.role || activeWorkspace?.role || null;

  const canKitchenAct = role === 'owner' || role === 'manager' || role === 'kitchen';
  const canServeAct = role === 'owner' || role === 'manager' || role === 'waiter';

  const service = useMemo(() => {
    if (!restaurant?.id) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurant.id;
    return createOrdersService(client);
  }, [restaurant?.id, getTenantApiClient, sessionEpoch]);

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyOrderId, setBusyOrderId] = useState(null);
  const [viewMode, setViewMode] = useState('active'); // 'active' | 'history'
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;
  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurant?.id || ''}:${sessionEpoch}`;

  const loadOrders = useCallback(async ({ silent = false } = {}) => {
    if (!service) return;
    const controller = new AbortController();
    const gen = ++loadGenRef.current;
    const expectedContext = `${restaurant?.id || ''}:${sessionEpoch}`;
    if (!silent) setLoading(true);
    try {
      const list = await service.listOrders(null, controller.signal);
      if (
        controller.signal.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setOrders(list);
      setError('');
    } catch (err) {
      if (
        controller.signal.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      if (!silent) {
        setError(err?.response?.data?.error?.message || 'Unable to load kitchen orders.');
      }
    } finally {
      if (!silent && gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
        setLoading(false);
      }
    }
  }, [service, restaurant?.id, sessionEpoch]);

  useEffect(() => {
    setOrders([]);
    setError('');
    loadOrders();
    return () => {
      loadGenRef.current += 1;
    };
  }, [loadOrders]);

  // Live elapsed timer tick
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // Real-time Socket.IO subscription + polling fallback
  useEffect(() => {
    if (!restaurant?.id || !session?.access_token) return undefined;
    const sock = createRealtimeSocket({
      authPayload: { token: session.access_token, restaurantId: restaurant.id },
      onConnect: () => {
        setLiveConnected(true);
        loadOrders({ silent: true });
      },
      onDisconnect: () => setLiveConnected(false),
      onEvent: (eventName) => {
        if (eventName === 'order:created') {
          if (soundRef.current) playChime();
          loadOrders({ silent: true });
        } else if (eventName === 'order:updated') {
          loadOrders({ silent: true });
        }
      },
    });
    const unregisterCleanup =
      typeof registerWorkspaceSocketCleanup === 'function'
        ? registerWorkspaceSocketCleanup(() => sock.close())
        : null;
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadOrders({ silent: true });
      }
    }, 12_000);
    return () => {
      unregisterCleanup?.();
      sock.close();
      clearInterval(poll);
    };
  }, [restaurant?.id, session?.access_token, loadOrders, registerWorkspaceSocketCleanup]);

  const handleTransition = async (order, nextStatus, note = null) => {
    if (!service) return;
    setBusyOrderId(order.id);
    setError('');
    try {
      await service.transitionOrderStatus(order.id, {
        version: order.version,
        status: nextStatus,
        note,
      });
      setRejectingId(null);
      setRejectReason('');
      await loadOrders({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to update order status.');
      await loadOrders({ silent: true });
    } finally {
      setBusyOrderId(null);
    }
  };

  const placedOrders = orders.filter((o) => o.status === 'placed');
  const activeKitchenOrders = orders.filter((o) => o.status === 'accepted' || o.status === 'preparing');
  const readyOrders = orders.filter((o) => o.status === 'ready');
  const closedOrders = orders.filter((o) => ['served', 'rejected', 'cancelled'].includes(o.status));

  const renderTicket = (ord) => {
    const mins = Math.floor((nowMs - new Date(ord.placedAt).getTime()) / 60000);
    const urgencyClass =
      mins >= 20
        ? 'border-red-300 bg-red-50/30'
        : mins >= 10
          ? 'border-amber-300 bg-amber-50/30'
          : 'border-stone-200 bg-white';

    return (
      <article key={ord.id} className={`rounded-2xl border p-4 shadow-sm ${urgencyClass}`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-ink px-2 py-0.5 text-xs font-bold text-white">
                Table {ord.tableNumber}
              </span>
              <span className="text-xs font-bold text-ink">{ord.orderNumber}</span>
            </div>
            {ord.tableDisplayName && (
              <p className="mt-0.5 text-[11px] text-ink-muted">{ord.tableDisplayName}</p>
            )}
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              mins >= 20
                ? 'bg-red-100 text-red-800'
                : mins >= 10
                  ? 'bg-amber-100 text-amber-900'
                  : 'bg-stone-100 text-ink-secondary'
            }`}
          >
            <Clock className="h-3 w-3" /> {formatElapsed(ord.placedAt, nowMs)}
          </span>
        </div>

        <ul className="mt-3 space-y-2 border-t border-stone-100 pt-2.5 text-xs">
          {(ord.items || []).map((it) => (
            <li key={it.id} className="space-y-0.5">
              <div className="font-semibold text-ink">
                <span className="mr-1.5 inline-block rounded bg-brand-soft px-1.5 py-0.5 text-brand-hover">
                  {it.quantity}×
                </span>
                {it.name}
                {it.variantLabel ? ` · ${it.variantLabel}` : ''}
              </div>
              {(it.modifiers || []).length > 0 && (
                <p className="pl-7 text-[11px] text-ink-secondary">
                  + {it.modifiers.map((m) => m.optionName).join(', ')}
                </p>
              )}
              {(it.allergens || []).length > 0 && (
                <p className="pl-7 inline-flex items-center gap-1 text-[11px] font-semibold text-red-700">
                  <AlertTriangle className="h-3 w-3" /> Allergens: {it.allergens.join(', ')}
                </p>
              )}
              {it.itemInstructions && (
                <p className="pl-7 text-[11px] font-medium text-amber-900">
                  Note: “{it.itemInstructions}”
                </p>
              )}
            </li>
          ))}
        </ul>

        {ord.customerNotes && (
          <div className="mt-2.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-950">
            Guest note: {ord.customerNotes}
          </div>
        )}

        {/* Action buttons */}
        <div className="mt-3.5 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
          {ord.status === 'placed' && canKitchenAct && (
            <>
              <button
                type="button"
                disabled={busyOrderId === ord.id}
                onClick={() => handleTransition(ord, 'accepted')}
                className="flex-1 rounded-xl bg-brand py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                Accept Order
              </button>
              <button
                type="button"
                disabled={busyOrderId === ord.id}
                onClick={() => setRejectingId(rejectingId === ord.id ? null : ord.id)}
                className="rounded-xl border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                Reject
              </button>
            </>
          )}
          {ord.status === 'accepted' && canKitchenAct && (
            <button
              type="button"
              disabled={busyOrderId === ord.id}
              onClick={() => handleTransition(ord, 'preparing')}
              className="w-full rounded-xl bg-amber-600 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              Start Preparing
            </button>
          )}
          {ord.status === 'preparing' && canKitchenAct && (
            <button
              type="button"
              disabled={busyOrderId === ord.id}
              onClick={() => handleTransition(ord, 'ready')}
              className="w-full rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              Mark Ready for Pickup
            </button>
          )}
          {ord.status === 'ready' && canServeAct && (
            <button
              type="button"
              disabled={busyOrderId === ord.id}
              onClick={() => handleTransition(ord, 'served')}
              className="w-full rounded-xl bg-ink py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
            >
              Mark Served
            </button>
          )}
        </div>

        {rejectingId === ord.id && (
          <div className="mt-2.5 space-y-2 rounded-xl border border-red-200 bg-red-50/70 p-2.5">
            <input
              type="text"
              maxLength={250}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for declining (e.g. ingredient out of stock)…"
              className="w-full rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectingId(null)}
                className="text-xs text-ink-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rejectReason.trim() || busyOrderId === ord.id}
                onClick={() => handleTransition(ord, 'rejected', rejectReason.trim())}
                className="rounded-lg bg-red-700 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-5 py-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <ChefHat className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink">Kitchen Display System</h1>
            <p className="text-xs text-ink-secondary">
              Real-time ticket queue for {restaurant?.name}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
              liveConnected ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-100 text-stone-600'
            }`}
          >
            {liveConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {liveConnected ? 'Live' : 'Polling'}
          </span>

          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
          >
            {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-brand" /> : <VolumeX className="h-3.5 w-3.5" />}
            {soundEnabled ? 'Chime On' : 'Muted'}
          </button>

          <button
            type="button"
            onClick={() => loadOrders()}
            className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>

          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setViewMode('active')}
              className={`rounded-lg px-3 py-1 ${
                viewMode === 'active' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              Active ({placedOrders.length + activeKitchenOrders.length + readyOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('history')}
              className={`rounded-lg px-3 py-1 ${
                viewMode === 'history' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              Closed ({closedOrders.length})
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-ink-muted">
          Loading kitchen tickets…
        </div>
      ) : viewMode === 'active' ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {/* Column 1: New */}
          <section className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50/70 p-3.5">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-bold text-ink">New Orders</h2>
              <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-900">
                {placedOrders.length}
              </span>
            </div>
            {placedOrders.length === 0 ? (
              <p className="py-8 text-center text-xs text-ink-muted">No new orders waiting.</p>
            ) : (
              placedOrders.map(renderTicket)
            )}
          </section>

          {/* Column 2: Accepted / Preparing */}
          <section className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50/70 p-3.5">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-bold text-ink">In Kitchen</h2>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                {activeKitchenOrders.length}
              </span>
            </div>
            {activeKitchenOrders.length === 0 ? (
              <p className="py-8 text-center text-xs text-ink-muted">No tickets currently cooking.</p>
            ) : (
              activeKitchenOrders.map(renderTicket)
            )}
          </section>

          {/* Column 3: Ready */}
          <section className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50/70 p-3.5">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-bold text-ink">Ready for Pickup</h2>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                {readyOrders.length}
              </span>
            </div>
            {readyOrders.length === 0 ? (
              <p className="py-8 text-center text-xs text-ink-muted">No orders awaiting pickup.</p>
            ) : (
              readyOrders.map(renderTicket)
            )}
          </section>
        </div>
      ) : (
        <div className="space-y-2.5 rounded-2xl border border-stone-200 bg-white p-4">
          {closedOrders.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">No completed or declined orders yet.</p>
          ) : (
            closedOrders.map((ord) => (
              <div
                key={ord.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-100 px-4 py-3 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  {ord.status === 'served' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  ) : (
                    <XCircle className="h-4 w-4 text-red-600" />
                  )}
                  <span className="font-bold text-ink">{ord.orderNumber}</span>
                  <span className="text-ink-secondary">Table {ord.tableNumber}</span>
                  <span className="capitalize text-ink-muted">· {ord.status}</span>
                </div>
                <span className="font-semibold text-ink">
                  {formatMenuMoney(ord.totalAmount, ord.currency)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
