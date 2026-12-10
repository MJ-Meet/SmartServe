import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, KeyRound, CheckCircle2, ArrowRight, LogOut } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { PasswordField } from '../../components/auth/PasswordField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { evaluatePassword, mapAuthError } from '../../utils/authValidation';

export function ResetPasswordPage() {
  const {
    initialized,
    isAuthenticated,
    isRecoverySession,
    updatePassword,
    abandonRecovery,
    supabaseConfigured,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [updated, setUpdated] = useState(false);

  const hasInvalidLinkFlag =
    searchParams.get('error') === 'invalid_link' || location.state?.invalidLink === true;

  // Strictly require a verified recovery session; ordinary authenticated sessions
  // do NOT qualify for password recovery.
  const isNormalSession = !hasInvalidLinkFlag && isAuthenticated && !isRecoverySession;
  const canResetPassword = !hasInvalidLinkFlag && isAuthenticated && isRecoverySession;

  const validate = () => {
    const errors = {};
    const pwdEval = evaluatePassword(newPassword);
    if (!pwdEval.isValid) {
      errors.newPassword = 'Password must meet all requirements listed below.';
    }
    if (!confirmPassword) {
      errors.confirmPassword = 'Please confirm your new password.';
    } else if (confirmPassword !== newPassword) {
      errors.confirmPassword = 'Passwords do not match.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError('');

    if (!validate()) return;

    setSubmitting(true);
    try {
      await updatePassword(newPassword);
      setUpdated(true);
    } catch (err) {
      setFormError(mapAuthError(err, 'reset'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAbandonRecovery = async () => {
    setFormError('');
    setCanceling(true);
    try {
      await abandonRecovery();
      navigate('/login', { replace: true });
    } catch (err) {
      setFormError(mapAuthError(err, 'generic'));
    } finally {
      setCanceling(false);
    }
  };

  return (
    <AuthLayout
      title={
        updated
          ? 'Password updated'
          : isNormalSession
            ? 'Password recovery requires an email link'
            : 'Choose a new password'
      }
      subtitle={
        updated
          ? 'Your SmartServe account password has been updated securely.'
          : isNormalSession
            ? 'You are already signed in with a standard session.'
            : 'Create a strong new password for your SmartServe account.'
      }
      footer={
        !isNormalSession && (
          <p>
            Need a fresh link?{' '}
            <Link
              to="/forgot-password"
              className="font-semibold text-brand-hover underline-offset-4 hover:underline"
            >
              Request password reset
            </Link>
          </p>
        )
      }
    >
      {!initialized ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center" role="status">
          <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
          <p className="text-sm text-ink-secondary">Validating recovery link...</p>
        </div>
      ) : updated ? (
        <div className="space-y-5">
          <AuthAlert tone="success" title="Password changed successfully">
            Your recovery flow is complete and your session is now active with your updated
            password.
          </AuthAlert>
          <Button as={Link} to="/account" size="lg" className="w-full">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            <span>Continue to account</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ) : isNormalSession ? (
        <div className="space-y-5">
          <AuthAlert tone="info" title="Recovery link required">
            Password recovery is available only after opening a verified password-reset email link.
            Standard authenticated password changes will be provided in account security settings.
          </AuthAlert>
          <Button as={Link} to="/account" size="lg" className="w-full">
            <span>Return to account</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ) : !canResetPassword ? (
        <div className="space-y-5">
          <AuthAlert tone="error" title="Invalid or expired recovery link">
            This password recovery link is invalid, has already been used, or has expired. Request a
            new recovery email to continue.
          </AuthAlert>
          <Button as={Link} to="/forgot-password" size="lg" className="w-full">
            <span>Request new reset link</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {!supabaseConfigured && (
            <AuthAlert tone="warning" title="Supabase Auth not configured">
              Configure Supabase environment variables to update your password.
            </AuthAlert>
          )}

          {formError && <AuthAlert tone="error">{formError}</AuthAlert>}

          <PasswordField
            id="reset-new-password"
            label="New password"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (fieldErrors.newPassword) setFieldErrors((prev) => ({ ...prev, newPassword: '' }));
            }}
            placeholder="Enter a new password"
            autoComplete="new-password"
            disabled={submitting || canceling || !supabaseConfigured}
            required
            showRequirements
            error={fieldErrors.newPassword}
          />

          <PasswordField
            id="reset-confirm-password"
            label="Confirm new password"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (fieldErrors.confirmPassword) {
                setFieldErrors((prev) => ({ ...prev, confirmPassword: '' }));
              }
            }}
            placeholder="Re-enter your new password"
            autoComplete="new-password"
            disabled={submitting || canceling || !supabaseConfigured}
            required
            error={fieldErrors.confirmPassword}
          />

          <div className="space-y-2.5">
            <Button
              type="submit"
              size="lg"
              disabled={submitting || canceling || !supabaseConfigured}
              className="w-full"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Updating password...</span>
                </>
              ) : (
                <>
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>Update password</span>
                </>
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={submitting || canceling}
              onClick={handleAbandonRecovery}
              className="w-full"
            >
              {canceling ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Canceling recovery...</span>
                </>
              ) : (
                <>
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Cancel recovery &amp; sign out</span>
                </>
              )}
            </Button>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
