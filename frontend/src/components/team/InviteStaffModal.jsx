import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import { AuthAlert } from '../auth/AuthAlert';
import { validateEmail } from '../../utils/authValidation';
import {
  buildShareableInviteUrl,
  getAssignableRolesForActor,
} from '../../utils/invitationFlow';
import { getRoleMeta } from '../../utils/workspaceUtils';

export function InviteStaffModal({
  open,
  restaurantName,
  actorRole,
  initialResult = null,
  onSubmitInvitation,
  onClose,
}) {
  const assignableRoles = useMemo(() => getAssignableRolesForActor(actorRole), [actorRole]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(() => assignableRoles[0]?.value || 'waiter');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [createdResult, setCreatedResult] = useState(initialResult);
  const [copied, setCopied] = useState(false);

  const emailInputRef = useRef(null);
  const copyBtnRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setCreatedResult(initialResult || null);
    setEmail('');
    setRole(assignableRoles[0]?.value || 'waiter');
    setFieldErrors({});
    setSubmitError('');
    setCopied(false);
  }, [open, initialResult, assignableRoles]);

  useEffect(() => {
    if (!open) return undefined;
    if (createdResult) {
      copyBtnRef.current?.focus();
    } else {
      emailInputRef.current?.focus();
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, createdResult, submitting, onClose]);

  if (!open) return null;

  const selectedRoleOption =
    assignableRoles.find((r) => r.value === role) || assignableRoles[0] || null;

  const shareableUrl = createdResult?.token ? buildShareableInviteUrl(createdResult.token) : '';

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting) return;

    const emailErr = validateEmail(email);
    const nextErrors = {};
    if (emailErr) nextErrors.email = emailErr;
    if (!assignableRoles.some((r) => r.value === role)) {
      nextErrors.role = 'Select a role permitted by your current permissions.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);

    try {
      const result = await onSubmitInvitation({
        email: email.trim().toLowerCase(),
        role,
      });
      if (result?.token && result?.invitation) {
        setCreatedResult(result);
      }
    } catch (err) {
      if (err?.isCanceled || err?.code === 'WORKSPACE_CHANGED' || err?.code === 'AUTH_IDENTITY_CHANGED') {
        return;
      }
      if (err?.details?.fields) {
        setFieldErrors(err.details.fields);
      }
      setSubmitError(err?.message || 'Unable to create staff invitation. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!shareableUrl) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareableUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
      }
    } catch {
      // Fallback: user can still copy directly from the read-only input
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invite-staff-dialog-title"
    >
      <div
        className="fixed inset-0 bg-ink/45 backdrop-blur-[2px]"
        onClick={() => !submitting && onClose?.()}
        aria-hidden="true"
      />

      <div className="surface-card relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto p-6 shadow-2xl sm:p-7">
        <div className="flex items-start justify-between gap-3 border-b border-line pb-4">
          <div className="flex items-start gap-3 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
              {createdResult ? (
                <CheckCircle2 className="h-5 w-5 text-[#17603A]" aria-hidden="true" />
              ) : (
                <UserPlus className="h-5 w-5" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <h2 id="invite-staff-dialog-title" className="text-lg font-bold text-ink">
                {createdResult ? 'Invitation link ready' : 'Invite a team member'}
              </h2>
              <p className="mt-0.5 truncate text-xs text-ink-secondary">
                {restaurantName || 'Active Restaurant Workspace'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => !submitting && onClose?.()}
            disabled={submitting}
            aria-label="Close invitation dialog"
            className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-canvas-subtle hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {createdResult ? (
          <div className="mt-5 space-y-5">
            <div className="rounded-2xl border border-[#BFE3CD] bg-[#E9F5EE]/70 p-4 text-sm text-[#17603A]">
              <p className="font-semibold">Secure one-time invitation link generated</p>
              <p className="mt-1 text-xs leading-relaxed">
                SmartServe does not automatically send an invitation email in development mode.
                Copy and share this link directly with{' '}
                <strong className="font-semibold">{createdResult.invitation?.recipientEmail}</strong>.
              </p>
            </div>

            <dl className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-canvas p-4 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-ink-secondary">Recipient Email</dt>
                <dd className="mt-0.5 break-all font-mono font-semibold text-ink">
                  {createdResult.invitation?.recipientEmail}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Assigned Role</dt>
                <dd className="mt-1">
                  <Badge tone={getRoleMeta(createdResult.invitation?.role).tone}>
                    {getRoleMeta(createdResult.invitation?.role).label}
                  </Badge>
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Status</dt>
                <dd className="mt-0.5 font-semibold capitalize text-ink">
                  {createdResult.invitation?.status || 'pending'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Expires</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {createdResult.invitation?.expiresAt
                    ? new Date(createdResult.invitation.expiresAt).toLocaleString()
                    : 'In 72 hours'}
                </dd>
              </div>
            </dl>

            <div className="space-y-2">
              <label
                htmlFor="generated-invite-link"
                className="block text-xs font-semibold text-ink"
              >
                Shareable invitation link
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="generated-invite-link"
                  type="text"
                  readOnly
                  value={shareableUrl}
                  onFocus={(e) => e.target.select()}
                  className="min-w-0 flex-1 rounded-xl border border-line bg-canvas px-3 py-2.5 font-mono text-xs text-ink focus:border-brand focus:outline-none"
                />
                <Button
                  ref={copyBtnRef}
                  type="button"
                  size="md"
                  onClick={handleCopy}
                  className="shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>Copy link</span>
                    </>
                  )}
                </Button>
              </div>
              <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-secondary">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-hover" aria-hidden="true" />
                <span>
                  For security, SmartServe stores only a cryptographic digest of this token and
                  cannot display this exact link again after you close this dialog. You can replace
                  a pending invitation anytime to issue a fresh link.
                </span>
              </p>
            </div>

            <div className="flex justify-end border-t border-line pt-4">
              <Button type="button" variant="secondary" size="md" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-5" noValidate>
            {submitError && (
              <AuthAlert tone="error" title="Could not create invitation">
                {submitError}
              </AuthAlert>
            )}

            <div className="space-y-1.5">
              <label htmlFor="invite-email" className="block text-sm font-semibold text-ink">
                Staff email address
              </label>
              <input
                ref={emailInputRef}
                id="invite-email"
                type="email"
                autoComplete="email"
                placeholder="chef@restaurant.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: '' }));
                }}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'invite-email-error' : undefined}
                className="w-full rounded-xl border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
              />
              {fieldErrors.email && (
                <p id="invite-email-error" className="text-xs font-medium text-[#9A2C1B]">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <fieldset className="space-y-2.5">
              <legend className="text-sm font-semibold text-ink">Assigned restaurant role</legend>
              <div className="space-y-2">
                {assignableRoles.map((option) => {
                  const isSelected = role === option.value;
                  return (
                    <label
                      key={option.value}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                        isSelected
                          ? 'border-brand bg-brand-soft/40'
                          : 'border-line bg-canvas hover:border-line-strong'
                      }`}
                    >
                      <input
                        type="radio"
                        name="invite-role"
                        value={option.value}
                        checked={isSelected}
                        onChange={() => setRole(option.value)}
                        className="mt-1 h-4 w-4 accent-brand"
                      />
                      <div className="min-w-0">
                        <span className="block text-sm font-semibold text-ink">{option.label}</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-ink-secondary">
                          {option.description}
                        </span>
                      </div>
                    </label>
                  );
                })}
              </div>
              {fieldErrors.role && (
                <p className="text-xs font-medium text-[#9A2C1B]">{fieldErrors.role}</p>
              )}
            </fieldset>

            {selectedRoleOption && (
              <div className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas-subtle/70 p-3 text-xs leading-relaxed text-ink-secondary">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-hover" aria-hidden="true" />
                <span>
                  SmartServe generates a 72-hour, single-use invitation link bound strictly to this
                  email address and restaurant. Joining as staff never consumes restaurant creation
                  quotas.
                </span>
              </div>
            )}

            <div className="flex flex-col-reverse gap-2.5 border-t border-line pt-4 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="secondary"
                size="md"
                disabled={submitting}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button type="submit" size="md" disabled={submitting}>
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Generating link...</span>
                  </>
                ) : (
                  <>
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    <span>Create invitation link</span>
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
