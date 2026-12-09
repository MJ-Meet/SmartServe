import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Menu, X, ArrowUpRight } from 'lucide-react';
import { BrandMark } from '../../assets/BrandMark';
import { Container } from '../common/Container';
import { Button } from '../common/Button';
import { StatusIndicator } from '../common/StatusIndicator';
import { useAppContext } from '../../context/AppContext';

const NAV_ITEMS = [
  { label: 'Interfaces', href: '/#interfaces' },
  { label: 'Workflow', href: '/#workflow' },
  { label: 'Architecture', href: '/#architecture' },
  { label: 'System Status', href: '/#system-status' },
];

export function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { health, loading, error } = useAppContext();

  const statusState = loading ? 'loading' : error ? 'offline' : 'online';
  const statusLabel = loading
    ? 'Checking API'
    : error
      ? 'API Offline'
      : `API Online · v${health?.version || '0.1.0'}`;

  return (
    <header className="sticky top-0 z-40 border-b border-line/80 bg-canvas/90 backdrop-blur-md">
      <Container>
        <div className="flex h-16 items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 focus-visible:rounded-lg">
            <BrandMark className="h-8 w-8" />
            <div className="flex flex-col">
              <span className="text-base font-bold tracking-tight text-ink leading-none">
                SmartServe
              </span>
              <span className="mt-0.5 text-[11px] font-medium text-ink-muted leading-none">
                Hospitality OS
              </span>
            </div>
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.label}
                href={item.href}
                className="rounded-lg px-3.5 py-2 text-sm font-medium text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="hidden items-center gap-3 md:flex">
            <a
              href="/#system-status"
              className="rounded-full border border-line bg-canvas-surface px-3 py-1.5 transition-colors hover:border-line-strong"
            >
              <StatusIndicator state={statusState} label={statusLabel} />
            </a>
            <Button as="a" href="/#interfaces" size="sm">
              Explore Platform
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>

          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-canvas-surface text-ink md:hidden"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-line py-4 md:hidden">
            <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-lg px-3 py-2.5 text-sm font-medium text-ink-secondary hover:bg-canvas-subtle hover:text-ink"
                >
                  {item.label}
                </a>
              ))}
            </nav>
            <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
              <StatusIndicator state={statusState} label={statusLabel} />
              <Button
                as="a"
                href="/#system-status"
                size="sm"
                onClick={() => setMobileMenuOpen(false)}
              >
                API Status
              </Button>
            </div>
          </div>
        )}
      </Container>
    </header>
  );
}
