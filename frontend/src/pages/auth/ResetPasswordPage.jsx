import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Loader2, KeyRound, CheckCircle2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { PasswordField } from '../../components/auth/PasswordField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { evaluatePassword, mapAuthError } from '../../utils/authValidation';

export function ResetPasswordPage() {
  const { initialized, isAuthenticated, isRecoverySession, updatePassword, supabaseConfigured } =
    useAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [updated, setUpdated] = useState(false);

  const hasInvalidLinkFlag =
    searchParams.get('error') === 'invalid_link' || location.state?.invalidLink === true;

  const canResetPassword = !hasInvalidLinkFlag && (isRecoverySession || isAuthenticated);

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

  return (
    <AuthLayout
      title={updated ? 'Password updated' : 'Choose a new password'}
      subtitle={
        updated
          ? 'Your SmartServe account password has been updated securely.'
          : 'Create a strong new password for your SmartServe account.'
      }
      footer={
        <p>
          Need a fresh link?{' '}
          <Link
            to="/forgot-password"
            className="font-semibold text-brand-hover underline-offset-4 hover:underline"
          >
            Request password reset
          </Link>
        </p>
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
            You can now continue with your updated credentials.
          </AuthAlert>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button as={Link} to="/account" size="lg" className="w-full">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>Continue to account</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : !canResetPassword ? (
        <div className="space-y-5">
          <AuthAlert tone="error" title="Invalid or expired recovery link">
            This password recovery link is invalid, has already been used, or has expired. Request a
            new recovery email to continue.
          </AuthAlert>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button as={Link} to="/forgot-password" size="lg" className="w-full">
              <span>Request new reset link</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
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
            disabled={submitting || !supabaseConfigured}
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
            disabled={submitting || !supabaseConfigured}
            required
            error={fieldErrors.confirmPassword}
          />

          <Button
            type="submit"
            size="lg"
            disabled={submitting || !supabaseConfigured}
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
        </form>
      )}
    </AuthLayout>
  );
}
