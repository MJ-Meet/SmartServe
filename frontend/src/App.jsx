import { useCallback } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { AppProvider, useAppContext } from './context/AppContext';
import { AuthProvider } from './context/AuthContext';
import { GuestOnlyRoute, OnboardingEligibleRoute, ProtectedRoute } from './components/auth/RouteGuards';
import { MainLayout } from './layouts/MainLayout';
import { WorkspaceLayout } from './layouts/WorkspaceLayout';
import { HomePage } from './pages/HomePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AccountPage } from './pages/AccountPage';
import { WorkspacesPage } from './pages/WorkspacesPage';
import { WorkspaceOverviewPage } from './pages/WorkspaceOverviewPage';
import { TeamPage } from './pages/TeamPage';
import { AcceptInvitePage } from './pages/AcceptInvitePage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OnboardingSuccessPage } from './pages/OnboardingSuccessPage';
import { clearPendingOnboardingState } from './utils/onboardingValidation';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { AuthCallbackPage } from './pages/auth/AuthCallbackPage';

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

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AuthWithTenantCleanup>
          <Routes>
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

            {/* Protected Workspace Shell routes */}
            <Route element={<ProtectedRoute />}>
              <Route path="/app/:restaurantId" element={<WorkspaceLayout />}>
                <Route index element={<WorkspaceIndexRedirect />} />
                <Route path="overview" element={<WorkspaceOverviewPage />} />
                <Route path="team" element={<TeamPage />} />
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
          </Routes>
        </AuthWithTenantCleanup>
      </AppProvider>
    </BrowserRouter>
  );
}
