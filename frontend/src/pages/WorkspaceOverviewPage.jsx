import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  Building2,
  Calendar,
  CheckCircle2,
  ChefHat,
  Circle,
  Clock,
  Globe,
  Grid2X2,
  Mail,
  MapPin,
  Percent,
  Phone,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
  Users,
} from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { AuthAlert } from '../components/auth/AuthAlert';
import { ArchitecturalVisualFrame } from '../components/dashboard/ArchitecturalVisualFrame';
import { useAuth } from '../context/AuthContext';
import { useAppContext } from '../context/AppContext';
import { fetchRestaurantDashboard } from '../services/dashboardService';
import {
  formatAuditActivityEntry,
  formatRestaurantLocalDate,
  getRestaurantLocalGreeting,
  parseStrictDashboardMetrics,
} from '../utils/settingsValidation';
import { getRestaurantInitials, getRoleMeta } from '../utils/workspaceUtils';

function MetricCard({ label, value, sublabel, icon: Icon, to = null, loading = false, error = false }) {
  const inner = (
    <div className="surface-card flex h-full flex-col justify-between p-5 transition-colors hover:border-line-strong">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-secondary">{label}</span>
        <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-line bg-canvas text-ink-secondary">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
      </div>
      <div className="mt-3">
        {loading ? (
          <div className="h-7 w-16 rounded-md bg-canvas-subtle" aria-hidden="true" />
        ) : error ? (
          <p className="text-sm font-semibold text-ink-muted">Unavailable</p>
        ) : (
          <p className="text-2xl font-bold tracking-tight text-ink tabular-nums">{value}</p>
        )}
        <p className="mt-1 text-xs text-ink-secondary">{loading ? 'Loading verified count...' : sublabel}</p>
      </div>
    </div>
  );

  if (to) {
    return (
      <Link to={to} className="block h-full focus-visible:rounded-2xl">
        {inner}
      </Link>
    );
  }
  return inner;
}

