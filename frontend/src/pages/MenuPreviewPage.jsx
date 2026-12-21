import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, EyeOff, Image as ImageIcon, Lock, Monitor, Smartphone } from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { createMenuService } from '../services/menuService';
const isCanceledError = (err) =>
  err?.code === 'WORKSPACE_CHANGED' ||
  err?.code === 'ERR_CANCELED' ||
  err?.name === 'CanceledError' ||
  err?.name === 'AbortError' ||
  err?.isCanceled === true;
import { DIETARY_OPTIONS, formatMenuMoney } from '../utils/menuValidation';

const DIETARY_LABELS = Object.fromEntries(DIETARY_OPTIONS.map((d) => [d.value, d.label]));

export function MenuPreviewPage() {
  const { restaurantId: paramRestaurantId } = useParams();
  const { activeRestaurant, activeWorkspace, activeRole, getTenantApiClient } = useAppContext();
  const currentRestaurant = activeRestaurant || activeWorkspace?.restaurant || null;
  const resolvedRole = activeRole || activeWorkspace?.membership?.role || activeWorkspace?.role || null;
  const isAdmin = resolvedRole === 'owner' || resolvedRole === 'manager';
  const restaurantId = paramRestaurantId || currentRestaurant?.id || '';
  const { sessionEpoch } = useAuth();
  const isVerifiedWorkspace = Boolean(
    restaurantId && (!paramRestaurantId || currentRestaurant?.id === paramRestaurantId)
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [previewData, setPreviewData] = useState(null);
  const [viewportMode, setViewportMode] = useState('mobile');

  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurantId}:${sessionEpoch}`;
  const refreshingUrlsRef = useRef(false);

  const service = useMemo(() => {
    if (!isVerifiedWorkspace || !isAdmin) return null;
    const tenantClient =
      typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurantId;
    return createMenuService(tenantClient);
  }, [isVerifiedWorkspace, isAdmin, getTenantApiClient, restaurantId, sessionEpoch]);

  const loadPreview = useCallback(
    async ({ silent = false } = {}) => {
      if (!service) {
        setPreviewData(null);
        setLoading(false);
        return;
      }
      const controller = new AbortController();
      const gen = ++loadGenRef.current;
      const expectedContext = `${restaurantId}:${sessionEpoch}`;
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const res = await service.getPreview(controller.signal);
        if (
          controller.signal.aborted ||
          gen !== loadGenRef.current ||
          activeContextKeyRef.current !== expectedContext
        ) {
          return;
        }
        setPreviewData(res.data);
      } catch (err) {
        if (
          isCanceledError(err) ||
          controller.signal.aborted ||
          gen !== loadGenRef.current ||
          activeContextKeyRef.current !== expectedContext
        ) {
          return;
        }
        if (!silent) {
          setError(err?.response?.data?.error?.message || 'Unable to load menu preview.');
        }
      } finally {
        if (!silent && gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
          setLoading(false);
        }
      }
    },
    [service, restaurantId, sessionEpoch]
  );

  useEffect(() => {
    setPreviewData(null);
    setError('');
    loadPreview();
    return () => {
      loadGenRef.current += 1;
    };
  }, [loadPreview]);

  useEffect(() => {
    if (!service) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        loadPreview({ silent: true });
      }
    }, 270000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [service, loadPreview]);

  const handleImageError = () => {
    if (refreshingUrlsRef.current) return;
    refreshingUrlsRef.current = true;
    loadPreview({ silent: true }).finally(() => {
      refreshingUrlsRef.current = false;
    });
  };

  const restaurant = previewData?.restaurant || currentRestaurant;
  const currency = restaurant?.currency || 'INR';
  const categories = previewData?.categories || [];

  if (isVerifiedWorkspace && !isAdmin) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-ink-secondary">
          <Lock className="h-5 w-5" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-ink">Menu Preview Restricted</h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          Digital menu preview is available to restaurant owners and managers.
        </p>
        <div className="mt-5">
          <Link
            to={`/app/${restaurantId}`}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Overview
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
              Authenticated Preview · Not Public Yet
            </span>
          </div>
          <h1 className="mt-1.5 text-xl font-bold text-ink">
            {restaurant?.name || 'Digital Menu Preview'}
          </h1>
          <p className="text-xs text-ink-secondary">
            Inspect how categories, dishes, dietary tags, variants, and add-ons appear to guests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1">
            <button
              type="button"
              onClick={() => setViewportMode('mobile')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
                viewportMode === 'mobile' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" /> Mobile
            </button>
            <button
              type="button"
              onClick={() => setViewportMode('desktop')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
                viewportMode === 'desktop' ? 'bg-white text-ink shadow-sm' : 'text-ink-secondary'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" /> Wide
            </button>
          </div>

          <Link
            to={`/app/${restaurantId}/menu`}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Menu Management
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-ink-muted">
          Loading digital menu preview…
        </div>
      ) : (
        <div
          className={`mx-auto rounded-3xl border border-stone-300 bg-[#F8F6F2] p-5 shadow-sm transition-all ${
            viewportMode === 'mobile' ? 'max-w-md' : 'max-w-4xl'
          }`}
        >
          <div className="border-b border-stone-200 pb-4 text-center">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-brand">
              Menu Preview
            </p>
            <h2 className="mt-1 text-xl font-bold text-ink">{restaurant?.name}</h2>
            <p className="text-xs text-ink-muted">Prices in {currency}</p>
          </div>

          <div className="mt-5 space-y-6">
            {categories.length === 0 ? (
              <p className="py-8 text-center text-sm text-ink-muted">
                No active categories or dishes to preview yet.
              </p>
            ) : (
              categories.map((cat) => (
                <section key={cat.id} className="space-y-3">
                  <div className="flex items-center justify-between border-b border-stone-200/80 pb-1.5">
                    <div>
                      <h3 className="text-base font-bold text-ink">{cat.name}</h3>
                      {cat.description && <p className="text-xs text-ink-secondary">{cat.description}</p>}
                    </div>
                    {!cat.isVisible && (
                      <span className="inline-flex items-center gap-1 rounded bg-stone-200 px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                        <EyeOff className="h-3 w-3" /> Hidden category
                      </span>
                    )}
                  </div>

                  {cat.items.length === 0 ? (
                    <p className="text-xs italic text-ink-muted">No active dishes in this category.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {cat.items.map((item) => (
                        <article
                          key={item.id}
                          className={`flex gap-3 rounded-2xl border bg-white p-3.5 ${
                            item.availabilityStatus === 'unavailable' || !item.isVisible
                              ? 'border-stone-200/70 opacity-75'
                              : 'border-stone-200'
                          }`}
                        >
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              loading="lazy"
                              onError={handleImageError}
                              width={80}
                              height={64}
                              className="h-16 w-20 shrink-0 rounded-xl object-cover"
                            />
                          ) : (
                            <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded-xl bg-stone-100 text-ink-muted">
                              <ImageIcon className="h-5 w-5" />
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <h4 className="text-sm font-semibold text-ink">{item.name}</h4>
                              <span className="shrink-0 text-sm font-bold text-ink">
                                {formatMenuMoney(item.basePrice, currency)}
                              </span>
                            </div>

                            {item.description && (
                              <p className="mt-0.5 text-xs text-ink-secondary">{item.description}</p>
                            )}

                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                              {item.dietaryType !== 'unspecified' && (
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 font-medium text-ink-secondary">
                                  {DIETARY_LABELS[item.dietaryType]}
                                </span>
                              )}
                              {item.availabilityStatus === 'unavailable' && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">
                                  Currently unavailable
                                </span>
                              )}
                              {!item.isVisible && (
                                <span className="rounded bg-stone-200 px-1.5 py-0.5 font-medium text-ink-secondary">
                                  Hidden from guests
                                </span>
                              )}
                            </div>

                            {item.variants?.length > 0 && (
                              <p className="mt-1.5 text-[11px] text-ink-secondary">
                                Sizes:{' '}
                                {item.variants
                                  .map((v) => `${v.label} (${formatMenuMoney(v.price, currency)})`)
                                  .join(' · ')}
                              </p>
                            )}

                            {item.modifierGroups?.length > 0 && (
                              <p className="mt-1 text-[11px] text-ink-muted">
                                Add-ons: {item.modifierGroups.map((g) => g.name).join(', ')}
                              </p>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
