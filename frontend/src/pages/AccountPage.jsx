import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';
import { Badge } from '../components/common/Badge';
import { AuthAlert } from '../components/auth/AuthAlert';
import { useAuth } from '../context/AuthContext';

const ACCOUNT_STATUS_META = {
  profile_missing: {
    badgeTone: 'brand',
    badgeLabel: 'Profile Pending Setup',
    icon: UserPlus,
    title: 'Your SmartServe login is active — create your first restaurant workspace',
    description:
      'Your Supabase Auth account is verified and ready for restaurant onboarding. Complete the 3-step setup wizard to provision your owner profile, restaurant workspace, and owner membership atomically.',
  },
  profile_deactivated: {
    badgeTone: 'danger',
    badgeLabel: 'Profile Deactivated',
    icon: ShieldAlert,
    title: 'Your SmartServe profile is currently deactivated',
    description:
      'Your Supabase authentication session is valid, but your SmartServe application profile is inactive. Protected restaurant operations and onboarding remain blocked until an administrator reactivates your account.',
  },
  active_no_restaurants: {
    badgeTone: 'neutral',
    badgeLabel: 'Active Profile · No Active Venue',
    icon: UserCheck,
    title: 'Your SmartServe profile is active with no current restaurant membership',
    description:
      'You are not currently assigned to an active restaurant workspace. Launch a new restaurant workspace now, or wait for a staff invitation in Phase 2.3.',
  },
  active_with_restaurants: {
    badgeTone: 'success',
    badgeLabel: 'Active Workspace Member',
    icon: ShieldCheck,
    title: 'Your SmartServe profile and restaurant memberships are verified',
    description:
      'Your identity and restaurant roles have been verified through Express and PostgreSQL Row Level Security. You can create an additional restaurant workspace within your account quota.',
  },
};

export function AccountPage() {
  const {
    user,
    account,
    accountStatus,
    profile,
    memberships,
    accountLoading,
    accountError,
    refreshAccount,
    signOut,
  } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');

  const statusMeta = ACCOUNT_STATUS_META[accountStatus] || ACCOUNT_STATUS_META.profile_missing;
  const StatusIcon = statusMeta.icon;
  const isEmailConfirmed = Boolean(account?.authUser?.emailConfirmed ?? user?.email_confirmed_at);
  const canOnboardRestaurant =
    !accountLoading &&
    !accountError &&
    isEmailConfirmed &&
    ['profile_missing', 'active_no_restaurants', 'active_with_restaurants'].includes(accountStatus);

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

  return (
    <section className="py-12 sm:py-16">
      <Container>
        <div className="mx-auto max-w-3xl space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-brand-hover">
                Authenticated Session · Phase 2.3
              </p>
              <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                SmartServe Account
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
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
                <span>Refresh status</span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleSignOut}
                disabled={signingOut}
              >
                {signingOut ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Signing out...</span>
                  </>
                ) : (
                  <>
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>Sign out</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          {signOutError && (
            <AuthAlert tone="error" title="Sign-out failed">
              {signOutError}
            </AuthAlert>
          )}

          {accountError && (
            <AuthAlert tone="warning" title="Could not reach SmartServe API (/api/me)">
              {accountError} Your Supabase Auth session is still active.
            </AuthAlert>
          )}

          {/* Authenticated Identity Card */}
          <div className="surface-card p-6 sm:p-7">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wider text-ink-secondary">
                  Verified Identity
                </p>
                <p className="mt-1 truncate text-lg font-semibold text-ink">
                  {profile?.fullName || user?.user_metadata?.full_name || user?.email}
                </p>
                <p className="mt-0.5 truncate font-mono text-xs text-ink-secondary">
                  {user?.email}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {user?.email_confirmed_at ? (
                  <Badge tone="success">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Email Verified
                  </Badge>
                ) : (
                  <Badge tone="brand">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    Email Unconfirmed
                  </Badge>
                )}

                {!accountLoading && accountStatus && (
                  <Badge tone={statusMeta.badgeTone}>{statusMeta.badgeLabel}</Badge>
                )}
              </div>
            </div>

            {accountLoading ? (
              <div className="flex items-center gap-3 py-6 text-sm text-ink-secondary" role="status">
                <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden="true" />
                <span>Verifying SmartServe profile and restaurant memberships via API...</span>
              </div>
            ) : (
              <div className="mt-5 flex items-start gap-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-ink">
                  <StatusIcon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-1.5">
                  <h2 className="text-base font-semibold text-ink">{statusMeta.title}</h2>
                  <p className="text-sm leading-relaxed text-ink-secondary">
                    {statusMeta.description}
                  </p>
                  {canOnboardRestaurant && memberships.length === 0 && (
                    <div className="pt-3">
                      <Button as={Link} to="/onboarding" size="md">
                        <Store className="h-4 w-4" aria-hidden="true" />
                        <span>Set up your restaurant</span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Read-only Restaurant Membership Preview (if any exist) */}
          {!accountLoading && memberships.length > 0 && (
            <div className="surface-card p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Building2 className="h-4 w-4 text-brand-hover" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-ink">
                    Verified Restaurant Memberships ({memberships.length})
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button as={Link} to="/workspaces" size="sm">
                    <span>Open workspaces</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  {canOnboardRestaurant && (
                    <Button as={Link} to="/onboarding" variant="secondary" size="sm">
                      <PlusCircle className="h-4 w-4" aria-hidden="true" />
                      <span>Create another restaurant</span>
                    </Button>
                  )}
                </div>
              </div>
              <ul className="mt-4 divide-y divide-line rounded-xl border border-line">
                {memberships.map((m) => (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink">
                        {m.restaurant?.name || 'Unnamed Restaurant'}
                      </p>
                      <p className="truncate font-mono text-xs text-ink-secondary">
                        slug: {m.restaurant?.slug || '—'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{m.role}</Badge>
                      <Badge tone={m.restaurant?.isActive ? 'success' : 'brand'}>
                        {m.restaurant?.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                      {m.restaurant?.isActive && (m.restaurantId || m.restaurant?.id) && (
                        <Button
                          as={Link}
                          to={`/app/${m.restaurantId || m.restaurant.id}/overview`}
                          variant="secondary"
                          size="sm"
                        >
                          <span>Enter</span>
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Upcoming Milestones Notice */}
          <div className="rounded-2xl border border-line bg-canvas-subtle/70 p-5 text-sm leading-relaxed text-ink-secondary">
            <p className="font-semibold text-ink">Upcoming milestones: Phase 2.4+</p>
            <p className="mt-1">
              Staff invitations, menu management, tables &amp; QR ordering, live kitchen/waiter
              queues, and analytics arrive in subsequent phases inside your restaurant workspace
              shell.
            </p>
            {account?.authUser?.id && (
              <p className="mt-2 font-mono text-xs text-ink-secondary">
                Account status: {account.accountStatus}
              </p>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
}
