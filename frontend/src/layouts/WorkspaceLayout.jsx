import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BellRing,
  Building2,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Grid2X2,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  QrCode,
  Receipt,
  RefreshCw,
  Settings,
  ShieldAlert,
  UserCircle2,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { BrandMark } from '../assets/BrandMark';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { AuthAlert } from '../components/auth/AuthAlert';
import { WorkspaceSwitcher } from '../components/workspace/WorkspaceSwitcher';
import { useAuth } from '../context/AuthContext';
import { useAppContext } from '../context/AppContext';
import {
  WORKSPACE_STATUS,
  getRoleMeta,
  getWorkspaceNavigation,
} from '../utils/workspaceUtils';

const NAV_ICONS = {
  LayoutDashboard,
  UtensilsCrossed,
  QrCode,
  ClipboardList,
  ChefHat,
  BellRing,
  Users,
  Receipt,
  Package,
  BarChart3,
  MessageSquare,
  Settings,
};

const FOCUS_REVALIDATE_MIN_INTERVAL_MS = 20_000;

function WorkspaceNavList({ groups, collapsed, onNavigate }) {
  return (
    <nav aria-label="Workspace navigation" className="space-y-5">
      {groups.map((section) => (
        <div key={section.group}>
          {!collapsed && (
            <p className="mb-1.5 px-3 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-ink-muted">
              {section.group}
            </p>
          )}
          <ul className="space-y-1">
            {section.items.map((item) => {
              const Icon = NAV_ICONS[item.icon] || LayoutDashboard;
              if (item.available && item.to) {
                return (
                  <li key={item.id}>
                    <NavLink
                      to={item.to}
                      onClick={onNavigate}
                      title={collapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        `flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                          collapsed ? 'justify-center px-2' : ''
                        } ${
                          isActive
                            ? 'bg-ink text-canvas-surface shadow-sm'
                            : 'text-ink-secondary hover:bg-canvas-subtle hover:text-ink'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </NavLink>
                  </li>
                );
              }

              return (
                <li key={item.id}>
                  <div
                    aria-disabled="true"
                    title={
                      collapsed
                        ? `${item.label} (${item.phase || 'Upcoming'})`
                        : `${item.label} arrives in ${item.phase || 'an upcoming phase'}`
                    }
                    className={`flex cursor-not-allowed items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-muted/80 select-none ${
                      collapsed ? 'justify-center px-2' : ''
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 opacity-65" aria-hidden="true" />
                    {!collapsed && (
                      <>
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <span className="shrink-0 rounded-full border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                          Soon
                        </span>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function WorkspaceLayout() {
  const { restaurantId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    user,
    sessionEpoch = 0,
    account,
    accountStatus,
    profile,
    memberships,
    refreshAccount,
    signOut,
  } = useAuth();
  const {
    activeRestaurant,
    activeRole,
    workspaceStatus,
    workspaceError,
    workspaceNotice,
    verifyAndSelectWorkspace,
    clearWorkspace,
    clearWorkspaceNotice,
  } = useAppContext();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const lastFocusRevalidateRef = useRef(0);

  const isEmailConfirmed = Boolean(account?.authUser?.emailConfirmed ?? user?.email_confirmed_at);
  const canCreateRestaurant =
    isEmailConfirmed &&
    ['profile_missing', 'active_no_restaurants', 'active_with_restaurants'].includes(accountStatus);

  // Verify the URL restaurantId against GET /api/restaurants/current whenever
  // restaurantId, authenticated user, OR sessionEpoch (same-account S1 -> S2
  // session replacement) changes so the workspace automatically recovers.
  useEffect(() => {
    if (!user?.id || !restaurantId) return;
    verifyAndSelectWorkspace(restaurantId, { userId: user.id });
  }, [restaurantId, user?.id, sessionEpoch, verifyAndSelectWorkspace]);

  // Leaving the protected workspace layout cleanly tears down operational
  // requests, tenant header context, and registered socket subscriptions.
  useEffect(() => {
    return () => {
      clearWorkspace();
    };
  }, [clearWorkspace]);

  // Throttled silent revalidation on window focus so revoked memberships,
  // role changes, or restaurant deactivation are surfaced promptly.
  useEffect(() => {
    if (!user?.id || !restaurantId) return undefined;

    const handleFocus = () => {
      const now = Date.now();
      if (now - lastFocusRevalidateRef.current < FOCUS_REVALIDATE_MIN_INTERVAL_MS) {
        return;
      }
      lastFocusRevalidateRef.current = now;
      verifyAndSelectWorkspace(restaurantId, {
        userId: user.id,
        silentRevalidate: true,
      });
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [restaurantId, user?.id, verifyAndSelectWorkspace]);

  // Escape key closes mobile drawer cleanly.
  useEffect(() => {
    if (!mobileDrawerOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileDrawerOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileDrawerOpen]);

  const isVerifiedForRoute =
    workspaceStatus === WORKSPACE_STATUS.VERIFIED &&
    activeRestaurant &&
    String(activeRestaurant.id).toLowerCase() === String(restaurantId || '').toLowerCase();

  const navGroups = useMemo(
    () => (isVerifiedForRoute ? getWorkspaceNavigation(activeRole, activeRestaurant.id) : []),
    [isVerifiedForRoute, activeRole, activeRestaurant?.id]
  );

  const roleMeta = getRoleMeta(activeRole);

  const currentSectionLabel = useMemo(() => {
    const path = location.pathname || '';
    if (path.endsWith('/menu/preview')) return 'Menu Preview';
    if (path.endsWith('/menu')) return 'Menu Management';
    if (path.endsWith('/tables')) return 'Tables & QR';
    if (path.endsWith('/orders')) return 'Orders & KDS';
    if (path.endsWith('/kitchen')) return 'Kitchen Display';
    if (path.endsWith('/waiter')) return 'Waiter Operations';
    if (path.endsWith('/billing')) return 'Billing & Payments';
    if (path.endsWith('/inventory')) return 'Inventory & Recipes';
    if (path.endsWith('/reviews')) return 'Customer Reviews';
    if (path.endsWith('/analytics')) return 'Analytics';
    if (path.endsWith('/reports')) return 'Reports & CSV';
    if (path.endsWith('/team')) return 'Team & Staff';
    if (path.endsWith('/settings')) return 'Settings';
    if (activeRole === 'kitchen') return 'Kitchen Overview';
    if (activeRole === 'waiter') return 'Floor Overview';
    return 'Overview';
  }, [location.pathname, activeRole]);

  const handleRetryVerification = async () => {
    if (!user?.id || !restaurantId) return;
    await Promise.allSettled([
      refreshAccount(user.id),
      verifyAndSelectWorkspace(restaurantId, { userId: user.id }),
    ]);
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch {
      setSigningOut(false);
    }
  };

  // Loading / verifying gate — prevents Restaurant A content from ever flashing
  // while Restaurant B is being verified.
  if (
    workspaceStatus === WORKSPACE_STATUS.IDLE ||
    workspaceStatus === WORKSPACE_STATUS.LOADING ||
    (workspaceStatus === WORKSPACE_STATUS.VERIFIED && !isVerifiedForRoute)
  ) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-canvas px-6"
        role="status"
        aria-live="polite"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">Verifying restaurant workspace...</p>
          <p className="text-xs text-ink-secondary">
            Confirming active membership and role through SmartServe API
          </p>
        </div>
      </div>
    );
  }

  // Unauthorized, Inactive, or API Verification Error gate (fail closed)
  if (!isVerifiedForRoute) {
    const isInactive = workspaceStatus === WORKSPACE_STATUS.INACTIVE;
    const isError = workspaceStatus === WORKSPACE_STATUS.ERROR;
    const GateIcon = isError ? AlertTriangle : isInactive ? Building2 : ShieldAlert;
    const title = isInactive
      ? 'This restaurant workspace is currently inactive'
      : isError
        ? 'Unable to verify restaurant workspace'
        : 'Workspace access unavailable';

    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
        <div className="surface-card w-full max-w-lg space-y-5 p-6 sm:p-8">
          <div className="flex items-start gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-ink">
              <GateIcon className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="font-mono text-xs uppercase tracking-[0.12em] text-ink-muted">
                Workspace Verification
              </p>
              <h1 className="mt-1 text-lg font-bold text-ink">{title}</h1>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                {(typeof workspaceError === 'string' ? workspaceError : workspaceError?.message) ||
                  'Your account does not have active access to this restaurant workspace.'}
              </p>
            </div>
          </div>

          <AuthAlert tone={isError ? 'warning' : 'error'}>
            {isInactive
              ? 'Operational routes are paused while this restaurant is inactive. Select another active workspace or contact the restaurant owner.'
              : isError
                ? 'SmartServe paused workspace entry until server verification succeeds.'
                : 'Your membership may have been revoked, your profile may be deactivated, or the restaurant link may be invalid.'}
          </AuthAlert>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button as={Link} to="/workspaces" size="md" className="flex-1">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>All workspaces</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="flex-1"
              onClick={handleRetryVerification}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Retry check</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      {/* Desktop collapsible sticky sidebar */}
      <aside
        aria-label="Workspace sidebar"
        className={`hidden shrink-0 flex-col border-r border-line bg-canvas-surface transition-[width] duration-200 lg:sticky lg:top-0 lg:flex lg:h-screen ${
          sidebarCollapsed ? 'w-[76px]' : 'w-64'
        }`}
      >
        <div
          className={`flex h-16 items-center border-b border-line px-3 ${
            sidebarCollapsed ? 'justify-center' : 'justify-between px-4'
          }`}
        >
          <Link
            to="/workspaces"
            className="flex items-center gap-2.5 focus-visible:rounded-lg"
            title="SmartServe Workspaces"
          >
            <BrandMark className="h-8 w-8 shrink-0" />
            {!collapsedSafe(sidebarCollapsed) && (
              <div className="flex flex-col">
                <span className="text-sm font-bold tracking-tight text-ink leading-none">
                  SmartServe
                </span>
                <span className="mt-0.5 text-[10px] font-medium text-ink-muted leading-none">
                  Workspace Shell
                </span>
              </div>
            )}
          </Link>

          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-canvas-subtle hover:text-ink"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="border-b border-line p-3">
          <WorkspaceSwitcher
            activeRestaurant={activeRestaurant}
            activeRole={activeRole}
            memberships={memberships}
            canCreateRestaurant={canCreateRestaurant}
            collapsed={sidebarCollapsed}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4">
          <WorkspaceNavList groups={navGroups} collapsed={sidebarCollapsed} />
        </div>

        <div className="border-t border-line p-3">
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              className="flex w-full items-center justify-center rounded-xl border border-line bg-canvas p-2 text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <Link
                to="/account"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink"
              >
                <UserCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {profile?.fullName || user?.email || 'Account'}
                </span>
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={signingOut}
                aria-label="Sign out"
                title="Sign out"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-canvas-subtle hover:text-ink"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile & Tablet slide-over drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace navigation drawer"
        >
          <div
            className="fixed inset-0 bg-ink/40 backdrop-blur-[2px]"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-canvas-surface shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-line px-4">
              <Link
                to="/workspaces"
                onClick={() => setMobileDrawerOpen(false)}
                className="flex items-center gap-2.5"
              >
                <BrandMark className="h-7 w-7" />
                <span className="text-sm font-bold tracking-tight text-ink">SmartServe</span>
              </Link>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close navigation drawer"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-canvas text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="border-b border-line p-3">
              <WorkspaceSwitcher
                activeRestaurant={activeRestaurant}
                activeRole={activeRole}
                memberships={memberships}
                canCreateRestaurant={canCreateRestaurant}
                onSelectWorkspace={() => setMobileDrawerOpen(false)}
              />
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-4">
              <WorkspaceNavList
                groups={navGroups}
                collapsed={false}
                onNavigate={() => setMobileDrawerOpen(false)}
              />
            </div>

            <div className="space-y-1.5 border-t border-line p-3">
              <Link
                to="/workspaces"
                onClick={() => setMobileDrawerOpen(false)}
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-ink-secondary hover:bg-canvas-subtle hover:text-ink"
              >
                <Grid2X2 className="h-4 w-4" aria-hidden="true" />
                <span>All workspaces</span>
              </Link>
              <Link
                to="/account"
                onClick={() => setMobileDrawerOpen(false)}
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-ink-secondary hover:bg-canvas-subtle hover:text-ink"
              >
                <UserCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>Account settings</span>
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={signingOut}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold text-[#9A2C1B] hover:bg-canvas-subtle"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main workspace column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-canvas/95 px-4 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open workspace navigation"
              aria-expanded={mobileDrawerOpen}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas-surface text-ink lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>

            <div className="min-w-0">
              <nav aria-label="Breadcrumb" className="hidden items-center gap-1.5 text-[11px] font-medium text-ink-muted sm:flex">
                <Link to="/workspaces" className="transition-colors hover:text-ink">
                  Workspaces
                </Link>
                <span aria-hidden="true">/</span>
                <span className="truncate max-w-[180px] text-ink-secondary">{activeRestaurant.name}</span>
                <span aria-hidden="true">/</span>
                <span className="text-ink">{currentSectionLabel}</span>
              </nav>
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-bold text-ink sm:text-base">
                  {activeRestaurant.name}
                </p>
                <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              as={Link}
              to="/workspaces"
              variant="ghost"
              size="sm"
              className="hidden sm:inline-flex"
            >
              <Grid2X2 className="h-4 w-4" aria-hidden="true" />
              <span>Workspaces</span>
            </Button>
            <Button as={Link} to="/account" variant="secondary" size="sm">
              <UserCircle2 className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Account</span>
            </Button>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-6xl space-y-6">
            {workspaceNotice && (
              <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#F0CFA8] bg-[#FDF6EC] px-4 py-3 text-sm text-[#8A4A0B]">
                <span>{workspaceNotice}</span>
                <button
                  type="button"
                  onClick={clearWorkspaceNotice}
                  aria-label="Dismiss notice"
                  className="shrink-0 rounded-lg p-1 hover:bg-[#F5E4CC]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

function collapsedSafe(collapsed) {
  return Boolean(collapsed);
}
