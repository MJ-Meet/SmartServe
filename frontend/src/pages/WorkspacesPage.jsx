import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  Loader2,
  LogOut,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Store,
  UserCircle2,
} from 'lucide-react';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';
import { Badge } from '../components/common/Badge';
import { AuthAlert } from '../components/auth/AuthAlert';
import { useAuth } from '../context/AuthContext';
import {
  getActiveOperationalMemberships,
  getRestaurantInitials,
  getRoleMeta,
  resolveVerifiedPreferredWorkspaceId,
} from '../utils/workspaceUtils';

export function WorkspacesPage() {
  const {
    user,
    account,
    accountStatus,
    memberships,
    accountLoading,
    accountError,
    refreshAccount,
    signOut,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'active' | 'inactive'
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const didAutoRedirectRef = useRef(false);

  const isEmailConfirmed = Boolean(account?.authUser?.emailConfirmed ?? user?.email_confirmed_at);
  const canOnboardRestaurant =
    !accountLoading &&
    !accountError &&
    isEmailConfirmed &&
    ['profile_missing', 'active_no_restaurants', 'active_with_restaurants'].includes(accountStatus);

  const activeMemberships = useMemo(
    () => getActiveOperationalMemberships(memberships),
    [memberships]
  );

  const inactiveMemberships = useMemo(
    () =>
      (Array.isArray(memberships) ? memberships : []).filter(
        (m) => m && m.restaurant?.id && m.restaurant?.isActive !== true
      ),
    [memberships]
  );

  const preferredWorkspaceId = useMemo(
    () => resolveVerifiedPreferredWorkspaceId(user?.id, memberships),
    [user?.id, memberships]
  );

  const preferredMembership = useMemo(
    () =>
      preferredWorkspaceId
        ? activeMemberships.find(
            (m) =>
              String(m.restaurantId || m.restaurant?.id).toLowerCase() ===
              preferredWorkspaceId.toLowerCase()
          ) || null
        : null,
    [activeMemberships, preferredWorkspaceId]
  );

  // Explicit opt-in auto-entry (`?auto=1`) restores verified last-used workspace
  // or enters the sole active workspace without creating redirect loops.
  useEffect(() => {
    if (didAutoRedirectRef.current) return;
    if (searchParams.get('auto') !== '1') return;
    if (accountLoading || accountError || !accountStatus) return;

    const targetId =
      preferredWorkspaceId ||
      (activeMemberships.length === 1
        ? activeMemberships[0].restaurantId || activeMemberships[0].restaurant.id
        : null);

    if (targetId) {
      didAutoRedirectRef.current = true;
      navigate(`/app/${targetId}/overview`, { replace: true });
    }
  }, [
    searchParams,
    accountLoading,
    accountError,
    accountStatus,
    preferredWorkspaceId,
    activeMemberships,
    navigate,
  ]);

  const filteredMemberships = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (Array.isArray(memberships) ? memberships : []).filter((m) => {
      if (!m?.restaurant?.id) return false;
      const isActive = m.restaurant.isActive === true;
      if (statusFilter === 'active' && !isActive) return false;
      if (statusFilter === 'inactive' && isActive) return false;
      if (!q) return true;
      return (
        String(m.restaurant.name || '').toLowerCase().includes(q) ||
        String(m.restaurant.slug || '').toLowerCase().includes(q) ||
        String(m.role || '').toLowerCase().includes(q)
      );
    });
  }, [memberships, query, statusFilter]);

  const handleSignOut = async () => {
    setSignOutError('');
    setSigningOut(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch {
      setSignOutError('Unable to sign out right now. Please check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  };

  const showFilterBar =
    !accountLoading &&
    memberships.length > 0 &&
    (memberships.length > 2 || inactiveMemberships.length > 0);

  return (
    <section className="py-10 sm:py-14">
      <Container>
        <div className="mx-auto max-w-4xl space-y-6">
          {/* Header */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-brand-hover">
                SmartServe Workspaces
              </p>
              <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                Select a restaurant workspace
              </h1>
              <p className="mt-1 text-sm text-ink-secondary">
                Choose a verified restaurant workspace to open its operations shell.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canOnboardRestaurant && (
                <Button as={Link} to="/onboarding" size="sm">
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  <span>{memberships.length > 0 ? 'Create another restaurant' : 'Create restaurant'}</span>
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => refreshAccount()}
                disabled={accountLoading}
              >
                <RefreshCw
                  className={`h-4 w-4 ${accountLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </Button>
              <Button as={Link} to="/account" variant="ghost" size="sm">
                <UserCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>Account</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleSignOut}
                disabled={signingOut}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
              </Button>
            </div>
          </div>

          {signOutError && (
            <AuthAlert tone="error" title="Sign-out failed">
              {signOutError}
            </AuthAlert>
          )}

          {accountError && (
            <AuthAlert tone="warning" title="Could not load workspaces from SmartServe API">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>{accountError}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => refreshAccount()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry</span>
                </Button>
              </div>
            </AuthAlert>
          )}

          {/* Initial Loading Skeleton */}
          {accountLoading && !account ? (
            <div className="grid gap-4 sm:grid-cols-2" role="status" aria-live="polite">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="surface-card flex flex-col justify-between gap-5 p-6 animate-pulse"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="h-11 w-11 rounded-xl bg-canvas-subtle" />
                    <div className="flex-1 space-y-2">
                      <div className="h-4 w-2/3 rounded bg-canvas-subtle" />
                      <div className="h-3 w-1/3 rounded bg-canvas-subtle" />
                    </div>
                  </div>
                  <div className="h-9 w-full rounded-xl bg-canvas-subtle" />
                </div>
              ))}
              <span className="sr-only">Loading verified restaurant workspaces...</span>
            </div>
          ) : accountStatus === 'profile_deactivated' ? (
            /* Deactivated Profile Denial State */
            <div className="surface-card space-y-5 p-6 sm:p-8">
              <div className="flex items-start gap-3.5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-[#9A2C1B]">
                  <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-lg font-bold text-ink">
                    Your SmartServe profile is deactivated
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
                    Workspace access and restaurant creation are paused while your application
                    profile is inactive. Contact an administrator to restore access.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <Button as={Link} to="/account" variant="secondary" size="md">
                  View account status
                </Button>
                <Button type="button" variant="primary" size="md" onClick={handleSignOut}>
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Sign out</span>
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Verified Last-Used Workspace Quick Resume */}
              {preferredMembership && activeMemberships.length > 1 && (
                <div className="flex flex-col gap-3 rounded-2xl border border-line bg-canvas-surface p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-hover">
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-secondary">
                        Last active workspace
                      </p>
                      <p className="truncate text-sm font-semibold text-ink">
                        {preferredMembership.restaurant.name}{' '}
                        <span className="font-normal text-ink-secondary">
                          ({getRoleMeta(preferredMembership.role).label})
                        </span>
                      </p>
                    </div>
                  </div>
                  <Button
                    as={Link}
                    to={`/app/${preferredMembership.restaurantId || preferredMembership.restaurant.id}/overview`}
                    size="sm"
                    className="shrink-0"
                  >
                    <span>Resume workspace</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              )}

              {/* Search & Status Filter */}
              {showFilterBar && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Filter by restaurant name, slug, or role..."
                      aria-label="Filter restaurant workspaces"
                      className="w-full rounded-xl border border-line bg-canvas-surface py-2.5 pl-10 pr-4 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                    />
                  </div>
                  {inactiveMemberships.length > 0 && (
                    <div
                      className="inline-flex rounded-xl border border-line bg-canvas-surface p-1 text-xs font-medium"
                      role="group"
                      aria-label="Filter workspaces by operational status"
                    >
                      {[
                        { id: 'all', label: `All (${memberships.length})` },
                        { id: 'active', label: `Active (${activeMemberships.length})` },
                        { id: 'inactive', label: `Inactive (${inactiveMemberships.length})` },
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setStatusFilter(tab.id)}
                          className={`rounded-lg px-3 py-1.5 transition-colors ${
                            statusFilter === tab.id
                              ? 'bg-ink text-canvas-surface'
                              : 'text-ink-secondary hover:text-ink'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Empty States */}
              {memberships.length === 0 ? (
                <div className="surface-card space-y-5 p-8 text-center">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-canvas text-brand-hover">
                    <Store className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="mx-auto max-w-md space-y-1.5">
                    <h2 className="text-lg font-bold text-ink">
                      {accountStatus === 'profile_missing'
                        ? 'Create your first restaurant workspace'
                        : 'No restaurant workspaces assigned yet'}
                    </h2>
                    <p className="text-sm leading-relaxed text-ink-secondary">
                      {accountStatus === 'profile_missing'
                        ? 'Your login is verified. Complete the 3-step restaurant onboarding wizard to provision your owner profile and first workspace.'
                        : 'Your SmartServe profile is active, but you are not currently a member of any restaurant. Provision a new restaurant workspace to get started.'}
                    </p>
                  </div>
                  {canOnboardRestaurant && (
                    <div className="pt-1">
                      <Button as={Link} to="/onboarding" size="lg">
                        <Store className="h-4 w-4" aria-hidden="true" />
                        <span>Set up your restaurant</span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </div>
              ) : filteredMemberships.length === 0 ? (
                <div className="surface-card p-8 text-center">
                  <p className="text-sm font-semibold text-ink">No matching workspaces</p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    Try clearing your search or status filter.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-4"
                    onClick={() => {
                      setQuery('');
                      setStatusFilter('all');
                    }}
                  >
                    Clear filters
                  </Button>
                </div>
              ) : (
                /* Workspace Cards Grid */
                <div className="grid gap-4 sm:grid-cols-2">
                  {filteredMemberships.map((m) => {
                    const rid = m.restaurantId || m.restaurant.id;
                    const isActive = m.restaurant?.isActive === true;
                    const roleMeta = getRoleMeta(m.role);
                    const initials = getRestaurantInitials(m.restaurant?.name);
                    return (
                      <article
                        key={m.id || rid}
                        className={`surface-card flex flex-col justify-between gap-5 p-6 transition-shadow ${
                          isActive ? 'hover:shadow-md' : 'opacity-80'
                        }`}
                      >
                        <div className="space-y-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3.5 min-w-0">
                              <span
                                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold tracking-wide ${
                                  isActive
                                    ? 'bg-ink text-canvas-surface'
                                    : 'border border-line bg-canvas text-ink-muted'
                                }`}
                              >
                                {initials}
                              </span>
                              <div className="min-w-0">
                                <h2 className="truncate text-base font-bold text-ink">
                                  {m.restaurant?.name || 'Unnamed Restaurant'}
                                </h2>
                                <p className="mt-0.5 truncate font-mono text-xs text-ink-secondary">
                                  /r/{m.restaurant?.slug || '—'}
                                </p>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
                            <Badge tone={isActive ? 'success' : 'neutral'}>
                              {isActive ? 'Active' : 'Inactive'}
                            </Badge>
                          </div>

                          <p className="text-xs leading-relaxed text-ink-secondary">
                            {isActive
                              ? roleMeta.summary
                              : 'This restaurant is currently inactive. Operational workspace entry is paused.'}
                          </p>
                        </div>

                        <div className="border-t border-line pt-4">
                          {isActive ? (
                            <Button
                              as={Link}
                              to={`/app/${rid}/overview`}
                              size="md"
                              className="w-full"
                            >
                              <span>Enter workspace</span>
                              <ArrowRight className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          ) : (
                            <div className="flex items-center justify-center gap-2 rounded-xl border border-line bg-canvas px-4 py-2.5 text-xs font-medium text-ink-muted">
                              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Operational workspace unavailable</span>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {accountLoading && account && (
                <div className="flex items-center gap-2 text-xs text-ink-secondary" role="status">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-brand" aria-hidden="true" />
                  <span>Refreshing workspace memberships...</span>
                </div>
              )}
            </>
          )}
        </div>
      </Container>
    </section>
  );
}
