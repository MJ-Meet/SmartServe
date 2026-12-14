import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Info,
  Loader2,
  MapPin,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { AuthAlert } from '../components/auth/AuthAlert';
import { ArchitecturalVisualFrame } from '../components/dashboard/ArchitecturalVisualFrame';
import { ConfirmActionDialog } from '../components/team/ConfirmActionDialog';
import { useAuth } from '../context/AuthContext';
import { useAppContext } from '../context/AppContext';
import { useNavigationBlocker } from '../hooks/useNavigationBlocker';
import { fetchRestaurantDashboard, updateRestaurantSettings } from '../services/dashboardService';
import {
  COUNTRY_SUGGESTIONS,
  CURRENCY_OPTIONS,
  TIMEZONE_OPTIONS,
  areSettingsValuesEqual,
  buildSettingsPatchPayload,
  diffSettingsValues,
  formatRestaurantLocalDate,
  parseStrictSettingsVersion,
  restaurantToSettingsFormValues,
  validateSettingsFormValues,
} from '../utils/settingsValidation';

export function RestaurantSettingsPage({
  fetchDashboardOverride = null,
  updateSettingsOverride = null,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, isAuthenticated, sessionEpoch = 0 } = useAuth();
  const {
    activeRestaurant,
    activeRole,
    getTenantApiClient,
    verifyAndSelectWorkspace,
  } = useAppContext();

  const isOwner = activeRole === 'owner';
  const restaurantId = activeRestaurant?.id || null;
  const activeTab = searchParams.get('section') === 'preferences' ? 'preferences' : 'profile';

  // Separated optimistic-concurrency state:
  // - `draftBaseVersion`: exact verified server version the owner's draft was derived from.
  //   NEVER mutated by background conflict refreshes.
  // - `conflictState`: unresolved conflict metadata (`latestRestaurant`, `latestVersion`,
  //   `refreshFailed`, `refreshError`). Blocks normal Save & Enter-key submit until resolved.
  // - `recordOutdated`: true if a conflicted draft was discarded without a verified server reload.
  const [serverRestaurant, setServerRestaurant] = useState(null);
  const [draftBaseVersion, setDraftBaseVersion] = useState(null);
  const [initialValues, setInitialValues] = useState(null);
  const [formValues, setFormValues] = useState(() =>
    restaurantToSettingsFormValues(activeRestaurant)
  );
  const [fieldErrors, setFieldErrors] = useState({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [conflictState, setConflictState] = useState(null);
  const [retryingConflictRefresh, setRetryingConflictRefresh] = useState(false);
  const [recordOutdated, setRecordOutdated] = useState(false);
  const [pendingLeaveTarget, setPendingLeaveTarget] = useState(null);

  const fetchFnRef = useRef(fetchDashboardOverride || fetchRestaurantDashboard);
  fetchFnRef.current = fetchDashboardOverride || fetchRestaurantDashboard;
  const updateFnRef = useRef(updateSettingsOverride || updateRestaurantSettings);
  updateFnRef.current = updateSettingsOverride || updateRestaurantSettings;

  const loadAbortRef = useRef(null);
  const saveAbortRef = useRef(null);
  const loadSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const activeContextKeyRef = useRef(`${restaurantId || ''}:${sessionEpoch}`);
  activeContextKeyRef.current = `${restaurantId || ''}:${sessionEpoch}`;

  const isDirty = useMemo(() => {
    if (!initialValues) return false;
    return !areSettingsValuesEqual(formValues, initialValues);
  }, [formValues, initialValues]);

  const conflictDiffs = useMemo(() => {
    if (!conflictState?.latestRestaurant) return [];
    return diffSettingsValues(
      formValues,
      restaurantToSettingsFormValues(conflictState.latestRestaurant)
    );
  }, [conflictState, formValues]);

  // App-wide navigation guard (Sidebar, Breadcrumb, WorkspaceSwitcher, Browser Back/Forward)
  // Automatically bypassed when logged out, role downgraded, workspace cleared, or navigating to auth paths.
  const shouldBlockNavigation = Boolean(
    isDirty && isOwner && restaurantId && isAuthenticated !== false
  );
  const navBlocker = useNavigationBlocker(shouldBlockNavigation);

  const loadVerifiedSettings = useCallback(
    async ({ preserveDraftOnConflict = false } = {}) => {
      if (!restaurantId || !isOwner) return { ok: false, canceled: true };

      if (loadAbortRef.current) loadAbortRef.current.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const seq = ++loadSeqRef.current;
      const expectedContext = `${restaurantId}:${sessionEpoch}`;

      if (!preserveDraftOnConflict) {
        setLoading(true);
        setLoadError('');
      }

      try {
        const tenantClient = getTenantApiClient();
        const data = await fetchFnRef.current(tenantClient, { signal: controller.signal });
        if (
          controller.signal.aborted ||
          seq !== loadSeqRef.current ||
          activeContextKeyRef.current !== expectedContext
        ) {
          return { ok: false, canceled: true };
        }
        const rest = data?.restaurant || null;
        if (!rest || rest.id !== restaurantId) {
          throw new Error('Verified restaurant settings payload did not match the active workspace.');
        }
        const parsedVersion = parseStrictSettingsVersion(rest.settingsVersion);
        if (parsedVersion === null) {
          throw new Error('Verified restaurant settings version is missing or malformed.');
        }

        if (!preserveDraftOnConflict) {
          const hydrated = restaurantToSettingsFormValues(rest);
          setServerRestaurant(rest);
          setDraftBaseVersion(parsedVersion);
          setInitialValues(hydrated);
          setFormValues(hydrated);
          setFieldErrors({});
          setConflictState(null);
          setRecordOutdated(false);
        }
        return { ok: true, restaurant: rest, version: parsedVersion };
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== loadSeqRef.current ||
          activeContextKeyRef.current !== expectedContext ||
          err?.isCanceled ||
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'WORKSPACE_CHANGED' ||
          err?.code === 'AUTH_IDENTITY_CHANGED'
        ) {
          return { ok: false, canceled: true };
        }
        const message = err?.message || 'Unable to load restaurant settings right now.';
        if (!preserveDraftOnConflict) {
          setLoadError(message);
        }
        return { ok: false, canceled: false, error: message };
      } finally {
        if (
          !controller.signal.aborted &&
          seq === loadSeqRef.current &&
          activeContextKeyRef.current === expectedContext &&
          !preserveDraftOnConflict
        ) {
          setLoading(false);
        }
      }
    },
    [restaurantId, isOwner, sessionEpoch, getTenantApiClient]
  );

  // Strict tenant & session isolation:
  // Whenever restaurantId or sessionEpoch changes, cancel in-flight load/save,
  // wipe previous restaurant's in-memory form state, and fetch verified settings.
  // NOTE: Intentionally does NOT depend on `activeRestaurant` object identity so
  // background window-focus revalidations never overwrite an owner's unsaved draft!
  useEffect(() => {
    loadSeqRef.current += 1;
    saveSeqRef.current += 1;
    if (loadAbortRef.current) loadAbortRef.current.abort();
    if (saveAbortRef.current) saveAbortRef.current.abort();

    setServerRestaurant(null);
    setDraftBaseVersion(null);
    setInitialValues(null);
    setFieldErrors({});
    setSaveError('');
    setSaveSuccess('');
    setConflictState(null);
    setRetryingConflictRefresh(false);
    setRecordOutdated(false);
    setSaving(false);
    setPendingLeaveTarget(null);

    if (restaurantId && isOwner) {
      loadVerifiedSettings();
    }

    return () => {
      loadSeqRef.current += 1;
      saveSeqRef.current += 1;
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
        loadAbortRef.current = null;
      }
      if (saveAbortRef.current) {
        saveAbortRef.current.abort();
        saveAbortRef.current = null;
      }
    };
  }, [restaurantId, isOwner, sessionEpoch, loadVerifiedSettings]);

  // Warn browser tab reload/close when unsaved changes exist
  useEffect(() => {
    if (!shouldBlockNavigation || typeof window === 'undefined') return undefined;
    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [shouldBlockNavigation]);

  if (!activeRestaurant) {
    return null;
  }

  // Owner-only role gate (enforced on backend & PostgreSQL RPC as well)
  if (!isOwner) {
    return (
      <section className="surface-card space-y-5 p-6 sm:p-8">
        <div className="flex items-start gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-ink">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="font-mono text-xs uppercase tracking-[0.12em] text-ink-muted">
              Owner Administration Required
            </p>
            <h1 className="mt-1 text-xl font-bold text-ink">Restaurant settings restricted</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
              Business profile details, currency, timezone, and tax rate settings can only be
              modified by a verified restaurant owner.
            </p>
          </div>
        </div>
        <div>
          <Button as={Link} to={`/app/${activeRestaurant.id}/overview`} variant="secondary" size="md">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to overview</span>
          </Button>
        </div>
      </section>
    );
  }

  const updateField = (key, value) => {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setSaveSuccess('');
    setSaveError('');
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleDiscard = () => {
    if (!initialValues) return;
    if (conflictState) {
      if (conflictState.latestRestaurant && conflictState.latestVersion) {
        const latestVals = restaurantToSettingsFormValues(conflictState.latestRestaurant);
        setServerRestaurant(conflictState.latestRestaurant);
        setDraftBaseVersion(conflictState.latestVersion);
        setInitialValues(latestVals);
        setFormValues(latestVals);
        setFieldErrors({});
        setConflictState(null);
        setRecordOutdated(false);
        setSaveError('');
        setSaveSuccess('Discarded conflicted draft and loaded the latest verified server settings.');
        return;
      }
      // Conflict refresh had failed — discarding the draft reverts to the old base,
      // which we KNOW is outdated on the server. Never claim it is synchronized!
      setFormValues(initialValues);
      setFieldErrors({});
      setSaveError('');
      setSaveSuccess('');
      setConflictState(null);
      setRecordOutdated(true);
      return;
    }

    setFormValues(initialValues);
    setFieldErrors({});
    setSaveError('');
    setSaveSuccess('');
  };

  const handleGuardedNavigate = (targetPath) => {
    if (navBlocker.isDataRouter) {
      navigate(targetPath);
    } else if (shouldBlockNavigation) {
      setPendingLeaveTarget(targetPath);
    } else {
      navigate(targetPath);
    }
  };

  const submitWithVersion = async (versionToUse, { isExplicitConflictOverwrite = false } = {}) => {
    if (saving || !restaurantId) return;
    const validVersion = parseStrictSettingsVersion(versionToUse);
    if (validVersion === null) {
      setSaveError('Verified settings version is missing. Reload the latest settings before saving.');
      return;
    }
    if (conflictState && !isExplicitConflictOverwrite) {
      return;
    }

    const validationErrors = validateSettingsFormValues(formValues);
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors);
      setSaveError('Please correct the highlighted fields before saving.');
      return;
    }

    if (saveAbortRef.current) saveAbortRef.current.abort();
    const controller = new AbortController();
    saveAbortRef.current = controller;
    const seq = ++saveSeqRef.current;
    const expectedContext = `${restaurantId}:${sessionEpoch}`;

    setSaving(true);
    setSaveError('');
    setSaveSuccess('');

    try {
      const tenantClient = getTenantApiClient();
      const payload = buildSettingsPatchPayload(formValues, validVersion);
      const result = await updateFnRef.current(tenantClient, payload, {
        signal: controller.signal,
      });

      if (
        controller.signal.aborted ||
        seq !== saveSeqRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }

      const savedRestaurant = result?.restaurant;
      if (!savedRestaurant || savedRestaurant.id !== restaurantId) {
        throw new Error('Saved restaurant settings response did not match the active workspace.');
      }
      const nextVersion = parseStrictSettingsVersion(savedRestaurant.settingsVersion);
      if (nextVersion === null) {
        throw new Error('Saved restaurant settings response returned a missing or invalid version.');
      }

      const syncedValues = restaurantToSettingsFormValues(savedRestaurant);
      setServerRestaurant(savedRestaurant);
      setDraftBaseVersion(nextVersion);
      setInitialValues(syncedValues);
      setFormValues(syncedValues);
      setFieldErrors({});
      setConflictState(null);
      setRecordOutdated(false);
      setSaveSuccess('Restaurant settings saved and verified.');

      // Silently sync AppContext header/sidebar name without interrupting the form
      if (user?.id) {
        verifyAndSelectWorkspace(restaurantId, {
          userId: user.id,
          silentRevalidate: true,
        }).catch(() => {});
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== saveSeqRef.current ||
        activeContextKeyRef.current !== expectedContext ||
        err?.isCanceled ||
        err?.name === 'AbortError' ||
        err?.name === 'CanceledError' ||
        err?.code === 'WORKSPACE_CHANGED' ||
        err?.code === 'AUTH_IDENTITY_CHANGED'
      ) {
        return;
      }

      if (err?.code === 'SETTINGS_VERSION_CONFLICT') {
        const conflictMsg =
          err?.message ||
          'Another session updated these settings while you were editing. Review the latest server values before saving.';
        const refreshRes = await loadVerifiedSettings({ preserveDraftOnConflict: true });
        if (
          controller.signal.aborted ||
          seq !== saveSeqRef.current ||
          activeContextKeyRef.current !== expectedContext ||
          refreshRes?.canceled
        ) {
          return;
        }
        setConflictState({
          message: conflictMsg,
          latestRestaurant: refreshRes.ok ? refreshRes.restaurant : null,
          latestVersion: refreshRes.ok ? refreshRes.version : null,
          refreshFailed: !refreshRes.ok,
          refreshError: refreshRes.ok ? '' : refreshRes.error || 'Could not load the latest server values.',
        });
        return;
      }

      if (err?.details?.fields) {
        setFieldErrors(err.details.fields);
      }
      setSaveError(err?.message || 'Unable to save restaurant settings right now. Your draft is preserved.');
    } finally {
      if (
        !controller.signal.aborted &&
        seq === saveSeqRef.current &&
        activeContextKeyRef.current === expectedContext
      ) {
        setSaving(false);
      }
    }
  };

  const handleFormSubmit = (event) => {
    event.preventDefault();
    // Never allow ordinary Save or Enter-key submission to bypass unresolved conflict reconciliation
    if (conflictState) {
      return;
    }
    submitWithVersion(draftBaseVersion, { isExplicitConflictOverwrite: false });
  };

  const handleRetryConflictRefresh = async () => {
    if (retryingConflictRefresh || !conflictState) return;
    const expectedContext = `${restaurantId}:${sessionEpoch}`;
    const expectedSaveSeq = saveSeqRef.current;
    setRetryingConflictRefresh(true);
    try {
      const refreshRes = await loadVerifiedSettings({ preserveDraftOnConflict: true });
      if (
        activeContextKeyRef.current !== expectedContext ||
        saveSeqRef.current !== expectedSaveSeq ||
        refreshRes?.canceled
      ) {
        return;
      }
      setConflictState((prev) =>
        prev
          ? {
              ...prev,
              latestRestaurant: refreshRes.ok ? refreshRes.restaurant : null,
              latestVersion: refreshRes.ok ? refreshRes.version : null,
              refreshFailed: !refreshRes.ok,
              refreshError: refreshRes.ok
                ? ''
                : refreshRes.error || 'Could not load the latest server values.',
            }
          : prev
      );
    } finally {
      if (activeContextKeyRef.current === expectedContext) {
        setRetryingConflictRefresh(false);
      }
    }
  };

  const handleLoadLatestFromConflict = () => {
    if (!conflictState?.latestRestaurant || !conflictState?.latestVersion) {
      loadVerifiedSettings();
      return;
    }
    const latestVals = restaurantToSettingsFormValues(conflictState.latestRestaurant);
    setServerRestaurant(conflictState.latestRestaurant);
    setInitialValues(latestVals);
    setFormValues(latestVals);
    setDraftBaseVersion(conflictState.latestVersion);
    setFieldErrors({});
    setConflictState(null);
    setRecordOutdated(false);
    setSaveError('');
    setSaveSuccess('Loaded the latest verified restaurant settings.');
  };

  const handleOverwriteWithLatestVersion = () => {
    if (!conflictState?.latestVersion) return;
    submitWithVersion(conflictState.latestVersion, { isExplicitConflictOverwrite: true });
  };

  const hasCustomTimezone =
    formValues.timezone && !TIMEZONE_OPTIONS.some((tz) => tz.value === formValues.timezone);
  const timezonePreviewDate = formatRestaurantLocalDate(formValues.timezone);

  return (
    <div className="space-y-6">
      {/* Header & Administration Intro */}
      <section className="surface-card overflow-hidden p-6 sm:p-8">
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-8">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="brand">Owner Administration</Badge>
              {draftBaseVersion !== null && (
                <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 font-mono text-[11px] text-ink-secondary">
                  Settings v{draftBaseVersion}
                </span>
              )}
              {conflictState && <Badge tone="warning">Conflict unresolved</Badge>}
              {isDirty && !conflictState && <Badge tone="warning">Unsaved changes</Badge>}
              {recordOutdated && <Badge tone="warning">Outdated record</Badge>}
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                Restaurant Settings
              </h1>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-secondary">
                Configure {serverRestaurant?.name || activeRestaurant.name}&apos;s business profile,
                address, currency, timezone, and default tax preferences. All updates are validated
                and audited at the database boundary.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                variant={activeTab === 'profile' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSearchParams({})}
              >
                <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Business Profile &amp; Address</span>
              </Button>
              <Button
                type="button"
                variant={activeTab === 'preferences' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSearchParams({ section: 'preferences' })}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Operational Preferences</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleGuardedNavigate(`/app/${activeRestaurant.id}/overview`)}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Overview</span>
              </Button>
            </div>
          </div>

          <div className="hidden lg:col-span-4 lg:block">
            <ArchitecturalVisualFrame
              variant="administration"
              priority
              className="aspect-[4/3] w-full"
            />
          </div>
        </div>
      </section>

      {loading && !initialValues ? (
        <div
          className="surface-card flex items-center justify-center gap-3 p-12 text-sm text-ink-secondary"
          role="status"
        >
          <Loader2 className="h-5 w-5 animate-spin text-brand" aria-hidden="true" />
          <span>Loading verified restaurant settings...</span>
        </div>
      ) : loadError && !initialValues ? (
        <AuthAlert tone="error" title="Unable to load restaurant settings">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{loadError}</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => loadVerifiedSettings()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </Button>
          </div>
        </AuthAlert>
      ) : (
        <form onSubmit={handleFormSubmit} noValidate className="space-y-6">
          {/* Conflict Reconciliation Banner */}
          {conflictState && (
            <AuthAlert tone="warning" title="Concurrent settings update detected">
              <div className="space-y-3">
                <p>{conflictState.message}</p>
                {conflictState.latestRestaurant && conflictState.latestVersion ? (
                  <div className="space-y-2">
                    <p className="font-mono text-xs text-ink">
                      Your draft is based on v{draftBaseVersion}. Latest verified server record is v
                      {conflictState.latestVersion}: &ldquo;{conflictState.latestRestaurant.name}&rdquo; ·{' '}
                      {conflictState.latestRestaurant.currency} ·{' '}
                      {conflictState.latestRestaurant.timezone} ·{' '}
                      {conflictState.latestRestaurant.taxRatePercent}%
                    </p>
                    {conflictDiffs.length > 0 && (
                      <div className="overflow-x-auto rounded-xl border border-line bg-canvas-surface">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-line bg-canvas text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                              <th className="px-3 py-2">Field</th>
                              <th className="px-3 py-2">Your draft</th>
                              <th className="px-3 py-2">Latest server (v{conflictState.latestVersion})</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {conflictDiffs.map((diff) => (
                              <tr key={diff.key}>
                                <td className="px-3 py-2 font-medium text-ink">{diff.label}</td>
                                <td className="px-3 py-2 text-ink-secondary">{diff.draftDisplay}</td>
                                <td className="px-3 py-2 font-medium text-ink">{diff.serverDisplay}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs font-medium text-[#9A2C1B]">
                    {conflictState.refreshError ||
                      'Unable to retrieve the latest server settings for comparison. Your draft is preserved.'}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {conflictState.latestRestaurant && conflictState.latestVersion ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={saving}
                        onClick={handleLoadLatestFromConflict}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Load latest server values</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={saving}
                        onClick={handleOverwriteWithLatestVersion}
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Save my draft over v{conflictState.latestVersion}</span>
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={retryingConflictRefresh || saving}
                      onClick={handleRetryConflictRefresh}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {retryingConflictRefresh
                          ? 'Loading latest server values...'
                          : 'Retry loading latest server values'}
                      </span>
                    </Button>
                  )}
                </div>
              </div>
            </AuthAlert>
          )}

          {recordOutdated && !conflictState && (
            <AuthAlert tone="warning" title="Displayed settings may be outdated">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  Your conflicted draft was discarded, but a newer server version exists. Reload
                  before making further edits.
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => loadVerifiedSettings()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reload latest settings</span>
                </Button>
              </div>
            </AuthAlert>
          )}

          {saveError && (
            <AuthAlert tone="error" title="Could not save settings">
              {saveError}
            </AuthAlert>
          )}

          {saveSuccess && (
            <AuthAlert tone="success" title="Settings saved">
              {saveSuccess}
            </AuthAlert>
          )}

          <fieldset disabled={saving} className="min-w-0 border-0 p-0 m-0">
          {activeTab === 'profile' ? (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Business Profile Section */}
              <section className="surface-card space-y-5 p-6 lg:col-span-7">
                <div className="border-b border-line pb-3.5">
                  <h2 className="text-base font-bold text-ink">Business Profile</h2>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    Core venue identity and customer-facing business contact details.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="settings-name" className="block text-sm font-semibold text-ink">
                      Restaurant name <span className="text-brand">*</span>
                    </label>
                    <input
                      id="settings-name"
                      type="text"
                      value={formValues.name}
                      onChange={(e) => updateField('name', e.target.value)}
                      aria-invalid={Boolean(fieldErrors.name)}
                      aria-describedby={fieldErrors.name ? 'settings-name-error' : undefined}
                      className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                    />
                    {fieldErrors.name && (
                      <p id="settings-name-error" className="mt-1 text-xs font-medium text-[#9A2C1B]">
                        {fieldErrors.name}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="settings-slug-readonly" className="block text-sm font-semibold text-ink">
                      Restaurant URL slug <span className="font-normal text-ink-muted">(immutable)</span>
                    </label>
                    <input
                      id="settings-slug-readonly"
                      type="text"
                      readOnly
                      disabled
                      value={`/r/${serverRestaurant?.slug || activeRestaurant.slug}`}
                      className="mt-1.5 w-full cursor-not-allowed rounded-xl border border-line bg-canvas-subtle px-3.5 py-2.5 font-mono text-xs text-ink-secondary"
                    />
                    <p className="mt-1 text-[11px] text-ink-muted">
                      Slug editing is intentionally locked until customer QR URL redirect management
                      is introduced in a future phase.
                    </p>
                  </div>

                  <div>
                    <label htmlFor="settings-description" className="block text-sm font-semibold text-ink">
                      Description <span className="font-normal text-ink-muted">(optional)</span>
                    </label>
                    <textarea
                      id="settings-description"
                      rows={3}
                      value={formValues.description}
                      onChange={(e) => updateField('description', e.target.value)}
                      placeholder="Describe your cuisine, dining style, or hospitality focus..."
                      aria-invalid={Boolean(fieldErrors.description)}
                      aria-describedby={fieldErrors.description ? 'settings-description-error' : undefined}
                      className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                    />
                    <div className="mt-1 flex items-center justify-between text-[11px] text-ink-muted">
                      <span>{fieldErrors.description ? '' : 'Shown in workspace profile summaries.'}</span>
                      <span>{formValues.description.length}/500</span>
                    </div>
                    {fieldErrors.description && (
                      <p id="settings-description-error" className="mt-0.5 text-xs font-medium text-[#9A2C1B]">
                        {fieldErrors.description}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="settings-email" className="block text-sm font-semibold text-ink">
                        Business email <span className="font-normal text-ink-muted">(optional)</span>
                      </label>
                      <input
                        id="settings-email"
                        type="email"
                        value={formValues.contactEmail}
                        onChange={(e) => updateField('contactEmail', e.target.value)}
                        placeholder="hello@restaurant.com"
                        aria-invalid={Boolean(fieldErrors.contactEmail)}
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                      {fieldErrors.contactEmail && (
                        <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.contactEmail}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="settings-phone" className="block text-sm font-semibold text-ink">
                        Business phone <span className="font-normal text-ink-muted">(optional)</span>
                      </label>
                      <input
                        id="settings-phone"
                        type="tel"
                        value={formValues.contactPhone}
                        onChange={(e) => updateField('contactPhone', e.target.value)}
                        placeholder="+91 98200 12345"
                        aria-invalid={Boolean(fieldErrors.contactPhone)}
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                      {fieldErrors.contactPhone && (
                        <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.contactPhone}</p>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              {/* Restaurant Address Section */}
              <section className="surface-card space-y-5 p-6 lg:col-span-5">
                <div className="flex items-center gap-2 border-b border-line pb-3.5">
                  <MapPin className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                  <div>
                    <h2 className="text-base font-bold text-ink">Restaurant Address</h2>
                    <p className="mt-0.5 text-xs text-ink-secondary">
                      Supports international street, region, and postal formats.
                    </p>
                  </div>
                </div>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="settings-line1" className="block text-sm font-semibold text-ink">
                      Street address
                    </label>
                    <input
                      id="settings-line1"
                      type="text"
                      value={formValues.addressLine1}
                      onChange={(e) => updateField('addressLine1', e.target.value)}
                      placeholder="42 Pali Hill Road, Bandra West"
                      className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                    />
                    {fieldErrors.addressLine1 && (
                      <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.addressLine1}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="settings-city" className="block text-sm font-semibold text-ink">
                        City
                      </label>
                      <input
                        id="settings-city"
                        type="text"
                        value={formValues.addressCity}
                        onChange={(e) => updateField('addressCity', e.target.value)}
                        placeholder="Mumbai"
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-state" className="block text-sm font-semibold text-ink">
                        State / Region
                      </label>
                      <input
                        id="settings-state"
                        type="text"
                        value={formValues.addressState}
                        onChange={(e) => updateField('addressState', e.target.value)}
                        placeholder="Maharashtra"
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="settings-postal" className="block text-sm font-semibold text-ink">
                        Postal code
                      </label>
                      <input
                        id="settings-postal"
                        type="text"
                        value={formValues.addressPostalCode}
                        onChange={(e) => updateField('addressPostalCode', e.target.value)}
                        placeholder="400050"
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-country" className="block text-sm font-semibold text-ink">
                        Country
                      </label>
                      <input
                        id="settings-country"
                        type="text"
                        list="smartserve-country-suggestions"
                        value={formValues.addressCountry}
                        onChange={(e) => updateField('addressCountry', e.target.value)}
                        placeholder="India"
                        className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                      <datalist id="smartserve-country-suggestions">
                        {COUNTRY_SUGGESTIONS.map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : (
            /* Operational Preferences Section */
            <section className="surface-card space-y-6 p-6 sm:p-7">
              <div className="border-b border-line pb-3.5">
                <h2 className="text-base font-bold text-ink">Operational Preferences</h2>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Configure your venue&apos;s currency, local IANA timezone, and default tax percentage.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
                <div>
                  <label htmlFor="settings-currency" className="block text-sm font-semibold text-ink">
                    Currency <span className="text-brand">*</span>
                  </label>
                  <select
                    id="settings-currency"
                    value={formValues.currency}
                    onChange={(e) => updateField('currency', e.target.value)}
                    aria-invalid={Boolean(fieldErrors.currency)}
                    className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                  >
                    {CURRENCY_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.currency && (
                    <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.currency}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="settings-timezone" className="block text-sm font-semibold text-ink">
                    Timezone (IANA) <span className="text-brand">*</span>
                  </label>
                  <select
                    id="settings-timezone"
                    value={formValues.timezone}
                    onChange={(e) => updateField('timezone', e.target.value)}
                    aria-invalid={Boolean(fieldErrors.timezone)}
                    className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                  >
                    {hasCustomTimezone && (
                      <option value={formValues.timezone}>{formValues.timezone} (Current)</option>
                    )}
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-ink-muted">
                    Local date preview: {timezonePreviewDate}
                  </p>
                  {fieldErrors.timezone && (
                    <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.timezone}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="settings-tax" className="block text-sm font-semibold text-ink">
                    Default Tax Rate (%) <span className="text-brand">*</span>
                  </label>
                  <input
                    id="settings-tax"
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={formValues.taxRatePercent}
                    onChange={(e) => updateField('taxRatePercent', e.target.value)}
                    aria-invalid={Boolean(fieldErrors.taxRatePercent)}
                    className="mt-1.5 w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink tabular-nums focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                  />
                  {fieldErrors.taxRatePercent && (
                    <p className="mt-1 text-xs font-medium text-[#9A2C1B]">{fieldErrors.taxRatePercent}</p>
                  )}
                </div>
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas p-4 text-xs leading-relaxed text-ink-secondary">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-hover" aria-hidden="true" />
                <span>
                  Updating currency, timezone, or tax rate applies to future configuration and
                  operational displays. Setting a default tax percentage does not constitute legal
                  or tax compliance advice; future order and billing modules will snapshot currency,
                  item prices, and tax rates per transaction so historical records remain immutable.
                </span>
              </div>
            </section>
          )}
          </fieldset>

          {/* Persistent Save / Discard Action Bar */}
          <div className="surface-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-xs text-ink-secondary">
              {conflictState ? (
                <>
                  <AlertTriangle className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                  <span className="font-medium text-ink">
                    Resolve the settings conflict above before saving.
                  </span>
                </>
              ) : recordOutdated ? (
                <>
                  <AlertTriangle className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                  <span className="font-medium text-ink">
                    Local record may be outdated. Reload latest server settings.
                  </span>
                </>
              ) : isDirty ? (
                <>
                  <AlertTriangle className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                  <span className="font-medium text-ink">You have unsaved changes.</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 text-[#17603A]" aria-hidden="true" />
                  <span>All settings match the latest verified server record.</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                size="md"
                disabled={(!isDirty && !conflictState) || saving}
                onClick={handleDiscard}
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Discard changes</span>
              </Button>
              <Button
                type="submit"
                size="md"
                disabled={!isDirty || saving || Boolean(conflictState)}
              >
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" aria-hidden="true" />
                    <span>Save changes</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </form>
      )}

      <ConfirmActionDialog
        open={Boolean(pendingLeaveTarget) || navBlocker.state === 'blocked'}
        title="Discard unsaved settings?"
        description="You have unsaved changes to your restaurant settings. Leaving this screen will discard your draft."
        confirmLabel="Discard & leave"
        cancelLabel="Stay on settings"
        tone="danger"
        onConfirm={() => {
          if (navBlocker.state === 'blocked') {
            navBlocker.proceed();
            return;
          }
          const dest = pendingLeaveTarget;
          setPendingLeaveTarget(null);
          if (dest) navigate(dest);
        }}
        onCancel={() => {
          if (navBlocker.state === 'blocked') {
            navBlocker.reset();
          }
          setPendingLeaveTarget(null);
        }}
      />
    </div>
  );
}
