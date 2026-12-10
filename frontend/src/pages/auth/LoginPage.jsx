import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { PasswordField } from '../../components/auth/PasswordField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { mapAuthError, sanitizeRedirectPath, validateEmail } from '../../utils/authValidation';

export function LoginPage() {
  const { signIn, supabaseConfigured, authNotice, clearAuthNotice } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState(location.state?.email || '');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [unconfirmedEmail, setUnconfirmedEmail] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const infoMessage = location.state?.message || authNotice || '';
  const redirectTarget = sanitizeRedirectPath(searchParams.get('next'), '/account');

  const validate = () => {
    const errors = {};
    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;
    if (!password) errors.password = 'Password is required.';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError('');
    setUnconfirmedEmail(false);
    clearAuthNotice();

    if (!validate()) return;

    setSubmitting(true);
    try {
      await signIn({ email, password });
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('email not confirmed') || err?.code === 'email_not_confirmed') {
        setUnconfirmedEmail(true);
      }
      setFormError(mapAuthError(err, 'login'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Sign in to SmartServe"
      subtitle="Enter your account credentials to continue to your hospitality workspace."
      footer={
        <p>
          New to SmartServe?{' '}
          <Link
            to="/register"
            className="font-semibold text-brand-hover underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
        </p>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {!supabaseConfigured && (
          <AuthAlert tone="warning" title="Supabase Auth not configured">
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to
            enable sign-in.
          </AuthAlert>
        )}

        {infoMessage && <AuthAlert tone="success">{infoMessage}</AuthAlert>}

        {formError && (
          <AuthAlert tone="error">
            <p>{formError}</p>
            {unconfirmedEmail && (
              <p className="mt-1.5">
                <Link
                  to="/verify-email"
                  state={{ email: email.trim().toLowerCase() }}
                  className="font-semibold underline underline-offset-2"
                >
                  Resend verification email
                </Link>
              </p>
            )}
          </AuthAlert>
        )}

        <FormField
          id="login-email"
          label="Email address"
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: '' }));
          }}
          onBlur={() => {
            if (email) {
              setFieldErrors((prev) => ({ ...prev, email: validateEmail(email) || '' }));
            }
          }}
          placeholder="owner@restaurant.com"
          autoComplete="email"
          disabled={submitting || !supabaseConfigured}
          required
          error={fieldErrors.email}
        />

        <PasswordField
          id="login-password"
          label="Password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: '' }));
          }}
          autoComplete="current-password"
          disabled={submitting || !supabaseConfigured}
          required
          error={fieldErrors.password}
          rightLabel={
            <Link
              to="/forgot-password"
              className="text-xs font-semibold text-brand-hover underline-offset-4 hover:underline"
            >
              Forgot password?
            </Link>
          }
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
              <span>Signing in...</span>
            </>
          ) : (
            <>
              <span>Sign in</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
