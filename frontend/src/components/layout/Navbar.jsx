import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Menu, X, ArrowUpRight, UserCircle2, LogOut, Grid2X2 } from 'lucide-react';
import { BrandMark } from '../../assets/BrandMark';
import { Container } from '../common/Container';
import { Button } from '../common/Button';
import { StatusIndicator } from '../common/StatusIndicator';
import { useAppContext } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';

const NAV_ITEMS = [
  { label: 'Interfaces', href: '/#interfaces' },
  { label: 'Workflow', href: '/#workflow' },
  { label: 'Architecture', href: '/#architecture' },
  { label: 'System Status', href: '/#system-status' },
];

export function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { health, loading, error } = useAppContext();
  const { initialized, isAuthenticated, signOut } = useAuth();
  const navigate = useNavigate();

  const statusState = loading ? 'loading' : error ? 'offline' : 'online';
  const statusLabel = loading
    ? 'Checking API'
    : error
      ? 'API Offline'
      : `API Online · v${health?.version || '0.1.0'}`;

  const handleSignOut = async () => {
    setMobileMenuOpen(false);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch {
      // AuthContext retains active session when sign-out fails; no false redirect
    }
  };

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

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 lg:flex">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.label}
                href={item.href}
                className="whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="hidden shrink-0 items-center gap-2 lg:flex">
            <a
              href="/#system-status"
              className="whitespace-nowrap rounded-full border border-line bg-canvas-surface px-3 py-1.5 transition-colors hover:border-line-strong"
            >
              <StatusIndicator state={statusState} label={statusLabel} />
            </a>
            {initialized && isAuthenticated ? (
              <>
                <Button as={Link} to="/workspaces" variant="secondary" size="sm">
                  <Grid2X2 className="h-4 w-4" aria-hidden="true" />
                  Workspaces
                </Button>
                <Button as={Link} to="/account" variant="ghost" size="sm">
                  <UserCircle2 className="h-4 w-4" aria-hidden="true" />
                  Account
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={handleSignOut}>
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  Sign out
                </Button>
              </>
            ) : (
              <>
                <Button as={Link} to="/login" variant="ghost" size="sm">
                  Sign in
                </Button>
                <Button as={Link} to="/register" size="sm">
                  Get Started
                  <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </>
            )}
          </div>

          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-canvas-surface text-ink lg:hidden"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-line py-4 lg:hidden">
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
            <div className="mt-4 space-y-3 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <StatusIndicator state={statusState} label={statusLabel} />
                <a
                  href="/#system-status"
                  onClick={() => setMobileMenuOpen(false)}
                  className="text-xs font-semibold text-brand-hover hover:underline"
                >
                  API Status
                </a>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                {initialized && isAuthenticated ? (
                  <>
                    <Button
                      as={Link}
                      to="/workspaces"
                      variant="secondary"
                      size="sm"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      Workspaces
                    </Button>
                    <Button
                      as={Link}
                      to="/account"
                      variant="secondary"
                      size="sm"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      Account
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="col-span-2"
                      onClick={handleSignOut}
                    >
                      Sign out
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      as={Link}
                      to="/login"
                      variant="secondary"
                      size="sm"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      Sign in
                    </Button>
                    <Button
                      as={Link}
                      to="/register"
                      size="sm"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      Get Started
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </Container>
    </header>
  );
}
