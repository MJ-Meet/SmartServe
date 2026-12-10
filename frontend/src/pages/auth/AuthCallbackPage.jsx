import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { isSupabaseConfigured, supabase } from '../../services/supabaseClient';
import { sanitizeRedirectPath } from '../../utils/authValidation';

const ALLOWED_OTP_TYPES = new Set(['signup', 'recovery', 'email', 'invite', 'email_change']);

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const [callbackError, setCallbackError] = useState('');
  const [isRecoveryFlow, setIsRecoveryFlow] = useState(
    searchParams.get('type') === 'recovery' || searchParams.get('next') === '/reset-password'
  );

  useEffect(() => {
    let active = true;

    const processCallback = async () => {
      if (!isSupabaseConfigured || !supabase) {
        if (active) setCallbackError('Authentication service is not configured.');
        return;
      }

      const hashParams = new URLSearchParams(
        location.hash?.startsWith('#') ? location.hash.slice(1) : ''
      );

      const urlError = searchParams.get('error') || hashParams.get('error');
      const urlErrorCode = searchParams.get('error_code') || hashParams.get('error_code');
      const typeParam = searchParams.get('type') || hashParams.get('type') || '';
      const nextParam = searchParams.get('next');

      const recovery = typeParam === 'recovery' || nextParam === '/reset-password';
      if (active) setIsRecoveryFlow(recovery);

      if (urlError || urlErrorCode) {
        if (active) {
          setCallbackError(
            recovery
              ? 'This password recovery link is invalid or has expired. Please request a new reset email.'
              : 'This verification link is invalid or has expired. Please request a new confirmation email.'
          );
        }
        return;
      }

      try {
        const code = searchParams.get('code');
        const tokenHash = searchParams.get('token_hash');

        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (tokenHash && ALLOWED_OTP_TYPES.has(typeParam)) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: typeParam,
          });
          if (error) throw error;
        } else {
          // Wait briefly for detectSessionInUrl to parse any hash tokens
          const { data, error } = await supabase.auth.getSession();
          if (error) throw error;
          if (!data?.session) {
            throw new Error('No active verification session was found for this link.');
          }
        }

        if (!active) return;

        if (recovery) {
          navigate('/reset-password', { replace: true });
          return;
        }

        const safeDestination = sanitizeRedirectPath(nextParam, '/account');
        navigate(safeDestination, { replace: true });
      } catch {
        if (!active) return;
        setCallbackError(
          recovery
            ? 'This password recovery link is invalid or has expired. Please request a new reset email.'
            : 'We could not complete your verification link. It may have expired or already been used.'
        );
      }
    };

    processCallback();
    return () => {
      active = false;
    };
  }, [location.hash, navigate, searchParams]);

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
          <p className="text-sm font-medium text-ink-secondary">
            Verifying your link securely...
          </p>
        </div>
      )}
    </AuthLayout>
  );
}
