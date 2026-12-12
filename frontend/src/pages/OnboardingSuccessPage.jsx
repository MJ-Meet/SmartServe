import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Loader2,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';
import { Badge } from '../components/common/Badge';
import { AuthAlert } from '../components/auth/AuthAlert';
import { useAuth } from '../context/AuthContext';

/**
 * Verified onboarding completion screen (/onboarding/success).
 *
 * Security & data integrity rule:
 *   NEVER fabricates restaurant information or trusts navigation state alone.
 *   Resolves and displays ONLY the restaurant verified against authoritative
 *   GET /api/me memberships for the currently authenticated user.
 */
export function OnboardingSuccessPage() {
  const { user, accountStatus, memberships, accountLoading, accountError, refreshAccount } =
    useAuth();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const didAttemptSyncRef = useRef(false);

  const requestedRestaurantId =
    searchParams.get('restaurantId') || location.state?.createdRestaurantId || null;
  const wasReplay = Boolean(location.state?.idempotentReplay);
  const quotaSummary = location.state?.quota || null;

  const verifiedMembership = useMemo(() => {
    if (!Array.isArray(memberships) || memberships.length === 0) return null;
    if (requestedRestaurantId) {
      return (
        memberships.find(
          (m) => m.restaurantId === requestedRestaurantId || m.restaurant?.id === requestedRestaurantId
        ) || null
      );
    }
    // Fallback to most recently created verified owner membership from GET /api/me
    const sorted = [...memberships].sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    return sorted[0] || null;
  }, [memberships, requestedRestaurantId]);

  // If the user landed directly or refreshed before /api/me included the restaurant, trigger one sync
  useEffect(() => {
    if (
      !accountLoading &&
      user?.id &&
      requestedRestaurantId &&
      !verifiedMembership &&
      !didAttemptSyncRef.current
    ) {
      didAttemptSyncRef.current = true;
      refreshAccount(user.id);
    }
  }, [accountLoading, user?.id, requestedRestaurantId, verifiedMembership, refreshAccount]);

  return (
    <section className="py-12 sm:py-16">
      <Container>
        <div className="mx-auto max-w-2xl space-y-6">
          {accountLoading ? (
            <div className="surface-card flex flex-col items-center gap-3 p-10 text-center" role="status">
              <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
              <p className="text-sm font-medium text-ink-secondary">
                Confirming your new restaurant workspace with SmartServe...
              </p>
            </div>
          ) : verifiedMembership && accountStatus === 'active_with_restaurants' ? (
            <div className="surface-card space-y-6 p-6 sm:p-8">
              <div className="flex flex-col items-start gap-4 border-b border-line pb-6 sm:flex-row sm:items-center">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#BFE3CD] bg-[#E9F5EE] text-[#17603A]">
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="font-mono text-xs uppercase tracking-[0.12em] text-[#17603A]">
                    {wasReplay ? 'Existing Workspace Confirmed' : 'Workspace Provisioned'}
                  </p>
                  <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
                    {verifiedMembership.restaurant?.name || 'Your Restaurant'} is ready
                  </h1>
                  <p className="mt-1 text-sm text-ink-secondary">
                    Your owner profile, restaurant workspace, and Row Level Security membership have
                    been verified through SmartServe API.
                  </p>
                </div>
              </div>

              {/* Verified Workspace Summary Card */}
              <div className="rounded-2xl border border-line bg-canvas p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Building2 className="h-4 w-4 shrink-0 text-brand-hover" aria-hidden="true" />
                    <span className="truncate text-base font-semibold text-ink">
                      {verifiedMembership.restaurant?.name}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral">{verifiedMembership.role}</Badge>
                    <Badge tone={verifiedMembership.restaurant?.isActive ? 'success' : 'brand'}>
                      {verifiedMembership.restaurant?.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                  </div>
                </div>

                <dl className="mt-4 grid grid-cols-1 gap-3 border-t border-line pt-4 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-ink-secondary">Restaurant URL Slug</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-ink">
                      /r/{verifiedMembership.restaurant?.slug}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-secondary">Account Status</dt>
                    <dd className="mt-0.5 inline-flex items-center gap-1 font-mono font-semibold text-[#17603A]">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      active_with_restaurants
                    </dd>
                  </div>
                  {quotaSummary && (
                    <div className="sm:col-span-2">
                      <dt className="text-ink-secondary">Account Creation Quota</dt>
                      <dd className="mt-0.5 text-ink">
                        {quotaSummary.lifetimeUsed} of {quotaSummary.lifetimeLimit} lifetime
                        workspaces provisioned
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row">
                {verifiedMembership.restaurant?.isActive &&
                (verifiedMembership.restaurantId || verifiedMembership.restaurant?.id) ? (
                  <Button
                    as={Link}
                    to={`/app/${verifiedMembership.restaurantId || verifiedMembership.restaurant.id}/overview`}
                    size="lg"
                    className="flex-1"
                  >
                    <span>Enter workspace</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                ) : (
                  <Button as={Link} to="/workspaces" size="lg" className="flex-1">
                    <span>Open workspaces</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
                <Button as={Link} to="/onboarding" variant="secondary" size="lg" className="flex-1">
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  <span>Create another restaurant</span>
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-medium text-ink-secondary">
                <Link to="/workspaces" className="hover:text-ink hover:underline">
                  View all workspaces
                </Link>
                <span aria-hidden="true">·</span>
                <Link to="/account" className="hover:text-ink hover:underline">
                  Go to account
                </Link>
              </div>
            </div>
          ) : (
            <div className="surface-card space-y-5 p-6 sm:p-8">
              <div>
                <h1 className="text-xl font-bold text-ink">No newly created restaurant found</h1>
                <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
                  SmartServe displays workspace confirmation details only after verifying your
                  active membership through the server.
                </p>
              </div>

              {accountError && (
                <AuthAlert tone="warning" title="Verification delayed">
                  {accountError}
                </AuthAlert>
              )}

              <div className="flex flex-col gap-3 sm:flex-row">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={() => refreshAccount(user?.id)}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Refresh status</span>
                </Button>
                <Button as={Link} to="/account" size="md">
                  <span>Return to account</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      </Container>
    </section>
  );
}
