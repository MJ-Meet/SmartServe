import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { PasswordField } from '../../components/auth/PasswordField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import {
  evaluatePassword,
  mapAuthError,
  sanitizeRedirectPath,
  validateEmail,
  validateFullName,
} from '../../utils/authValidation';

export function RegisterPage() {
  const { signUp, supabaseConfigured } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('next'), '/account');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const validate = () => {
    const errors = {};
    const nameErr = validateFullName(fullName);
    if (nameErr) errors.fullName = nameErr;

    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;

    const pwdEval = evaluatePassword(password);
    if (!pwdEval.isValid) {
      errors.password = 'Password must meet all requirements listed below.';
    }

    if (!confirmPassword) {
      errors.confirmPassword = 'Please confirm your password.';
    } else if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    if (!acceptedTerms) {
      errors.terms = 'You must accept the Terms of Service and Privacy Policy to continue.';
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
      const normalizedEmail = email.trim().toLowerCase();
      const result = await signUp({ fullName, email: normalizedEmail, password });

      if (result.needsEmailConfirmation) {
        navigate('/verify-email', {
          replace: true,
          state: { email: normalizedEmail, justRegistered: true },
        });
        return;
      }

      // Immediate session (e.g., local environments with email confirmation disabled)
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      setFormError(mapAuthError(err, 'register'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Create your SmartServe account"
      subtitle="Register your hospitality account first. Restaurant setup and staff invitations follow once your email is verified."
      footer={
        <p>
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-semibold text-brand-hover underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {!supabaseConfigured && (
          <AuthAlert tone="warning" title="Supabase Auth not configured">
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to
            enable registration.
          </AuthAlert>
        )}

        {formError && <AuthAlert tone="error">{formError}</AuthAlert>}

        <FormField
          id="register-full-name"
          label="Full name"
          type="text"
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
            if (fieldErrors.fullName) setFieldErrors((prev) => ({ ...prev, fullName: '' }));
          }}
          onBlur={() => {
            if (fullName) {
              setFieldErrors((prev) => ({ ...prev, fullName: validateFullName(fullName) || '' }));
            }
          }}
          placeholder="Aarav Mehta"
          autoComplete="name"
          disabled={submitting || !supabaseConfigured}
          required
          error={fieldErrors.fullName}
        />

        <FormField
          id="register-email"
          label="Work email address"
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
          id="register-password"
          label="Password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: '' }));
          }}
          placeholder="Create a strong password"
          autoComplete="new-password"
          disabled={submitting || !supabaseConfigured}
          required
          showRequirements
          error={fieldErrors.password}
        />

        <PasswordField
          id="register-confirm-password"
          label="Confirm password"
          value={confirmPassword}
          onChange={(e) => {
            setConfirmPassword(e.target.value);
            if (fieldErrors.confirmPassword) {
              setFieldErrors((prev) => ({ ...prev, confirmPassword: '' }));
            }
          }}
          placeholder="Re-enter your password"
          autoComplete="new-password"
          disabled={submitting || !supabaseConfigured}
          required
          error={fieldErrors.confirmPassword}
        />

        <div className="space-y-1.5 pt-1">
          <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-ink-secondary">
            <input
              id="register-terms"
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => {
                setAcceptedTerms(e.target.checked);
                if (fieldErrors.terms) setFieldErrors((prev) => ({ ...prev, terms: '' }));
              }}
              disabled={submitting || !supabaseConfigured}
              aria-invalid={Boolean(fieldErrors.terms)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-line-strong text-brand accent-brand"
            />
            <span>
              I acknowledge the provisional SmartServe{' '}
              <strong className="font-semibold text-ink">Terms of Service</strong> and{' '}
              <strong className="font-semibold text-ink">Privacy Policy</strong>{' '}
              <span className="text-ink-secondary">
                (development placeholder — published legal policies required before public launch).
              </span>
            </span>
          </label>
          {fieldErrors.terms && (
            <p role="alert" className="text-xs font-medium text-[#9A2C1B]">
              {fieldErrors.terms}
            </p>
          )}
        </div>

        <Button
          type="submit"
          size="lg"
          disabled={submitting || !supabaseConfigured}
          className="mt-2 w-full"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Creating account...</span>
            </>
          ) : (
            <>
              <span>Create account</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
