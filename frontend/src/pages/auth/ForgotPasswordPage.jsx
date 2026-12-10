import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Mail, ArrowRight } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { AuthAlert } from '../../components/auth/AuthAlert';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../context/AuthContext';
import { mapAuthError, validateEmail } from '../../utils/authValidation';

export function ForgotPasswordPage() {
  const { requestPasswordReset, supabaseConfigured } = useAuth();

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [formError, setFormError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError('');

    const err = validateEmail(email);
    if (err) {
      setEmailError(err);
      return;
    }

    setSubmitting(true);
    try {
      await requestPasswordReset(email);
      setSubmitted(true);
    } catch (resetErr) {
      const status = Number(resetErr?.status || 0);
      if (status === 429) {
        setFormError(mapAuthError(resetErr, 'reset'));
      } else {
        // Generic confirmation response prevents account enumeration
        setSubmitted(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter the email address associated with your SmartServe account and we will send recovery instructions."
      footer={
        <p>
          Remember your password?{' '}
          <Link
            to="/login"
            className="font-semibold text-brand-hover underline-offset-4 hover:underline"
          >
            Back to sign in
          </Link>
        </p>
      }
    >
      {submitted ? (
        <div className="space-y-5">
          <AuthAlert tone="success" title="Check your email">
            If an account exists for <strong className="font-semibold">{email.trim().toLowerCase()}</strong>,
            you will receive a password recovery link shortly.
          </AuthAlert>
          <p className="text-xs leading-relaxed text-ink-secondary">
            Did not receive an email? Check your spam folder or wait a moment before requesting
            another link.
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="flex-1"
              onClick={() => setSubmitted(false)}
            >
              Try another email
            </Button>
            <Button as={Link} to="/login" size="md" className="flex-1">
              <span>Return to sign in</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {!supabaseConfigured && (
            <AuthAlert tone="warning" title="Supabase Auth not configured">
              Configure Supabase environment variables to send password reset emails.
            </AuthAlert>
          )}

          {formError && <AuthAlert tone="error">{formError}</AuthAlert>}

          <FormField
            id="forgot-email"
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
            size="lg"
            disabled={submitting || !supabaseConfigured}
            className="w-full"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Sending reset link...</span>
              </>
            ) : (
              <>
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>Send recovery link</span>
              </>
            )}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
