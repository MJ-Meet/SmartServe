import { useContext, useEffect } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';

const SECURITY_BYPASS_PATHS = ['/login', '/register', '/auth/callback', '/verify-email', '/reset-password'];

const isSecurityBypassPath = (pathname = '') =>
  SECURITY_BYPASS_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

function useDataRouterBlocker(shouldBlock) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!shouldBlock) return false;
    if (isSecurityBypassPath(nextLocation?.pathname)) return false;
    // Allow staying on the same pathname with only query/tab changes (e.g., ?section=preferences)
    if (currentLocation?.pathname === nextLocation?.pathname) return false;
    return true;
  });

  // Never trap mandatory security transitions (logout, session replacement, revocation, role downgrade)
  // if `shouldBlock` transitions to false while a confirmation dialog is open.
  useEffect(() => {
    if (!shouldBlock && blocker.state === 'blocked') {
      blocker.proceed();
    }
  }, [shouldBlock, blocker]);

  return {
    ...blocker,
    isDataRouter: true,
  };
}

/**
 * Router-compatible navigation blocker hook.
 *
 * - Inside a React Router Data Router (`createBrowserRouter` in `App.jsx` or
 *   `createMemoryRouter` in tests), uses `useBlocker` to protect Sidebar links,
 *   Breadcrumb links, WorkspaceSwitcher, Browser Back/Forward, and programmatic
 *   `navigate()` calls.
 * - Outside a Data Router (legacy `<MemoryRouter>` unit harnesses), degrades
 *   safely without throwing so existing tests continue working untouched.
 */
export function useNavigationBlocker(shouldBlock) {
  const dataRouterCtx = useContext(UNSAFE_DataRouterContext);

  if (dataRouterCtx) {
    // `dataRouterCtx` is invariant for the lifetime of a mounted router tree,
    // so hook call order never changes within a mount.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useDataRouterBlocker(shouldBlock);
  }

  return {
    state: 'unblocked',
    location: undefined,
    proceed: () => {},
    reset: () => {},
    isDataRouter: false,
  };
}
