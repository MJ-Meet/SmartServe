import { useCallback } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppProvider, useAppContext } from './context/AppContext';
import { AuthProvider } from './context/AuthContext';
import { GuestOnlyRoute, OnboardingEligibleRoute, ProtectedRoute } from './components/auth/RouteGuards';
import { MainLayout } from './layouts/MainLayout';
import { HomePage } from './pages/HomePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AccountPage } from './pages/AccountPage';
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
  const { setActiveRestaurant } = useAppContext();
  const handleIdentityChange = useCallback(() => {
    setActiveRestaurant(null);
    clearPendingOnboardingState();
  }, [setActiveRestaurant]);

  return <AuthProvider onIdentityChange={handleIdentityChange}>{children}</AuthProvider>;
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

            {/* Standard layout routes */}
            <Route element={<MainLayout />}>
              <Route path="/" element={<HomePage />} />

              <Route element={<ProtectedRoute />}>
                <Route path="/account" element={<AccountPage />} />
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