export function WorkspaceOverviewPage({ fetchDashboardOverride = null }) {
  const { user, profile, sessionEpoch = 0 } = useAuth();
  const { activeRestaurant, activeMembership, activeRole, getTenantApiClient } = useAppContext();

  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const fetchFnRef = useRef(fetchDashboardOverride || fetchRestaurantDashboard);
  fetchFnRef.current = fetchDashboardOverride || fetchRestaurantDashboard;
  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);

  const restaurantId = activeRestaurant?.id || null;
  const isOwner = activeRole === 'owner';
  const isManager = activeRole === 'manager';
  const isManagement = isOwner || isManager;
  const isKitchen = activeRole === 'kitchen';
  const isWaiter = activeRole === 'waiter';

  const loadDashboard = useCallback(async () => {
    if (!restaurantId || !isManagement) return;

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    setLoading(true);
    setLoadError('');

    try {
      const tenantClient = getTenantApiClient();
      const data = await fetchFnRef.current(tenantClient, { signal: controller.signal });
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      if (!data?.restaurant || data.restaurant.id !== restaurantId) {
        throw new Error('Verified dashboard response did not match the active restaurant workspace.');
      }
      setDashboard(data);
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== reqSeqRef.current ||
        err?.isCanceled ||
        err?.name === 'AbortError' ||
        err?.name === 'CanceledError' ||
        err?.code === 'WORKSPACE_CHANGED' ||
        err?.code === 'AUTH_IDENTITY_CHANGED'
      ) {
        return;
      }
      setDashboard(null);
      setLoadError(err?.message || 'Unable to load restaurant dashboard metrics right now.');
    } finally {
      if (!controller.signal.aborted && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [restaurantId, isManagement, getTenantApiClient]);

  useEffect(() => {
    setDashboard(null);
    setLoadError('');
    if (restaurantId && isManagement) {
      loadDashboard();
    }
    return () => {
      reqSeqRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [restaurantId, isManagement, sessionEpoch, loadDashboard]);

  if (!activeRestaurant) {
    return null;
  }

  const verifiedRestaurant = dashboard?.restaurant || activeRestaurant;
  const roleMeta = getRoleMeta(activeRole);
  const initials = getRestaurantInitials(verifiedRestaurant.name);
  const timezone = verifiedRestaurant.timezone || 'Asia/Kolkata';
  const localDateLabel = formatRestaurantLocalDate(timezone);
  const greeting = getRestaurantLocalGreeting(timezone);
  const firstName = (profile?.fullName || '').trim().split(/\s+/)[0] || null;

  const addressObj = verifiedRestaurant.address || {
    line1: null,
    city: verifiedRestaurant.city || null,
    state: verifiedRestaurant.state || null,
    postalCode: null,
    country: verifiedRestaurant.country || null,
  };
  const locationLine = [addressObj.line1, addressObj.city, addressObj.state, addressObj.postalCode, addressObj.country]
    .filter(Boolean)
    .join(', ');

  // ---------------------------------------------------------------------------
  // Kitchen & Waiter Restricted Station Overviews (Zero Admin Data Exposed)
  // ---------------------------------------------------------------------------
  if (isKitchen || isWaiter) {
    const StationIcon = isKitchen ? ChefHat : BellRing;
    return (
      <div className="space-y-6">
        <section className="surface-card p-6 sm:p-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-4 min-w-0">
              <span className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl bg-ink text-base font-bold tracking-wide text-canvas-surface">
                {initials}
              </span>
              <div className="min-w-0">
                <p className="font-mono text-xs uppercase tracking-[0.12em] text-brand-hover">
                  {isKitchen ? 'Kitchen Station' : 'Floor Service Station'}
                </p>
                <h1 className="mt-1 truncate text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                  {verifiedRestaurant.name}
                </h1>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-secondary">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{localDateLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{timezone}</span>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
              <Badge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Active
              </Badge>
            </div>
          </div>

          <div className="mt-6 rounded-2xl border border-line bg-canvas p-5">
            <div className="flex items-start gap-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas-surface text-brand-hover">
                <StationIcon className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="space-y-1.5">
                <h2 className="text-base font-bold text-ink">
                  {isKitchen ? 'Kitchen station ready' : 'Floor service station ready'}
                </h2>
                <p className="text-sm leading-relaxed text-ink-secondary">
                  {isKitchen
                    ? `Your verified Kitchen membership for ${verifiedRestaurant.name} is active under PostgreSQL Row Level Security. Administrative dashboard metrics and restaurant settings remain restricted to owners and managers. Live kitchen ticket queues connect here in upcoming operations phases.`
                    : `Your verified Waiter membership for ${verifiedRestaurant.name} is active under PostgreSQL Row Level Security. Administrative dashboard metrics and restaurant settings remain restricted to owners and managers. Live table assistance and dining session queues connect here in upcoming operations phases.`}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-xs text-ink-secondary">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-brand-hover" aria-hidden="true" />
              Verified operator: <strong className="font-semibold text-ink">{profile?.fullName || user?.email}</strong>
            </span>
            <Button as={Link} to="/workspaces" variant="secondary" size="sm">
              <Grid2X2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>All workspaces</span>
            </Button>
          </div>
        </section>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Owner & Manager Administrative Dashboard
  // ---------------------------------------------------------------------------
  const metrics = parseStrictDashboardMetrics(dashboard?.metrics);
  const readiness = dashboard?.readiness || null;
  const profileCompleteness = dashboard?.profileCompleteness || null;
  const recentActivity = dashboard?.recentActivity || [];
  const hasMetricsError = Boolean(loadError && !dashboard);

  const resolveChecklistHref = (actionType) => {
    if (actionType === 'team') return `/app/${activeRestaurant.id}/team`;
    if (actionType === 'menu') return `/app/${activeRestaurant.id}/menu`;
    if (actionType === 'settings_profile') return isOwner ? `/app/${activeRestaurant.id}/settings` : null;
    if (actionType === 'settings_preferences') {
      return isOwner ? `/app/${activeRestaurant.id}/settings?section=preferences` : null;
    }
    return null;
  };

  return (
    <div className="space-y-6">
      {/* 1. Dashboard Header & Asymmetrical Signature Welcome Section */}
      <section className="surface-card overflow-hidden p-6 sm:p-8">
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
              <Badge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Active Workspace
              </Badge>
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{localDateLabel}</span>
              </span>
            </div>

            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-brand-hover">
                {firstName ? `${greeting}, ${firstName}` : greeting}
              </p>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                {verifiedRestaurant.name}
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-secondary">
                {verifiedRestaurant.description ||
                  (isOwner
                    ? 'Manage your business profile, operational preferences, and restaurant team from one verified multi-tenant workspace.'
                    : 'Coordinate restaurant staff, monitor workspace readiness, and manage floor and kitchen team invitations.')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Button as={Link} to={`/app/${activeRestaurant.id}/menu`} size="md">
                <span>
                  {(dashboard?.metrics?.activeMenuItemsCount ?? 0) > 0
                    ? 'Manage Menu'
                    : 'Create First Menu Item'}
                </span>
              </Button>
              {(dashboard?.metrics?.activeMenuItemsCount ?? 0) > 0 && (
                <Button as={Link} to={`/app/${activeRestaurant.id}/menu/preview`} variant="secondary" size="md">
                  <span>Preview Digital Menu</span>
                </Button>
              )}
              <Button as={Link} to={`/app/${activeRestaurant.id}/team`} variant="secondary" size="md">
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>Manage Team &amp; Invitations</span>
              </Button>
              {isOwner ? (
                <Button
                  as={Link}
                  to={`/app/${activeRestaurant.id}/settings`}
                  variant="secondary"
                  size="md"
                >
                  <Settings className="h-4 w-4" aria-hidden="true" />
                  <span>Restaurant Settings</span>
                </Button>
              ) : (
                <Button as={Link} to="/workspaces" variant="secondary" size="md">
                  <Grid2X2 className="h-4 w-4" aria-hidden="true" />
                  <span>Switch Workspace</span>
                </Button>
              )}
            </div>
          </div>

          <div className="lg:col-span-5">
            <ArchitecturalVisualFrame
              variant="restaurant"
              priority
              className="mx-auto aspect-[4/3] max-h-56 w-full sm:max-h-60 lg:max-h-none"
            />
          </div>
        </div>
      </section>

      {loadError && (
        <AuthAlert tone="error" title="Could not load live dashboard summary">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{loadError}</span>
            <Button type="button" variant="secondary" size="sm" onClick={loadDashboard}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </Button>
          </div>
        </AuthAlert>
      )}

      {/* 2. Genuine Database-Backed Metrics (Zero Fabricated Numbers) */}
      <section aria-label="Verified workspace metrics">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Active Team Members"
            value={metrics && metrics.activeTeamCount !== null ? String(metrics.activeTeamCount) : '—'}
            sublabel={
              metrics && metrics.hasCompleteTeamBreakdown
                ? `${metrics.ownerCount} owner · ${metrics.managerCount} mgr · ${metrics.kitchenCount} kitchen · ${metrics.waiterCount} waiter`
                : 'Verified active memberships'
            }
            icon={Users}
            to={`/app/${activeRestaurant.id}/team`}
            loading={loading}
            error={hasMetricsError || Boolean(dashboard && (!metrics || metrics.activeTeamCount === null))}
          />
          <MetricCard
            label="Pending Invitations"
            value={
              metrics && metrics.pendingInvitationsCount !== null
                ? String(metrics.pendingInvitationsCount)
                : '—'
            }
            sublabel={
              metrics && metrics.pendingInvitationsCount !== null
                ? metrics.pendingInvitationsCount === 0
                  ? 'No open unexpired invitations'
                  : 'Active unexpired staff links'
                : 'Open staff invitation links'
            }
            icon={Mail}
            to={`/app/${activeRestaurant.id}/team`}
            loading={loading}
            error={
              hasMetricsError ||
              Boolean(dashboard && (!metrics || metrics.pendingInvitationsCount === null))
            }
          />
          <MetricCard
            label="Profile Completeness"
            value={profileCompleteness ? `${profileCompleteness.percent}%` : '—'}
            sublabel={
              profileCompleteness
                ? `${profileCompleteness.completedFields} of ${profileCompleteness.totalFields} business fields set`
                : 'Verified restaurant profile fields'
            }
            icon={Building2}
            to={isOwner ? `/app/${activeRestaurant.id}/settings` : null}
            loading={loading}
            error={hasMetricsError}
          />
          <MetricCard
            label="Operational Readiness"
            value={readiness ? `${readiness.percent}%` : '—'}
            sublabel={
              readiness
                ? `${readiness.completedCount} of ${readiness.actionableTotal} active milestones ready`
                : 'Current phase setup checklist'
            }
            icon={CheckCircle2}
            loading={loading}
            error={hasMetricsError}
          />
        </div>
      </section>

      {/* 3. Asymmetrical Operational Body: Readiness Checklist + Verified Venue Profile & Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Operational Readiness Checklist */}
        <section className="surface-card p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div>
              <h2 className="text-base font-bold text-ink">Operational Readiness Checklist</h2>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Calculated from verified configuration only — upcoming phases never penalize your score.
              </p>
            </div>
            {readiness && (
              <Badge tone={readiness.percent === 100 ? 'success' : 'brand'}>
                {readiness.completedCount}/{readiness.actionableTotal} Complete
              </Badge>
            )}
          </div>

          <div className="mt-4">
            <ArchitecturalVisualFrame
              variant="readiness"
              className="aspect-[16/10] max-h-48 w-full sm:max-h-52"
            />
          </div>

          {readiness && (
            <div className="mt-4">
              <div className="h-2 w-full overflow-hidden rounded-full bg-canvas-subtle" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-brand transition-[width] duration-300"
                  style={{ width: `${readiness.percent}%` }}
                />
              </div>
            </div>
          )}

          {loading && !readiness ? (
            <div className="mt-5 space-y-3" role="status">
              <div className="h-14 rounded-xl bg-canvas-subtle" />
              <div className="h-14 rounded-xl bg-canvas-subtle" />
              <div className="h-14 rounded-xl bg-canvas-subtle" />
            </div>
          ) : hasMetricsError ? (
            <div className="mt-5 flex items-center gap-2.5 rounded-xl border border-line bg-canvas p-4 text-xs text-ink-secondary">
              <AlertTriangle className="h-4 w-4 shrink-0 text-brand-hover" aria-hidden="true" />
              <span>Checklist status is unavailable until the dashboard summary loads.</span>
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              {/* Actionable Phase 1–3 Setup Items */}
              <ul className="space-y-2.5">
                {(readiness?.items || [])
                  .filter((item) => !item.upcoming)
                  .map((item) => {
                    const actionHref = resolveChecklistHref(item.actionType);
                    return (
                      <li
                        key={item.id}
                        className="flex flex-col gap-3 rounded-xl border border-line bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          {item.completed ? (
                            <CheckCircle2
                              className="mt-0.5 h-4 w-4 shrink-0 text-[#17603A]"
                              aria-hidden="true"
                            />
                          ) : (
                            <Circle
                              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-ink">{item.title}</p>
                            <p className="mt-0.5 text-xs text-ink-secondary">{item.description}</p>
                          </div>
                        </div>
                        {!item.completed && actionHref && (
                          <Button as={Link} to={actionHref} variant="secondary" size="sm" className="shrink-0">
                            <span>Configure</span>
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        {!item.completed && !actionHref && (
                          <span className="shrink-0 rounded-full border border-line bg-canvas-surface px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                            Owner action
                          </span>
                        )}
                      </li>
                    );
                  })}
              </ul>

              {/* Upcoming Modules (Clearly Separated & Non-Penalizing) */}
              <div className="border-t border-line pt-4">
                <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-muted">
                  Upcoming Platform Modules (Excluded from Readiness Score)
                </p>
                <ul className="mt-2.5 space-y-2">
                  {(readiness?.items || [])
                    .filter((item) => item.upcoming)
                    .map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-canvas/60 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Clock className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                          <span className="truncate font-medium text-ink-secondary">{item.title}</span>
                        </div>
                        <span className="shrink-0 rounded-full border border-line bg-canvas-surface px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                          {item.phase || 'Upcoming'}
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Verified Restaurant Information + Quick Actions + Recent Admin Activity */}
        <div className="space-y-6 lg:col-span-5">
          {/* Verified Restaurant Business Information */}
          <section className="surface-card p-6">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3.5">
              <h2 className="text-base font-bold text-ink">Restaurant Profile</h2>
              {isOwner && (
                <Link
                  to={`/app/${activeRestaurant.id}/settings`}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-brand-hover hover:underline"
                >
                  <span>Edit profile</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              )}
            </div>

            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Slug</span>
                </dt>
                <dd className="truncate font-mono font-semibold text-ink">/r/{verifiedRestaurant.slug}</dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Currency &amp; Timezone</span>
                </dt>
                <dd className="text-right font-semibold text-ink">
                  {verifiedRestaurant.currency || 'INR'} · {timezone}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <Percent className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Default Tax Rate</span>
                </dt>
                <dd className="font-semibold text-ink tabular-nums">
                  {verifiedRestaurant.taxRatePercent ?? 0}%
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Business Email</span>
                </dt>
                <dd className="truncate text-right font-medium text-ink">
                  {verifiedRestaurant.contactEmail || <span className="text-ink-muted">Not set</span>}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Business Phone</span>
                </dt>
                <dd className="truncate text-right font-medium text-ink">
                  {verifiedRestaurant.contactPhone || <span className="text-ink-muted">Not set</span>}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-ink-secondary">
                  <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Location</span>
                </dt>
                <dd className="text-right font-medium text-ink">
                  {locationLine || <span className="text-ink-muted">Not set</span>}
                </dd>
              </div>
            </dl>

            {/* Compact Role-Filtered Quick Actions */}
            <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
              {isOwner && (
                <Button
                  as={Link}
                  to={`/app/${activeRestaurant.id}/settings?section=preferences`}
                  variant="secondary"
                  size="sm"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Preferences</span>
                </Button>
              )}
              <Button as={Link} to={`/app/${activeRestaurant.id}/team`} variant="secondary" size="sm">
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Team</span>
              </Button>
              <Button as={Link} to="/workspaces" variant="ghost" size="sm">
                <Grid2X2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All workspaces</span>
              </Button>
            </div>
          </section>

          {/* Recent Administrative Activity (Privacy-Minimized Audit Feed) */}
          <section className="surface-card p-6">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3.5">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                <h2 className="text-base font-bold text-ink">Recent Admin Activity</h2>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted">
                Audit Log
              </span>
            </div>

            {loading && !dashboard ? (
              <div className="mt-4 space-y-2.5">
                <div className="h-10 rounded-lg bg-canvas-subtle" />
                <div className="h-10 rounded-lg bg-canvas-subtle" />
              </div>
            ) : recentActivity.length === 0 ? (
              <p className="mt-4 text-xs leading-relaxed text-ink-secondary">
                No administrative events recorded yet. Inviting staff, updating roles, or editing
                restaurant settings will appear here automatically.
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-line">
                {recentActivity.map((ev) => {
                  const formatted = formatAuditActivityEntry(ev);
                  return (
                    <li key={ev.id} className="py-2.5 first:pt-0 last:pb-0">
                      <p className="text-xs font-semibold text-ink">{formatted.title}</p>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span>{formatted.detail}</span>
                        <time dateTime={ev.createdAt}>
                          {ev.createdAt ? new Date(ev.createdAt).toLocaleDateString() : ''}
                        </time>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <p className="mt-4 border-t border-line pt-3 font-mono text-[10px] text-ink-muted">
              Membership {activeMembership?.id ? activeMembership.id.slice(0, 8) : '—'} · RLS Isolated
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
