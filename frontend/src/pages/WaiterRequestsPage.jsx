import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BellRing,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  UtensilsCrossed,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import {
  createOrdersService,
  createServiceRequestsService,
} from '../services/operationsService';
import { createRealtimeSocket } from '../services/socketClient';

const REQUEST_LABELS = {
  call_waiter: 'Call Waiter',
  water: 'Request Water',
  cutlery: 'Need Cutlery',
  napkins: 'Need Napkins',
  bill: 'Request Bill',
  assistance: 'Table Assistance',
  custom: 'Custom Request',
};

export function WaiterRequestsPage() {
  const { restaurantId: paramRestaurantId } = useParams();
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
  const restaurantId = paramRestaurantId || restaurant?.id || '';
  const isFloorStaff = role === 'owner' || role === 'manager' || role === 'waiter';

  const services = useMemo(() => {
    if (!restaurant?.id || !isFloorStaff) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurant.id;
    return {
      requests: createServiceRequestsService(client),
      orders: createOrdersService(client),
    };
  }, [restaurant?.id, isFloorStaff, getTenantApiClient, sessionEpoch]);

  const [requests, setRequests] = useState([]);
  const [readyOrders, setReadyOrders] = useState([]);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [liveConnected, setLiveConnected] = useState(false);

  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurant?.id || ''}:${sessionEpoch}`;

  const loadAll = useCallback(async ({ silent = false } = {}) => {
    if (!services) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const gen = ++loadGenRef.current;
    const expectedContext = `${restaurant?.id || ''}:${sessionEpoch}`;
    if (!silent) setLoading(true);
    try {
      const [reqList, ordList] = await Promise.all([
        services.requests.listRequests({ includeClosed }, controller.signal),
        services.orders.listOrders(['ready'], controller.signal),
      ]);
      if (
        controller.signal.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setRequests(reqList);
      setReadyOrders(ordList);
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
        setError(err?.response?.data?.error?.message || 'Unable to load floor service queue.');
      }
    } finally {
      if (!silent && gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
        setLoading(false);
      }
    }
  }, [services, includeClosed, restaurant?.id, sessionEpoch]);

  useEffect(() => {
    setRequests([]);
    setReadyOrders([]);
    setError('');
    loadAll();
    return () => {
      loadGenRef.current += 1;
    };
  }, [loadAll]);

  useEffect(() => {
    if (!restaurant?.id || !isFloorStaff || !session?.access_token) return undefined;
    const sock = createRealtimeSocket({
      authPayload: { token: session.access_token, restaurantId: restaurant.id },
      onConnect: () => {
        setLiveConnected(true);
        loadAll({ silent: true });
      },
      onDisconnect: () => setLiveConnected(false),
      onEvent: (eventName) => {
        if (
          eventName === 'service_request:created' ||
          eventName === 'service_request:updated' ||
          eventName === 'order:updated'
        ) {
          loadAll({ silent: true });
        }
      },
    });
    const unregisterCleanup =
      typeof registerWorkspaceSocketCleanup === 'function'
        ? registerWorkspaceSocketCleanup(() => sock.close())
        : null;
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadAll({ silent: true });
      }
    }, 12_000);
    return () => {
      unregisterCleanup?.();
      sock.close();
      clearInterval(poll);
    };
  }, [restaurant?.id, isFloorStaff, session?.access_token, loadAll, registerWorkspaceSocketCleanup]);

  const handleUpdateRequest = async (reqItem, nextStatus) => {
    if (!services) return;
    setBusyId(reqItem.id);
    setError('');
    try {
      await services.requests.updateRequestStatus(reqItem.id, {
        version: reqItem.version,
        status: nextStatus,
      });
      await loadAll({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to update service request.');
      await loadAll({ silent: true });
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkOrderServed = async (ord) => {
    if (!services) return;
    setBusyId(ord.id);
    setError('');
    try {
      await services.orders.transitionOrderStatus(ord.id, {
        version: ord.version,
        status: 'served',
      });
      await loadAll({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to mark order served.');
      await loadAll({ silent: true });
    } finally {
      setBusyId(null);
    }
  };

  if (restaurant?.id && !isFloorStaff) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-ink-secondary">
          <Lock className="h-5 w-5" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-ink">Waiter Console Restricted</h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          Table service requests are accessible to waiters, managers, and restaurant owners.
        </p>
        <div className="mt-5">
          <Link
            to={`/app/${restaurantId}`}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Overview
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-5 py-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <BellRing className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink">Waiter Operations & Service Requests</h1>
            <p className="text-xs text-ink-secondary">
              Respond to guest table requests and deliver ready orders from the kitchen.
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

          <label className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink">
            <input
              type="checkbox"
              checked={includeClosed}
              onChange={(e) => setIncludeClosed(e.target.checked)}
            />
            Show Completed
          </label>

          <button
            type="button"
            onClick={() => loadAll()}
            className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Ready-to-Serve Orders Strip */}
      {readyOrders.length > 0 && (
        <section className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
            <UtensilsCrossed className="h-4 w-4 text-emerald-700" />
            Ready for Table Pickup ({readyOrders.length})
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {readyOrders.map((ord) => (
              <div
                key={ord.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white p-3.5"
              >
                <div>
                  <p className="text-sm font-bold text-ink">
                    Table {ord.tableNumber} · {ord.orderNumber}
                  </p>
                  <p className="text-xs text-ink-secondary">
                    {(ord.items || []).reduce((s, i) => s + i.quantity, 0)} item(s) ready
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyId === ord.id}
                  onClick={() => handleMarkOrderServed(ord)}
                  className="shrink-0 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  Mark Served
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Service Requests Queue */}
      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-ink-muted">
          Loading service requests…
        </div>
      ) : requests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
          <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-600" />
          <h2 className="mt-2.5 text-base font-semibold text-ink">All Caught Up</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            No open guest service requests right now. New table alerts will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {requests.map((r) => (
            <article
              key={r.id}
              className={`flex flex-col justify-between rounded-2xl border bg-white p-4 shadow-sm ${
                r.status === 'pending'
                  ? 'border-amber-300 ring-1 ring-amber-200/70'
                  : 'border-stone-200'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <span className="rounded-lg bg-ink px-2.5 py-0.5 text-xs font-bold text-white">
                    Table {r.tableNumber}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-ink-secondary">
                    <Clock className="h-3 w-3" /> {r.status.replace('_', ' ')}
                  </span>
                </div>
                <h3 className="mt-2.5 text-base font-bold text-ink">
                  {REQUEST_LABELS[r.requestType] || r.requestType}
                </h3>
                {r.customMessage && (
                  <p className="mt-1 rounded-lg bg-stone-50 px-2.5 py-1.5 text-xs text-ink-secondary">
                    “{r.customMessage}”
                  </p>
                )}
                <p className="mt-2 text-[11px] text-ink-muted">
                  Requested {new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  {r.assignedToName ? ` · Assigned to ${r.assignedToName}` : ''}
                </p>
              </div>

              {['pending', 'acknowledged', 'in_progress'].includes(r.status) && (
                <div className="mt-4 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                  {r.status === 'pending' && (
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => handleUpdateRequest(r, 'acknowledged')}
                      className="flex-1 rounded-xl bg-brand py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                    >
                      Acknowledge
                    </button>
                  )}
                  {r.status === 'acknowledged' && (
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => handleUpdateRequest(r, 'in_progress')}
                      className="flex-1 rounded-xl bg-amber-600 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      On My Way
                    </button>
                  )}
                  {(r.status === 'acknowledged' || r.status === 'in_progress') && (
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => handleUpdateRequest(r, 'completed')}
                      className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Complete
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => handleUpdateRequest(r, 'cancelled')}
                    className="rounded-xl border border-stone-200 px-3 py-2 text-xs font-semibold text-ink-secondary hover:bg-stone-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
