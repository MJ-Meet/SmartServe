import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { redeemAuthCallback } from '../../services/authService';
import { sanitizeRedirectPath } from '../../utils/authValidation';

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { markRecoverySessionVerified } = useAuth();

  const [callbackError, setCallbackError] = useState('');
  const [isRecoveryFlow, setIsRecoveryFlow] = useState(() => {
    const sp = new URLSearchParams(location.search);
    const hp = new URLSearchParams(location.hash?.startsWith('#') ? location.hash.slice(1) : '');
    return (
      sp.get('type') === 'recovery' ||
      hp.get('type') === 'recovery' ||
      sp.get('next') === '/reset-password'
    );
  });

  useEffect(() => {
    let active = true;
    const rawSearch = location.search;
    const rawHash = location.hash;

    // Immediately scrub sensitive auth tokens/codes from the browser URL bar
    if (
      typeof window !== 'undefined' &&
      window.history?.replaceState &&
      (window.location.search || window.location.hash)
    ) {
      window.history.replaceState({}, document.title, '/auth/callback');
    }

    const processCallback = async () => {
      try {
        const result = await redeemAuthCallback({ search: rawSearch, hash: rawHash });
        if (!active) return;

        if (result.isRecovery) {
          setIsRecoveryFlow(true);
          markRecoverySessionVerified(result.user?.id || result.session?.user?.id);
          navigate('/reset-password', { replace: true });
          return;
        }

        const safeDestination = sanitizeRedirectPath(result.nextParam, '/account');
        navigate(safeDestination, { replace: true });
      } catch (err) {
        if (!active) return;
        const recovery = Boolean(err?.isRecovery);
        setIsRecoveryFlow(recovery);
        setCallbackError(
          recovery
            ? 'This password recovery link is invalid, already used, or has expired. Please request a new reset email.'
            : 'We could not verify this confirmation link. It may be invalid, expired, or already used.'
        );
      }
    };

    processCallback();
    return () => {
      active = false;
    };
  }, [location.hash, location.search, markRecoverySessionVerified, navigate]);

  return (
    <AuthLayout
      title={callbackError ? 'Link could not be verified' : 'Completing authentication'}
      subtitle={
        callbackError
          ? 'For your security, email confirmation and recovery links expire after a single use.'
          : 'Please wait while SmartServe verifies your authentication link.'
      }
    >
      {callbackError ? (
        <div className="space-y-5">
          <AuthAlert tone="error" title="Verification failed">
            {callbackError}
          </AuthAlert>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            {isRecoveryFlow ? (
              <Button as={Link} to="/forgot-password" size="lg" className="w-full">
                <span>Request new reset link</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : (
              <Button as={Link} to="/verify-email?error=expired" size="lg" className="w-full">
                <span>Resend verification email</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </div>
          <p className="text-center text-sm text-ink-secondary">
            <Link
              to="/login"
              className="font-semibold text-brand-hover underline-offset-4 hover:underline"
            >
              Return to sign in
            </Link>
          </p>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 py-8 text-center" role="status">
          <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-secondary">Verifying your link securely...</p>
        </div>
      )}
    </AuthLayout>
  );
}
