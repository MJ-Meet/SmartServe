import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { redeemAuthCallback } from '../../services/authService';
import { sanitizeRedirectPath } from '../../utils/authValidation';
import { readPendingInvitationToken } from '../../utils/invitationFlow';

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { markRecoverySessionVerified } = useAuth();

  const [callbackError, setCallbackError] = useState('');
  const [isRecoveryHint, setIsRecoveryHint] = useState(() => {
    const sp = new URLSearchParams(location.search);
    return sp.get('type') === 'recovery' || sp.get('next') === '/reset-password';
  });

  useEffect(() => {
    let active = true;
    const rawSearch = location.search;
    const rawHash = location.hash;

    // Immediately scrub sensitive auth codes/params from the browser URL bar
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

        // Trust strictly the SDK's PKCE verifier-bound redirectType === 'recovery'
        if (result.isRecovery) {
          setIsRecoveryHint(true);
          const bound = markRecoverySessionVerified(result.session);
          if (!bound) {
            setCallbackError(
              'Unable to bind password recovery to this session safely. Please request a new password reset link.'
            );
            return;
          }
          navigate('/reset-password', { replace: true });
          return;
        }

        // Non-recovery callback: forbid navigating to /reset-password even if URL was tampered.
        // If a pending staff invitation token was captured in this browser tab's sessionStorage,
        // continue cleanly to /invite without ever placing the token in URLs or emails.
        const defaultDestination = readPendingInvitationToken() ? '/invite' : '/account';
        const safeDestination = sanitizeRedirectPath(result.nextParam, defaultDestination, {
          allowResetPassword: false,
        });
        navigate(safeDestination, { replace: true });
      } catch (err) {
        if (!active) return;
        const recovery = Boolean(err?.isRecovery);
        setIsRecoveryHint(recovery);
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
            {isRecoveryHint ? (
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
