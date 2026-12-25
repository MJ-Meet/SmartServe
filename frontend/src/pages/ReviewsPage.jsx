import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  Flag,
  MessageSquare,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Star,
  X,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import {
  REVIEW_STATUS_META,
  createReviewsService,
  isValidGoogleReviewUrl,
  resolveReviewDatePreset,
} from '../services/reviewsService';
import { createRealtimeSocket } from '../services/socketClient';

const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'last_7_days', label: 'Last 7d' },
  { id: 'last_30_days', label: 'Last 30d' },
  { id: 'this_month', label: 'This Month' },
  { id: 'previous_month', label: 'Prev Month' },
];

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'published', label: 'Published' },
  { id: 'flagged', label: 'Flagged' },
  { id: 'hidden', label: 'Hidden' },
];

export function ReviewsPage() {
  const { activeRestaurant, activeRole, getTenantApiClient } = useAppContext();
  const { session, sessionEpoch = 0 } = useAuth();
  const restaurantId = activeRestaurant?.id || null;

  const canManageReviews = ['owner', 'manager'].includes(activeRole);
  const isOwner = activeRole === 'owner';

  const reviewsService = useMemo(() => {
    if (!restaurantId || !canManageReviews) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurantId;
    return createReviewsService(client);
  }, [restaurantId, canManageReviews, getTenantApiClient, sessionEpoch]);

  const [activeTab, setActiveTab] = useState('reviews'); // 'reviews' | 'settings'
  const [preset, setPreset] = useState('last_30_days');
  const [dateRange, setDateRange] = useState(() => resolveReviewDatePreset('last_30_days'));
  const [statusFilter, setStatusFilter] = useState('all');
  const [ratingFilter, setRatingFilter] = useState('');
  const [search, setSearch] = useState('');

  const [summary, setSummary] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Moderation modal
  const [modTarget, setModTarget] = useState(null);
  const [modStatus, setModStatus] = useState('published');
  const [modReason, setModReason] = useState('');
  const [modBusy, setModBusy] = useState(false);
  const [modError, setModError] = useState('');

  // Response modal
  const [replyTarget, setReplyTarget] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState('');

  // Review & Google URL settings (Owner)
  const [settingsForm, setSettingsForm] = useState({
    reviewsEnabled: true,
    googleReviewUrl: '',
    reviewAutoPublish: false,
    dimensionsEnabled: { food: true, service: true, value: true },
  });
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState('');

  const loadGenRef = useRef(0);
  const abortRef = useRef(null);

  const loadReviewWorkspace = useCallback(async () => {
    if (!reviewsService || !restaurantId || !canManageReviews) return;
    const gen = ++loadGenRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError('');
    try {
      const commonParams = {
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        ...(ratingFilter ? { rating: ratingFilter } : {}),
      };
      const [sumData, revList, settingsData] = await Promise.all([
        reviewsService.getSummary(
          { ...commonParams, status: statusFilter === 'all' ? 'published' : statusFilter },
          controller.signal
        ),
        reviewsService.listReviews(
          { ...commonParams, status: statusFilter, ...(search.trim() ? { search: search.trim() } : {}) },
          controller.signal
        ),
        reviewsService.getSettings(controller.signal),
      ]);
      if (gen !== loadGenRef.current) return;
      setSummary(sumData);
      setReviews(revList);
      if (settingsData) {
        setSettingsForm({
          reviewsEnabled: Boolean(settingsData.reviewsEnabled),
          googleReviewUrl: settingsData.googleReviewUrl || '',
          reviewAutoPublish: Boolean(settingsData.reviewAutoPublish),
          dimensionsEnabled: {
            food: settingsData.dimensionsEnabled?.food !== false,
            service: settingsData.dimensionsEnabled?.service !== false,
            value: settingsData.dimensionsEnabled?.value !== false,
          },
        });
      }
    } catch (err) {
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
      if (gen !== loadGenRef.current) return;
      setError(err?.response?.data?.error?.message || 'Unable to load customer reviews.');
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }, [reviewsService, restaurantId, canManageReviews, dateRange, statusFilter, ratingFilter, search]);

  useEffect(() => {
    setSummary(null);
    setReviews([]);
    setError('');
    setNotice('');
  }, [restaurantId]);

  useEffect(() => {
    loadReviewWorkspace();
    return () => abortRef.current?.abort();
  }, [loadReviewWorkspace]);

  // Real-time Socket.IO subscription for new/updated reviews
  useEffect(() => {
    if (!restaurantId || !session?.access_token || !canManageReviews) return undefined;
    const sock = createRealtimeSocket({
      authPayload: { token: session.access_token, restaurantId },
      onEvent: (eventName) => {
        if (
          eventName === 'review:submitted' ||
          eventName === 'review:published' ||
          eventName === 'review:updated'
        ) {
          loadReviewWorkspace();
        }
      },
    });
    return () => sock.close();
  }, [restaurantId, session?.access_token, canManageReviews, loadReviewWorkspace]);

  const handlePresetClick = (id) => {
    setPreset(id);
    setDateRange(resolveReviewDatePreset(id));
  };

  const openModerateModal = (review, targetStatus) => {
    setModTarget(review);
    setModStatus(targetStatus);
    setModReason('');
    setModError('');
  };

  const handleModerate = async (e) => {
    e.preventDefault();
    if (!reviewsService || !modTarget || modBusy) return;
    setModBusy(true);
    setModError('');
    try {
      await reviewsService.moderateReview(modTarget.id, {
        expectedVersion: modTarget.version,
        newStatus: modStatus,
        reason: modReason.trim(),
      });
      setModTarget(null);
      setNotice(`Review marked as ${modStatus}.`);
      await loadReviewWorkspace();
    } catch (err) {
      setModError(err?.response?.data?.error?.message || 'Unable to moderate review.');
    } finally {
      setModBusy(false);
    }
  };

  const openReplyModal = (review) => {
    setReplyTarget(review);
    setReplyText(review.response?.responseText || '');
    setReplyError('');
  };

  const handleSaveReply = async (e) => {
    e.preventDefault();
    if (!reviewsService || !replyTarget || replyBusy) return;
    setReplyBusy(true);
    setReplyError('');
    try {
      await reviewsService.saveResponse(replyTarget.id, replyText.trim());
      setReplyTarget(null);
      setNotice('Restaurant response saved.');
      await loadReviewWorkspace();
    } catch (err) {
      setReplyError(err?.response?.data?.error?.message || 'Unable to save response.');
    } finally {
      setReplyBusy(false);
    }
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    if (!reviewsService || !isOwner || settingsBusy) return;
    if (!isValidGoogleReviewUrl(settingsForm.googleReviewUrl)) {
      setSettingsError('Google review URL must be a valid https:// link.');
      return;
    }
    setSettingsBusy(true);
    setSettingsError('');
    try {
      await reviewsService.updateSettings({
        reviewsEnabled: settingsForm.reviewsEnabled,
        googleReviewUrl: settingsForm.googleReviewUrl.trim() || null,
        reviewAutoPublish: settingsForm.reviewAutoPublish,
        dimensionsEnabled: settingsForm.dimensionsEnabled,
      });
      setNotice('Customer feedback & Google review settings saved.');
      await loadReviewWorkspace();
    } catch (err) {
      setSettingsError(err?.response?.data?.error?.message || 'Unable to save settings.');
    } finally {
      setSettingsBusy(false);
    }
  };

  if (!canManageReviews) {
    return (
      <div className="mx-auto max-w-xl py-12">
        <div className="surface-card space-y-4 p-6 text-center">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
          <h1 className="text-lg font-bold text-ink">Customer Reviews Access Restricted</h1>
          <p className="text-sm text-ink-secondary">
            Customer reviews, moderation, and Google review settings are available to Owners and Managers.
          </p>
        </div>
      </div>
    );
  }

  const metrics = summary?.metrics || {};
  const distribution = summary?.distribution || [];
  const maxDistCount = Math.max(1, ...distribution.map((d) => Number(d.count || 0)));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
            <MessageSquare className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-ink">Customer Reviews & Feedback</h1>
            <p className="text-xs text-ink-secondary">
              Verified dine-in order ratings, moderation history, restaurant responses, and Google Review link
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadReviewWorkspace}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas-surface px-3 py-2 text-xs font-semibold text-ink hover:bg-canvas-subtle"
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

      {/* Tabs */}
      <div className="flex gap-2 border-b border-line pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('reviews')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
            activeTab === 'reviews'
              ? 'bg-ink text-canvas-surface'
              : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
          }`}
        >
          <Star className="h-3.5 w-3.5" /> Reviews & Analytics
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
            activeTab === 'settings'
              ? 'bg-ink text-canvas-surface'
              : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
          }`}
        >
          <Settings className="h-3.5 w-3.5" /> Google Review & Settings
        </button>
      </div>

      {activeTab === 'reviews' && (
        <>
          {/* Date & Filter Bar */}
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap gap-1.5">
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handlePresetClick(p.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    preset === p.id
                      ? 'bg-ink text-canvas-surface'
                      : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <input
                type="date"
                value={dateRange.startDate}
                onChange={(e) => {
                  setPreset('custom');
                  setDateRange((r) => ({ ...r, startDate: e.target.value }));
                }}
                className="rounded-lg border border-line bg-canvas px-2 py-1"
              />
              <span className="text-ink-muted">to</span>
              <input
                type="date"
                value={dateRange.endDate}
                onChange={(e) => {
                  setPreset('custom');
                  setDateRange((r) => ({ ...r, endDate: e.target.value }));
                }}
                className="rounded-lg border border-line bg-canvas px-2 py-1"
              />
            </div>
          </div>

          {/* Analytics Summary Cards */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <div className="surface-card p-4">
              <p className="text-xs font-medium text-ink-muted">Avg Overall</p>
              <p className="mt-1 flex items-center gap-1.5 text-2xl font-bold text-ink">
                {Number(metrics.averageOverallRating || 0).toFixed(2)}
                <Star className="h-5 w-5 fill-amber-400 text-amber-500" />
              </p>
            </div>
            <div className="surface-card p-4">
              <p className="text-xs font-medium text-ink-muted">Reviews (Filtered)</p>
              <p className="mt-1 text-2xl font-bold text-ink">{metrics.totalReviews || 0}</p>
            </div>
            <div className="surface-card p-4">
              <p className="text-xs font-medium text-ink-muted">Pending Moderation</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">
                {metrics.pendingModerationCount || 0}
              </p>
            </div>
            <div className="surface-card p-4">
              <p className="text-xs font-medium text-ink-muted">Avg Food</p>
              <p className="mt-1 text-2xl font-bold text-ink">
                {Number(metrics.averageFoodRating || 0).toFixed(2)}
              </p>
            </div>
            <div className="surface-card p-4">
              <p className="text-xs font-medium text-ink-muted">Avg Service / Value</p>
              <p className="mt-1 text-lg font-bold text-ink">
                {Number(metrics.averageServiceRating || 0).toFixed(1)} /{' '}
                {Number(metrics.averageValueRating || 0).toFixed(1)}
              </p>
            </div>
          </div>

          {/* Star Distribution */}
          <div className="surface-card p-5">
            <h2 className="mb-3 text-sm font-bold text-ink">Rating Distribution</h2>
            <div className="space-y-2">
              {distribution.map((row) => (
                <div key={row.stars} className="flex items-center gap-3 text-xs">
                  <span className="w-12 font-semibold text-ink">{row.stars} ★</span>
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-canvas-subtle">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-all"
                      style={{ width: `${Math.round((Number(row.count || 0) / maxDistCount) * 100)}%` }}
                    />
                  </div>
                  <span className="w-8 text-right font-mono text-ink-secondary">{row.count}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Moderation Queue */}
          <section className="surface-card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {STATUS_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      statusFilter === f.id
                        ? 'bg-ink text-canvas-surface'
                        : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={ratingFilter}
                  onChange={(e) => setRatingFilter(e.target.value)}
                  className="rounded-xl border border-line bg-canvas px-2.5 py-1.5 text-xs"
                >
                  <option value="">All ratings</option>
                  {[5, 4, 3, 2, 1].map((s) => (
                    <option key={s} value={String(s)}>
                      {s} Stars
                    </option>
                  ))}
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-muted" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search feedback or order #…"
                    className="rounded-xl border border-line bg-canvas py-1.5 pl-8 pr-3 text-xs"
                  />
                </div>
              </div>
            </div>

            {loading ? (
              <p className="py-8 text-center text-xs text-ink-muted">Loading reviews…</p>
            ) : reviews.length === 0 ? (
              <p className="rounded-xl border border-dashed border-line py-10 text-center text-xs text-ink-muted">
                No customer reviews match the current filters.
              </p>
            ) : (
              <div className="space-y-3">
                {reviews.map((rev) => {
                  const meta = REVIEW_STATUS_META[rev.reviewStatus] || REVIEW_STATUS_META.pending;
                  return (
                    <article key={rev.id} className="rounded-xl border border-line bg-canvas p-4 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-brand">
                              {rev.orderNumber}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-900">
                              {rev.overallRating} ★
                            </span>
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.tone}`}>
                              {meta.label}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-ink-muted">
                            Submitted {new Date(rev.submittedAt).toLocaleString()}
                            {rev.foodRating ? ` · Food ${rev.foodRating}/5` : ''}
                            {rev.serviceRating ? ` · Service ${rev.serviceRating}/5` : ''}
                            {rev.valueRating ? ` · Value ${rev.valueRating}/5` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {rev.reviewStatus !== 'published' && (
                            <button
                              type="button"
                              onClick={() => openModerateModal(rev, 'published')}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" /> Publish
                            </button>
                          )}
                          {rev.reviewStatus !== 'hidden' && (
                            <button
                              type="button"
                              onClick={() => openModerateModal(rev, 'hidden')}
                              className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink"
                            >
                              <EyeOff className="h-3.5 w-3.5" /> Hide
                            </button>
                          )}
                          {rev.reviewStatus !== 'flagged' && (
                            <button
                              type="button"
                              onClick={() => openModerateModal(rev, 'flagged')}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100"
                            >
                              <Flag className="h-3.5 w-3.5" /> Flag
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openReplyModal(rev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-canvas-subtle"
                          >
                            {rev.response ? 'Edit Reply' : 'Reply'}
                          </button>
                        </div>
                      </div>

                      {rev.reviewTitle && (
                        <h3 className="text-sm font-bold text-ink">{rev.reviewTitle}</h3>
                      )}
                      {rev.reviewText && (
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink-secondary">
                          {rev.reviewText}
                        </p>
                      )}

                      {rev.response && (
                        <div className="rounded-lg border border-brand/20 bg-brand/5 p-3 text-xs">
                          <p className="font-semibold text-brand">Restaurant Response</p>
                          <p className="mt-1 whitespace-pre-wrap text-ink">{rev.response.responseText}</p>
                        </div>
                      )}

                      {(rev.moderationHistory || []).length > 0 && (
                        <div className="border-t border-line pt-2 text-[11px] text-ink-muted">
                          Latest moderation: {rev.moderationHistory[0].previousStatus} →{' '}
                          <strong>{rev.moderationHistory[0].newStatus}</strong> — “
                          {rev.moderationHistory[0].reason}”
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* SETTINGS TAB */}
      {activeTab === 'settings' && (
        <form onSubmit={handleSaveSettings} className="surface-card max-w-2xl space-y-5 p-6">
          <div>
            <h2 className="text-base font-bold text-ink">Feedback & Google Review Settings</h2>
            <p className="mt-1 text-xs text-ink-secondary">
              Configure your restaurant’s optional Google review link and feedback experience. The Google review link is shown equally to all guests after submitting internal feedback.
            </p>
          </div>
          {!isOwner && (
            <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Only restaurant Owners can update feedback and Google review settings.
            </div>
          )}
          {settingsError && (
            <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{settingsError}</div>
          )}

          <label className="flex items-center gap-2.5 text-sm font-medium text-ink">
            <input
              type="checkbox"
              disabled={!isOwner}
              checked={settingsForm.reviewsEnabled}
              onChange={(e) => setSettingsForm((s) => ({ ...s, reviewsEnabled: e.target.checked }))}
            />
            Enable customer reviews after served orders
          </label>

          <label className="flex items-center gap-2.5 text-sm font-medium text-ink">
            <input
              type="checkbox"
              disabled={!isOwner}
              checked={settingsForm.reviewAutoPublish}
              onChange={(e) =>
                setSettingsForm((s) => ({ ...s, reviewAutoPublish: e.target.checked }))
              }
            />
            Auto-publish verified reviews immediately (otherwise require manual moderation)
          </label>

          <div>
            <label className="mb-1 block text-xs font-semibold text-ink">
              Google Review URL (HTTPS, optional)
            </label>
            <input
              type="url"
              disabled={!isOwner}
              maxLength={500}
              value={settingsForm.googleReviewUrl}
              onChange={(e) =>
                setSettingsForm((s) => ({ ...s, googleReviewUrl: e.target.value }))
              }
              placeholder="https://g.page/r/your-restaurant-id/review"
              className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm"
            />
            <p className="mt-1 text-[11px] text-ink-muted">
              Find this in your Google Business Profile under “Ask for reviews”. Must start with https://.
            </p>
            {settingsForm.googleReviewUrl && isValidGoogleReviewUrl(settingsForm.googleReviewUrl) && (
              <a
                href={settingsForm.googleReviewUrl.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
              >
                Preview configured Google Review link <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>

          <fieldset className="space-y-2 rounded-xl border border-line bg-canvas p-4">
            <legend className="px-1 text-xs font-semibold text-ink">Optional Rating Dimensions</legend>
            {['food', 'service', 'value'].map((dim) => (
              <label key={dim} className="flex items-center gap-2 text-xs capitalize text-ink-secondary">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={settingsForm.dimensionsEnabled[dim]}
                  onChange={(e) =>
                    setSettingsForm((s) => ({
                      ...s,
                      dimensionsEnabled: { ...s.dimensionsEnabled, [dim]: e.target.checked },
                    }))
                  }
                />
                {dim} quality rating
              </label>
            ))}
          </fieldset>

          {isOwner && (
            <button
              type="submit"
              disabled={settingsBusy}
              className="rounded-xl bg-brand px-5 py-2.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              {settingsBusy ? 'Saving…' : 'Save Feedback Settings'}
            </button>
          )}
        </form>
      )}

      {/* MODAL: MODERATE REVIEW */}
      {modTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleModerate} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink capitalize">Mark Review as {modStatus}</h2>
              <button type="button" onClick={() => setModTarget(null)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            {modError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{modError}</div>}
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Moderation Reason *</label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={250}
                value={modReason}
                onChange={(e) => setModReason(e.target.value)}
                placeholder="e.g., Approved verified dine-in review"
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModTarget(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modBusy || modReason.trim().length < 2}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {modBusy ? 'Updating…' : 'Confirm'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: RESTAURANT RESPONSE */}
      {replyTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveReply} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Respond to {replyTarget.orderNumber}</h2>
              <button type="button" onClick={() => setReplyTarget(null)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            {replyError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{replyError}</div>}
            <textarea
              rows={4}
              required
              minLength={2}
              maxLength={1000}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="Write a courteous response to your guest…"
              className="w-full rounded-xl border border-line px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={replyBusy || replyText.trim().length < 2}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {replyBusy ? 'Saving…' : 'Save Response'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
