import { Suspense, lazy, useCallback } from 'react';
import {
  Navigate,
  Outlet,
  Route,
  RouterProvider,
  createBrowserRouter,
  createRoutesFromElements,
  useParams,
} from 'react-router-dom';
import { AppProvider, useAppContext } from './context/AppContext';
import { AuthProvider } from './context/AuthContext';
import { GuestOnlyRoute, OnboardingEligibleRoute, ProtectedRoute } from './components/auth/RouteGuards';
import { RouteChunkBoundary, RouteLoadingFallback } from './components/common/RouteChunkBoundary';
import { MainLayout } from './layouts/MainLayout';
import { HomePage } from './pages/HomePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { clearPendingOnboardingState } from './utils/onboardingValidation';

// Route-level code splitting (Phase 3 Performance Optimization)
// Keeps HomePage + Auth/App providers lightweight on initial public entry while
// splitting auth, onboarding, workspace shell, overview, team, settings, and invite chunks.
const WorkspaceLayout = lazy(() =>
  import('./layouts/WorkspaceLayout').then((m) => ({ default: m.WorkspaceLayout }))
);
const LoginPage = lazy(() => import('./pages/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() =>
  import('./pages/auth/RegisterPage').then((m) => ({ default: m.RegisterPage }))
);
const VerifyEmailPage = lazy(() =>
  import('./pages/auth/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage }))
);
const ForgotPasswordPage = lazy(() =>
  import('./pages/auth/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import('./pages/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);
const AuthCallbackPage = lazy(() =>
  import('./pages/auth/AuthCallbackPage').then((m) => ({ default: m.AuthCallbackPage }))
);

const AccountPage = lazy(() => import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })));
const WorkspacesPage = lazy(() =>
  import('./pages/WorkspacesPage').then((m) => ({ default: m.WorkspacesPage }))
);
const OnboardingPage = lazy(() =>
  import('./pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage }))
);
const OnboardingSuccessPage = lazy(() =>
  import('./pages/OnboardingSuccessPage').then((m) => ({ default: m.OnboardingSuccessPage }))
);
const AcceptInvitePage = lazy(() =>
  import('./pages/AcceptInvitePage').then((m) => ({ default: m.AcceptInvitePage }))
);

const WorkspaceOverviewPage = lazy(() =>
  import('./pages/WorkspaceOverviewPage').then((m) => ({ default: m.WorkspaceOverviewPage }))
);
const TeamPage = lazy(() => import('./pages/TeamPage').then((m) => ({ default: m.TeamPage })));
const RestaurantSettingsPage = lazy(() =>
  import('./pages/RestaurantSettingsPage').then((m) => ({ default: m.RestaurantSettingsPage }))
);
const MenuManagementPage = lazy(() =>
  import('./pages/MenuManagementPage').then((m) => ({ default: m.MenuManagementPage }))
);
const MenuPreviewPage = lazy(() =>
  import('./pages/MenuPreviewPage').then((m) => ({ default: m.MenuPreviewPage }))
);
const TablesQrPage = lazy(() =>
  import('./pages/TablesQrPage').then((m) => ({ default: m.TablesQrPage }))
);
const KitchenDisplayPage = lazy(() =>
  import('./pages/KitchenDisplayPage').then((m) => ({ default: m.KitchenDisplayPage }))
);
const WaiterRequestsPage = lazy(() =>
  import('./pages/WaiterRequestsPage').then((m) => ({ default: m.WaiterRequestsPage }))
);
const GuestQrPage = lazy(() =>
  import('./pages/GuestQrPage').then((m) => ({ default: m.GuestQrPage }))
);
const AnalyticsDashboardPage = lazy(() =>
  import('./pages/AnalyticsDashboardPage').then((m) => ({ default: m.AnalyticsDashboardPage }))
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const BillingPage = lazy(() =>
  import('./pages/BillingPage').then((m) => ({ default: m.BillingPage }))
);
const InventoryPage = lazy(() =>
  import('./pages/InventoryPage').then((m) => ({ default: m.InventoryPage }))
);
const ReviewsPage = lazy(() =>
  import('./pages/ReviewsPage').then((m) => ({ default: m.ReviewsPage }))
);

function AuthWithTenantCleanup({ children }) {
  const { clearWorkspace } = useAppContext();
  const handleIdentityChange = useCallback(
    (meta = {}) => {
      // Always invalidate verified workspace state on identity change, logout, OR
      // same-account session replacement (S1 -> S2).
      clearWorkspace();

      // Preserve unresolved account-scoped onboarding recovery metadata across
      // same-account session replacement and initial session hydration; purge it
      // on logout or when switching away from a previous user.
      if (meta.identityChanged !== false) {
        if (meta.prevUserId) {
          clearPendingOnboardingState(meta.prevUserId);
        } else if (meta.reason === 'signed_out') {
          clearPendingOnboardingState();
        }
      }
    },
    [clearWorkspace]
  );

  return <AuthProvider onIdentityChange={handleIdentityChange}>{children}</AuthProvider>;
}

function WorkspaceIndexRedirect() {
  const { restaurantId } = useParams();
  return <Navigate to={`/app/${restaurantId}/overview`} replace />;
}

function RootApplicationShell() {
  return (
    <AppProvider>
      <AuthWithTenantCleanup>
        <RouteChunkBoundary>
          <Suspense fallback={<RouteLoadingFallback />}>
            <Outlet />
          </Suspense>
        </RouteChunkBoundary>
      </AuthWithTenantCleanup>
    </AppProvider>
  );
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RootApplicationShell />}>
      {/* Guest-only authentication routes */}
      <Route element={<GuestOnlyRoute />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      </Route>

      {/* Verification, callback & password recovery routes */}
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />

      {/* Public Guest QR Table Ordering & Service Requests */}
      <Route path="/q/:qrToken" element={<GuestQrPage />} />

      {/* Protected Workspace Shell routes */}
      <Route element={<ProtectedRoute />}>
        <Route path="/app/:restaurantId" element={<WorkspaceLayout />}>
          <Route index element={<WorkspaceIndexRedirect />} />
          <Route path="overview" element={<WorkspaceOverviewPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="menu" element={<MenuManagementPage />} />
          <Route path="menu/preview" element={<MenuPreviewPage />} />
          <Route path="tables" element={<TablesQrPage />} />
          <Route path="orders" element={<KitchenDisplayPage />} />
          <Route path="kitchen" element={<KitchenDisplayPage />} />
          <Route path="waiter" element={<WaiterRequestsPage />} />
          <Route path="billing" element={<BillingPage />} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="reviews" element={<ReviewsPage />} />
          <Route path="analytics" element={<AnalyticsDashboardPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<RestaurantSettingsPage />} />
        </Route>
      </Route>

      {/* Standard layout routes */}
      <Route element={<MainLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/invite" element={<AcceptInvitePage />} />
        <Route path="/invite/:token" element={<AcceptInvitePage />} />

        <Route element={<ProtectedRoute />}>
          <Route path="/account" element={<AccountPage />} />
          <Route path="/workspaces" element={<WorkspacesPage />} />
          <Route path="/onboarding/success" element={<OnboardingSuccessPage />} />
        </Route>

        <Route element={<OnboardingEligibleRoute />}>
          <Route path="/onboarding" element={<OnboardingPage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Route>
  )
);

export default function App() {
  return <RouterProvider router={router} />;
}
