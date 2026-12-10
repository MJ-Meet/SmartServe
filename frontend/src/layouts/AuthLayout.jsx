import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck, Building2, KeyRound } from 'lucide-react';
import { BrandMark } from '../assets/BrandMark';

const TRUST_POINTS = [
  {
    icon: Building2,
    title: 'Multi-restaurant ready',
    description: 'Manage one venue or an entire hospitality group under isolated tenant workspaces.',
  },
  {
    icon: ShieldCheck,
    title: 'Database-enforced security',
    description: 'Every request is verified by Supabase Auth and PostgreSQL Row Level Security.',
  },
  {
    icon: KeyRound,
    title: 'Role-scoped operations',
    description: 'Distinct permissions for owners, managers, kitchen teams, and floor staff.',
  },
];

export function AuthLayout({
  eyebrow = 'SmartServe Hospitality OS',
  title,
  subtitle,
  children,
  footer,
}) {
  return (
    <div className="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-12">
      {/* Left editorial brand panel (desktop only — mobile/tablet prioritize the form) */}
      <aside
        aria-label="SmartServe overview"
        className="relative hidden flex-col justify-between overflow-hidden bg-ink px-12 py-12 text-canvas lg:col-span-5 lg:flex xl:px-14"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #FAF8F5 1px, transparent 1px), linear-gradient(to bottom, #FAF8F5 1px, transparent 1px)',
            backgroundSize: '44px 44px',
          }}
        />

        <div className="relative z-10">
          <Link
            to="/"
            className="inline-flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            <BrandMark className="h-9 w-9" />
            <div className="flex flex-col">
              <span className="text-lg font-bold tracking-tight text-canvas leading-none">
                SmartServe
              </span>
              <span className="mt-1 text-xs font-medium text-[#C7BEB4] leading-none">
                Hospitality OS
              </span>
            </div>
          </Link>
        </div>

        <div className="relative z-10 my-auto py-12">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E69A7B]">
            {eyebrow}
          </p>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-canvas xl:text-[2.15rem] xl:leading-[1.16]">
            Calm, dependable operations from{' '}
            <span className="font-serif font-medium italic text-[#F3B093]">
              table to kitchen pass.
            </span>
          </h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-[#C7BEB4]">
            Sign in to access your SmartServe hospitality identity, verify your account, and prepare
            your restaurant workspace.
          </p>

          <ul className="mt-10 space-y-5">
            {TRUST_POINTS.map(({ icon: Icon, title: itemTitle, description }) => (
              <li key={itemTitle} className="flex items-start gap-3.5">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-[#F3B093]">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-canvas">{itemTitle}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[#C7BEB4]">{description}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative z-10 border-t border-white/10 pt-6 text-xs text-[#C7BEB4]">
          Protected by Supabase Auth &amp; PostgreSQL Row Level Security.
        </div>
      </aside>

      {/* Right form column */}
      <div className="flex min-h-screen min-w-0 flex-col lg:col-span-7">
        <header className="flex items-center justify-between px-4 py-5 sm:px-8 lg:px-12">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 rounded-lg lg:hidden"
            aria-label="SmartServe Home"
          >
            <BrandMark className="h-8 w-8" />
            <span className="text-base font-bold tracking-tight text-ink">SmartServe</span>
          </Link>

          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink lg:ml-auto"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Home</span>
          </Link>
        </header>

        <main className="flex flex-1 items-center justify-center px-4 pb-12 pt-4 sm:px-8 lg:px-12">
          <div className="w-full max-w-[440px]">
            <div className="mb-7">
              <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-[1.75rem]">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{subtitle}</p>
              )}
            </div>

            <div className="surface-card p-6 sm:p-8">{children}</div>

            {footer && <div className="mt-6 text-center text-sm text-ink-secondary">{footer}</div>}
          </div>
        </main>
      </div>
    </div>
  );
}
