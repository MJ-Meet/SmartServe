const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const AUTH_LOOP_PATHS = new Set([
  '/login',
  '/register',
  '/forgot-password',
  '/auth/callback',
]);

const ALLOWED_CALLBACK_FLOWS = new Set(['signup', 'recovery']);

/**
 * Validates and normalizes an UNTRUSTED post-authentication navigation target
 * to prevent open redirects and authentication redirect loops.
 *
 * Rejects protocol-relative URLs (//evil.com), absolute URLs (https://evil.com),
 * backslash bypasses (/\evil.com), control characters, and auth loop routes
 * (/login, /register, /forgot-password, /auth/callback).
 */
export const sanitizeRedirectPath = (
  rawPath,
  fallback = '/account',
  { allowResetPassword = false } = {}
) => {
  if (typeof rawPath !== 'string') {
    return fallback;
  }

  const trimmed = rawPath.trim();
  if (!trimmed || !trimmed.startsWith('/')) {
    return fallback;
  }

  // Reject protocol-relative, backslash, or control-char payloads
  if (trimmed.startsWith('//') || trimmed.includes('\\') || /[\r\n\t\0]/.test(trimmed)) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, 'http://smartserve.local');
    if (parsed.origin !== 'http://smartserve.local') {
      return fallback;
    }

    const normalizedPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (AUTH_LOOP_PATHS.has(parsed.pathname)) {
      return fallback;
    }
    if (!allowResetPassword && parsed.pathname === '/reset-password') {
      return fallback;
    }

    return normalizedPath;
  } catch {
    return fallback;
  }
};

/**
 * Constructs a trusted same-origin authentication callback URL strictly on the
 * approved `/auth/callback` route. Separate from `sanitizeRedirectPath()` so
 * recovery parameters (`type=recovery&next=/reset-password`) are preserved
 * without weakening post-auth redirect loop protection.
 *
 * Never accepts arbitrary user-provided origins or non-callback paths.
 */
export const buildAuthCallbackUrl = ({ flow = 'signup', next = null } = {}) => {
  const safeFlow = ALLOWED_CALLBACK_FLOWS.has(flow) ? flow : 'signup';
  const params = new URLSearchParams();
  params.set('type', safeFlow);

  if (safeFlow === 'recovery') {
    const safeNext = sanitizeRedirectPath(next || '/reset-password', '/reset-password', {
      allowResetPassword: true,
    });
    params.set('next', safeNext);
  } else if (next) {
    const safeNext = sanitizeRedirectPath(next, '/account', { allowResetPassword: false });
    params.set('next', safeNext);
  }

  const relativeCallback = `/auth/callback?${params.toString()}`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${relativeCallback}`;
  }

  return relativeCallback;
};

export const validateFullName = (value) => {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned) return 'Full name is required.';
  if (cleaned.length < 2) return 'Please enter at least 2 characters.';
  if (cleaned.length > 120) return 'Full name must be 120 characters or fewer.';
  return null;
};

export const validateEmail = (value) => {
  const cleaned = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!cleaned) return 'Email address is required.';
  if (!EMAIL_REGEX.test(cleaned)) return 'Enter a valid email address.';
  return null;
};

export const evaluatePassword = (password = '') => {
  const str = typeof password === 'string' ? password : '';
  const checks = [
    { id: 'length', label: 'At least 8 characters', met: str.length >= 8 },
    { id: 'uppercase', label: 'One uppercase letter', met: /[A-Z]/.test(str) },
    { id: 'lowercase', label: 'One lowercase letter', met: /[a-z]/.test(str) },
    { id: 'number', label: 'One number', met: /\d/.test(str) },
  ];
  const metCount = checks.filter((c) => c.met).length;
  return {
    checks,
    metCount,
    isValid: metCount === checks.length,
  };
};

export const isDuplicateSignupError = (error) => {
  if (!error) return false;
  const code = String(error.code || error.error_code || '').toLowerCase();
  const message = String(error.message || '').toLowerCase();
  return (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    message.includes('already registered') ||
    message.includes('already been registered')
  );
};

/**
 * Extracts a non-secret `{ userId, sessionId }` binding from a Supabase Auth
 * session by decoding the standard `session_id` claim inside the session JWT.
 *
 * Never stores, returns, or logs the access or refresh token itself.
 * Fails closed (returns null) if `user.id` or `session_id` cannot be reliably extracted.
 */
export const extractSessionBinding = (session) => {
  const userId = typeof session?.user?.id === 'string' ? session.user.id.trim() : '';
  const token = typeof session?.access_token === 'string' ? session.access_token : '';
  if (!userId || !token) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const jsonStr =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr);

    const sessionId =
      typeof payload?.session_id === 'string' ? payload.session_id.trim() : '';
    const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';

    if (!sessionId || (sub && sub !== userId)) {
      return null;
    }

    return { userId, sessionId };
  } catch {
    return null;
  }
};

/**
 * Translates Supabase Auth errors into safe, user-friendly messages without
 * leaking tokens, internal URLs, or account existence details.
 */
export const mapAuthError = (error, context = 'generic') => {
  if (!error) return 'An unexpected authentication error occurred. Please try again.';

  const code = String(error.code || error.error_code || '').toLowerCase();
  const message = String(error.message || '').toLowerCase();
  const status = Number(error.status || 0);

  if (status === 429 || code.includes('rate_limit') || message.includes('rate limit')) {
    return 'Too many attempts. Please wait a moment before trying again.';
  }

  if (context === 'login') {
    if (message.includes('email not confirmed') || code === 'email_not_confirmed') {
      return 'Your email address is not confirmed yet. Please check your inbox or resend the verification email.';
    }
    if (
      message.includes('invalid login credentials') ||
      code === 'invalid_credentials' ||
      status === 400
    ) {
      return 'Incorrect email address or password. Please check your credentials and try again.';
    }
  }

  if (context === 'register') {
    if (message.includes('password') && message.includes('weak')) {
      return 'Please choose a stronger password that meets all listed requirements.';
    }
    if (message.includes('invalid') && message.includes('email')) {
      return 'Enter a valid email address.';
    }
  }

  if (context === 'reset') {
    if (message.includes('same password') || code === 'same_password') {
      return 'Your new password must be different from your current password.';
    }
    if (message.includes('expired') || message.includes('invalid') || code.includes('otp_expired')) {
      return 'This recovery link is invalid or has expired. Please request a new password reset email.';
    }
  }

  if (context === 'verify') {
    if (message.includes('expired') || message.includes('invalid') || code.includes('otp_expired')) {
      return 'This verification link is invalid or has expired. Request a fresh verification link below.';
    }
  }

  if (message.includes('network') || message.includes('fetch')) {
    return 'Unable to reach the authentication service. Check your connection and try again.';
  }

  return 'Unable to complete your request right now. Please try again.';
};
