import { Link } from 'react-router-dom';
import { BrandMark } from '../../assets/BrandMark';
import { Container } from '../common/Container';

const PLATFORM_LINKS = [
  { label: 'Customer QR Dining', href: '/#interfaces' },
  { label: 'Owner Operations', href: '/#interfaces' },
  { label: 'Kitchen Display', href: '/#interfaces' },
  { label: 'Waiter Service Console', href: '/#interfaces' },
];

const FOUNDATION_LINKS = [
  { label: 'System Architecture', href: '/#architecture' },
  { label: 'Multi-Restaurant Tenancy', href: '/#architecture' },
  { label: 'Live Health Diagnostics', href: '/#system-status' },
];

export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-line bg-canvas-surface">
      <Container className="py-12 lg:py-14">
        <div className="grid gap-10 md:grid-cols-12">
          <div className="md:col-span-5">
            <Link to="/" className="inline-flex items-center gap-2.5">
              <BrandMark className="h-8 w-8" />
              <span className="text-base font-bold tracking-tight text-ink">SmartServe</span>
            </Link>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-ink-secondary">
              A modern QR restaurant ordering and floor operations platform connecting diners,
              kitchen teams, waiters, and multi-venue owners in real time.
            </p>
            <p className="mt-4 font-mono text-xs text-ink-muted">
              Supabase PostgreSQL · Express + Socket.IO Architecture
            </p>
          </div>

          <div className="md:col-span-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Role Workspaces
            </h3>
            <ul className="mt-4 space-y-2.5">
              {PLATFORM_LINKS.map((item) => (
                <li key={item.label}>
                  <a
                    href={item.href}
                    className="text-sm text-ink-secondary transition-colors hover:text-ink"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="md:col-span-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Platform Foundation
            </h3>
            <ul className="mt-4 space-y-2.5">
              {FOUNDATION_LINKS.map((item) => (
                <li key={item.label}>
                  <a
                    href={item.href}
                    className="text-sm text-ink-secondary transition-colors hover:text-ink"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-3 border-t border-line pt-6 text-xs text-ink-muted sm:flex-row sm:items-center sm:justify-between">
          <p>&copy; {year} SmartServe. Built for cafés and multi-location restaurants.</p>
          <p className="font-mono">GET /api/health · Multi-Tenant Ready</p>
        </div>
      </Container>
    </footer>
  );
}
