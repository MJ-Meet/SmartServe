import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { MailCheck, Loader2, RefreshCw, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { mapAuthError, validateEmail } from '../../utils/authValidation';

const RESEND_COOLDOWN_SECONDS = 60;

export function VerifyEmailPage() {
  const { isAuthenticated, user, resendVerification, supabaseConfigured } = useAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const initialEmail = location.state?.email || user?.email || '';
  const linkError = location.state?.error || searchParams.get('error') || '';

  const [email, setEmail] = useState(initialEmail);
  const [emailError, setEmailError] = useState('');
  const [cooldown, setCooldown] = useState(location.state?.justRegistered ? RESEND_COOLDOWN_SECONDS : 0);
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [formError, setFormError] = useState(
    linkError === 'expired'
      ? 'This confirmation link is invalid or has expired. Enter your email below to request a new one.'
      : ''
  );

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const handleResend = async (e) => {
    e.preventDefault();
    setFormError('');
    setStatusMessage('');

    const err = validateEmail(email);
    if (err) {
      setEmailError(err);
      return;
    }

    setSubmitting(true);
    try {
      await resendVerification(email);
      setStatusMessage(
        'If an unconfirmed account exists for this address, a fresh verification email has been sent.'
      );
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (resendErr) {
      setFormError(mapAuthError(resendErr, 'verify'));
    } finally {
      setSubmitting(false);
    }
  };

  const isConfirmedSession = Boolean(isAuthenticated && user?.email_confirmed_at);

  return (
    <AuthLayout
      title={isConfirmedSession ? 'Email verified' : 'Check your inbox'}
      subtitle={
        isConfirmedSession
          ? 'Your email address has been confirmed and your SmartServe session is active.'
          : 'Confirm your email address using the verification link we sent before continuing.'
      }
      footer={
        <p>
          Already confirmed your email?{' '}
          <Link
            to="/login"
            className="font-semibold text-brand-hover underline-offset-4 hover:underline"
          >
            Return to sign in
          </Link>
        </p>
      }
    >
      {isConfirmedSession ? (
        <div className="space-y-5">
          <AuthAlert tone="success" title="Verification complete">
            Signed in as <strong className="font-semibold">{user.email}</strong>.
          </AuthAlert>
          <Button as={Link} to="/account" size="lg" className="w-full">
            <span>Continue to account</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex items-start gap-3.5 rounded-xl border border-line bg-canvas p-4">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-hover">
              <MailCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 text-sm leading-relaxed text-ink-secondary">
              <p className="font-semibold text-ink">Verification link required</p>
              <p className="mt-1">
                If this address can be registered{email ? ` (${email})` : ''}, we have sent a
                confirmation email. Open the link in your inbox to activate your account, or sign in
                if you already have a confirmed account.
              </p>
            </div>
          </div>

          {formError && <AuthAlert tone="error">{formError}</AuthAlert>}
          {statusMessage && <AuthAlert tone="success">{statusMessage}</AuthAlert>}

          <form onSubmit={handleResend} noValidate className="space-y-4">
            <FormField
              id="verify-email"
              label="Email address"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailError) setEmailError('');
              }}
              placeholder="owner@restaurant.com"
              autoComplete="email"
              disabled={submitting || !supabaseConfigured}
              required
              error={emailError}
            />

            <Button
              type="submit"
              variant="secondary"
              size="lg"
              disabled={submitting || cooldown > 0 || !supabaseConfigured}
              className="w-full"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Sending verification email...</span>
                </>
              ) : cooldown > 0 ? (
                <>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Resend available in {cooldown}s</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Resend verification email</span>
                </>
              )}
            </Button>
          </form>
        </div>
      )}
    </AuthLayout>
  );
}
