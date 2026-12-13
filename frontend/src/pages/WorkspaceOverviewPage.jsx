import { Link } from 'react-router-dom';
import {
  BellRing,
  Building2,
  ChefHat,
  CheckCircle2,
  Clock,
  Globe,
  Grid2X2,
  MapPin,
  Percent,
  ShieldCheck,
  Sparkles,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { useAuth } from '../context/AuthContext';
import { useAppContext } from '../context/AppContext';
import { getRestaurantInitials, getRoleMeta } from '../utils/workspaceUtils';

const UPCOMING_MODULES = [
  {
    name: 'Menu, Tables & QR Codes',
    phase: 'Phase 3',
    description: 'Configure digital menus, dining tables, and verifiable QR ordering codes.',
    icon: UtensilsCrossed,
  },
  {
    name: 'Live Orders, Kitchen & Waiter Queues',
    phase: 'Phase 4',
    description: 'Real-time order intake, kitchen display status updates, and table assistance.',
    icon: ChefHat,
  },
  {
    name: 'Billing, Inventory & Analytics',
    phase: 'Phase 5',
    description: 'Consolidated dining bills, inventory tracking, and operational reporting.',
    icon: Sparkles,
  },
];

export function WorkspaceOverviewPage() {
  const { user, profile } = useAuth();
  const { activeRestaurant, activeMembership, activeRole } = useAppContext();

  if (!activeRestaurant) {
    return null;
  }

  const roleMeta = getRoleMeta(activeRole);
  const initials = getRestaurantInitials(activeRestaurant.name);
  const locationParts = [
    activeRestaurant.city,
    activeRestaurant.state,
    activeRestaurant.country,
  ].filter(Boolean);
  const locationLabel = locationParts.length > 0 ? locationParts.join(', ') : null;

  const isKitchen = activeRole === 'kitchen';
  const isWaiter = activeRole === 'waiter';
  const isManagement = !isKitchen && !isWaiter;

  return (
    <div className="space-y-6">
      {/* Verified Workspace Header Card */}
      <section className="surface-card p-6 sm:p-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-4 min-w-0">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-ink text-lg font-bold tracking-wide text-canvas-surface">
              {initials}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-mono text-xs uppercase tracking-[0.12em] text-brand-hover">
                  {isKitchen
                    ? 'Kitchen Workspace'
                    : isWaiter
                      ? 'Floor Service Workspace'
                      : 'Restaurant Workspace Overview'}
                </p>
              </div>
              <h1 className="mt-1 truncate text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                {activeRestaurant.name}
              </h1>
              <p className="mt-1 text-sm text-ink-secondary">{roleMeta.summary}</p>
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

        {/* Verified Restaurant Profile Metadata (Real DB Fields Only) */}
        <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-line pt-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-line bg-canvas p-3.5">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
              URL Slug
            </dt>
            <dd className="mt-1 truncate font-mono text-xs font-semibold text-ink">
              /r/{activeRestaurant.slug}
            </dd>
          </div>

          <div className="rounded-xl border border-line bg-canvas p-3.5">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              Currency & Timezone
            </dt>
            <dd className="mt-1 truncate text-xs font-semibold text-ink">
              {activeRestaurant.currency || 'INR'} · {activeRestaurant.timezone || 'Asia/Kolkata'}
            </dd>
          </div>

          <div className="rounded-xl border border-line bg-canvas p-3.5">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Percent className="h-3.5 w-3.5" aria-hidden="true" />
              Tax Rate
            </dt>
            <dd className="mt-1 text-xs font-semibold text-ink">
              {activeRestaurant.taxRatePercent ?? 0}%
            </dd>
          </div>

          <div className="rounded-xl border border-line bg-canvas p-3.5">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Verified Operator
            </dt>
            <dd className="mt-1 truncate text-xs font-semibold text-ink">
              {profile?.fullName || user?.email}
            </dd>
          </div>
        </dl>

        {locationLabel && (
          <p className="mt-4 flex items-center gap-1.5 text-xs text-ink-secondary">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{locationLabel}</span>
          </p>
        )}
      </section>

      {/* Role-Specific Honest Readiness State (Zero Fake Analytics or Metrics) */}
      {isKitchen ? (
        <section className="surface-card p-6 sm:p-7">
          <div className="flex items-start gap-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
              <ChefHat className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="space-y-2">
              <h2 className="text-base font-bold text-ink">Kitchen station ready</h2>
              <p className="text-sm leading-relaxed text-ink-secondary">
                Your verified <strong className="font-semibold text-ink">Kitchen</strong> membership
                for {activeRestaurant.name} is active and isolated under PostgreSQL Row Level
                Security. Real-time kitchen ticket queues and preparation status controls will
                connect to this workspace in Phase 4.
              </p>
            </div>
          </div>
        </section>
      ) : isWaiter ? (
        <section className="surface-card p-6 sm:p-7">
          <div className="flex items-start gap-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
              <BellRing className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="space-y-2">
              <h2 className="text-base font-bold text-ink">Floor service station ready</h2>
              <p className="text-sm leading-relaxed text-ink-secondary">
                Your verified <strong className="font-semibold text-ink">Waiter</strong> membership
                for {activeRestaurant.name} is active and isolated under PostgreSQL Row Level
                Security. Table service call queues and dining session assistance will connect here
                in Phase 4.
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section className="surface-card p-6 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 text-brand-hover" aria-hidden="true" />
              <h2 className="text-base font-bold text-ink">Workspace Readiness</h2>
            </div>
            <Badge tone="neutral">
              <Clock className="h-3 w-3" aria-hidden="true" />
              Phase 2.4 Foundation Active
            </Badge>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-ink-secondary">
            Your restaurant workspace shell, tenant-scoped API isolation, role-aware navigation,
            and staff invitation management are live and verified against SmartServe API. Future
            operational modules below are scheduled for Phase 3–5 and are intentionally not
            populated with placeholder metrics.
          </p>

          <div className="mt-4 flex flex-wrap gap-2.5">
            <Button as={Link} to={`/app/${activeRestaurant.id}/team`} size="sm">
              <Users className="h-4 w-4" aria-hidden="true" />
              <span>Manage Team &amp; Invitations</span>
            </Button>
          </div>

          <div className="mt-5 grid gap-3.5 sm:grid-cols-3">
            {UPCOMING_MODULES.map((mod) => {
              const Icon = mod.icon;
              return (
                <div
                  key={mod.name}
                  className="rounded-xl border border-line bg-canvas p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-canvas-surface text-ink-secondary">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="rounded-full border border-line bg-canvas-surface px-2 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
                      {mod.phase}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-ink">{mod.name}</h3>
                  <p className="text-xs leading-relaxed text-ink-secondary">{mod.description}</p>
                </div>
              );
            })}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-xs text-ink-secondary">
            <span className="font-mono">
              Membership ID: {activeMembership?.id ? activeMembership.id.slice(0, 8) : '—'}…
            </span>
            <Button as={Link} to="/workspaces" variant="secondary" size="sm">
              <Grid2X2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Switch or view all workspaces</span>
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
