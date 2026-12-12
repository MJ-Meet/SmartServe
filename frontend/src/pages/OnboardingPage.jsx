import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Globe,
  Loader2,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  SlidersHorizontal,
  Store,
} from 'lucide-react';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';
import { Badge } from '../components/common/Badge';
import { FormField } from '../components/auth/FormField';
import { AuthAlert } from '../components/auth/AuthAlert';
import { useAuth } from '../context/AuthContext';
import { extractSessionBinding } from '../utils/authValidation';
import {
  CURRENCY_OPTIONS,
  COUNTRY_SUGGESTIONS,
  DEFAULT_ONBOARDING_VALUES,
  SUBMISSION_STATES,
  TIMEZONE_OPTIONS,
  buildNormalizedOnboardingRequest,
  clearPendingOnboardingState,
  computePayloadFingerprint,
  generateIdempotencyKey,
  generateSlugFromName,
  normalizeSlugInput,
  readPendingOnboardingState,
  validateAllOnboardingSteps,
  validateStep1,
  validateStep2,
  validateStep3,
  writePendingOnboardingState,
} from '../utils/onboardingValidation';
import {
  fetchOnboardingRequestStatus,
  isRequestAbortedError,
  normalizeOnboardingError,
  submitRestaurantOnboarding,
} from '../services/onboardingService';
import { cn } from '../utils/formatters';

const STEPS = [
  {
    id: 1,
    shortLabel: 'Restaurant',
    title: 'Restaurant information',
    description: 'Set up your owner details and public restaurant identity.',
    icon: Store,
  },
  {
    id: 2,
    shortLabel: 'Location',
    title: 'Business contact & location',
    description: 'Add public contact channels and venue address for guests and receipts.',
    icon: MapPin,
  },
  {
    id: 3,
    shortLabel: 'Preferences',
    title: 'Preferences & review',
    description: 'Confirm currency, timezone, tax rate, and review everything before provisioning.',
    icon: SlidersHorizontal,
  },
];

const SELECT_CLASS =
  'block h-11 w-full rounded-xl border border-line-strong bg-canvas-surface px-3.5 text-sm text-ink transition-colors hover:border-ink-secondary/60 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:bg-canvas-subtle disabled:opacity-70';

function OptionalTag({ label = 'Optional' }) {
  return <span className="text-xs font-normal text-ink-secondary">{label}</span>;
}

export function OnboardingPage({
  submitOnboardingOverride = null,
  checkStatusOverride = null,
}) {
  const { user, session, profile, memberships, refreshAccount } = useAuth();
  const navigate = useNavigate();

  const submitFn = submitOnboardingOverride || submitRestaurantOnboarding;
  const checkStatusFn = checkStatusOverride || fetchOnboardingRequestStatus;

  const currentUserId = user?.id || null;
  const currentSessionId = extractSessionBinding(session)?.sessionId || null;
  const authoritativeName = profile?.fullName || '';
  const metadataNameHint =
    typeof user?.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name.trim()
      : '';
  const initialOwnerName = authoritativeName || metadataNameHint;
  const initialOwnerPhone = profile?.phone || '';

  const [step, setStep] = useState(1);
  const [values, setValues] = useState(() => ({
    ...DEFAULT_ONBOARDING_VALUES,
    ownerFullName: initialOwnerName,
    ownerPhone: initialOwnerPhone,
  }));
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [submissionState, setSubmissionState] = useState(() => {
    const restored = readPendingOnboardingState(currentUserId);
    if (!restored) return SUBMISSION_STATES.IDLE;
    return restored.state === SUBMISSION_STATES.CONFIRMED_SUCCESS
      ? SUBMISSION_STATES.CONFIRMED_SUCCESS
      : SUBMISSION_STATES.UNCERTAIN;
  });
  const [submitError, setSubmitError] = useState(null);
  const [reconcileNotice, setReconcileNotice] = useState('');
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [retryingAccountSync, setRetryingAccountSync] = useState(false);
  const [pendingRequest, setPendingRequest] = useState(() =>
    readPendingOnboardingState(currentUserId)
  );
  const [currentFingerprint, setCurrentFingerprint] = useState(null);
  const [createdResult, setCreatedResult] = useState(() => {
    const restored = readPendingOnboardingState(currentUserId);
    return restored?.state === SUBMISSION_STATES.CONFIRMED_SUCCESS && restored.createdRestaurantId
      ? { restaurantId: restored.createdRestaurantId, idempotentReplay: false, quota: null }
      : null;
  });

  // Identity, session, generation, and AbortController guards against stale async completions
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const operationGenRef = useRef(0);
  const abortControllerRef = useRef(null);
  const activeIdentityRef = useRef({ userId: currentUserId, sessionId: currentSessionId });
  const prefilledForIdentityRef = useRef({ userId: currentUserId, sessionId: currentSessionId });
  const stepHeadingRef = useRef(null);

  activeIdentityRef.current = { userId: currentUserId, sessionId: currentSessionId };

  const isOperationCurrent = useCallback(
    (opGen, initiatingUserId, initiatingSessionId) =>
      mountedRef.current &&
      operationGenRef.current === opGen &&
      activeIdentityRef.current.userId === initiatingUserId &&
      activeIdentityRef.current.sessionId === initiatingSessionId,
    []
  );

  const abortActiveNetworkRequest = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  // Unmount cleanup: invalidate in-flight callbacks & abort HTTP (note: aborting HTTP does NOT
  // guarantee DB rollback, so sessionStorage intentionally retains `submitting` -> promoted to
  // `uncertain` on next mount!)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationGenRef.current += 1;
      abortActiveNetworkRequest();
      inFlightRef.current = false;
    };
  }, [abortActiveNetworkRequest]);

  // Reset component state and abort obsolete operations whenever authenticated user OR session changes
  useEffect(() => {
    const prev = prefilledForIdentityRef.current;
    const identityChanged =
      prev.userId !== currentUserId ||
      (prev.sessionId && currentSessionId && prev.sessionId !== currentSessionId);

    if (identityChanged) {
      operationGenRef.current += 1;
      abortActiveNetworkRequest();
      inFlightRef.current = false;
      prefilledForIdentityRef.current = { userId: currentUserId, sessionId: currentSessionId };

      const restored = readPendingOnboardingState(currentUserId);
      setStep(1);
      setValues({
        ...DEFAULT_ONBOARDING_VALUES,
        ownerFullName: initialOwnerName,
        ownerPhone: initialOwnerPhone,
      });
      setSlugManuallyEdited(false);
      setFieldErrors({});
      setSubmitError(null);
      setReconcileNotice('');
      setCheckingStatus(false);
      setRetryingAccountSync(false);
      setPendingRequest(restored);
      setSubmissionState(
        !restored
          ? SUBMISSION_STATES.IDLE
          : restored.state === SUBMISSION_STATES.CONFIRMED_SUCCESS
            ? SUBMISSION_STATES.CONFIRMED_SUCCESS
            : SUBMISSION_STATES.UNCERTAIN
      );
      setCreatedResult(
        restored?.state === SUBMISSION_STATES.CONFIRMED_SUCCESS && restored.createdRestaurantId
          ? { restaurantId: restored.createdRestaurantId, idempotentReplay: false, quota: null }
          : null
      );
      return;
    }

    prefilledForIdentityRef.current = { userId: currentUserId, sessionId: currentSessionId };

    // Hydrate owner full name/phone once authoritative profile finishes loading (without overwriting edits)
    setValues((prevVals) => {
      const next = { ...prevVals };
      let changed = false;
      if (!prevVals.ownerFullName && initialOwnerName) {
        next.ownerFullName = initialOwnerName;
        changed = true;
      }
      if (!prevVals.ownerPhone && initialOwnerPhone) {
        next.ownerPhone = initialOwnerPhone;
        changed = true;
      }
      return changed ? next : prevVals;
    });
  }, [
    currentUserId,
    currentSessionId,
    initialOwnerName,
    initialOwnerPhone,
    abortActiveNetworkRequest,
  ]);

  const normalizedPreview = useMemo(() => buildNormalizedOnboardingRequest(values), [values]);

  // Asynchronously compute SHA-256 digest of the current normalized form payload
  useEffect(() => {
    let active = true;
    computePayloadFingerprint(normalizedPreview)
      .then((digest) => {
        if (active) setCurrentFingerprint(digest);
      })
      .catch(() => {
        if (active) setCurrentFingerprint(null);
      });
    return () => {
      active = false;
    };
  }, [normalizedPreview]);

  const submitting = submissionState === SUBMISSION_STATES.SUBMITTING;
  const hasUnresolvedSubmission = Boolean(
    pendingRequest &&
      pendingRequest.userId === currentUserId &&
      submissionState === SUBMISSION_STATES.UNCERTAIN
  );
  const hasPayloadMismatch = Boolean(
    hasUnresolvedSubmission &&
      pendingRequest.payloadFingerprint &&
      currentFingerprint &&
      pendingRequest.payloadFingerprint !== currentFingerprint
  );
  const hasAwaitingAccountSync = Boolean(
    submissionState === SUBMISSION_STATES.CONFIRMED_SUCCESS && createdResult?.restaurantId
  );

  const updateField = (field, rawValue) => {
    setValues((prev) => {
      const next = { ...prev, [field]: rawValue };
      if (field === 'restaurantName' && !slugManuallyEdited) {
        next.slug = generateSlugFromName(rawValue);
      }
      return next;
    });

    setFieldErrors((prev) => {
      if (!prev[field] && !(field === 'restaurantName' && !slugManuallyEdited && prev.slug)) {
        return prev;
      }
      const next = { ...prev };
      delete next[field];
      if (field === 'restaurantName' && !slugManuallyEdited) {
        delete next.slug;
      }
      return next;
    });

    if (submissionState === SUBMISSION_STATES.CONFIRMED_REJECTED) {
      setSubmitError(null);
      setSubmissionState(SUBMISSION_STATES.IDLE);
    }
  };

  const handleSlugChange = (e) => {
    setSlugManuallyEdited(true);
    updateField('slug', e.target.value);
  };

  const handleSlugBlur = () => {
    setValues((prev) => ({ ...prev, slug: normalizeSlugInput(prev.slug) }));
  };

  const handleResetSlug = () => {
    setSlugManuallyEdited(false);
    setValues((prev) => ({ ...prev, slug: generateSlugFromName(prev.restaurantName) }));
    setFieldErrors((prev) => {
      if (!prev.slug) return prev;
      const next = { ...prev };
      delete next.slug;
      return next;
    });
  };

  const focusStepHeading = () => {
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        stepHeadingRef.current?.focus();
      });
    }
  };

  const goToStep = (targetStep) => {
    if (submitting || checkingStatus) return;
    if (targetStep < step) {
      setStep(targetStep);
      focusStepHeading();
      return;
    }

    if (step === 1) {
      const errs = validateStep1(values);
      if (Object.keys(errs).length > 0) {
        setFieldErrors(errs);
        return;
      }
    }
    if (step === 2 || (step === 1 && targetStep === 3)) {
      const errs = validateStep2(values);
      if (Object.keys(errs).length > 0) {
        setFieldErrors(errs);
        setStep(2);
        return;
      }
    }

    setFieldErrors({});
    setStep(targetStep);
    focusStepHeading();
  };

  const handleNext = (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (step < 3) {
      goToStep(step + 1);
    }
  };

  const handlePrevious = () => {
    if (step > 1) {
      goToStep(step - 1);
    }
  };

  const completeAndNavigateToSuccess = useCallback(
    async ({ restaurantId, requestId, idempotentReplay, quota, opGen, initUserId, initSessionId }) => {
      setRetryingAccountSync(true);
      try {
        const refreshed = await refreshAccount(initUserId);
        if (!isOperationCurrent(opGen, initUserId, initSessionId)) {
          return;
        }

        const verifiedInMe = Boolean(
          refreshed &&
            refreshed.authUser?.id === initUserId &&
            Array.isArray(refreshed.memberships) &&
            refreshed.memberships.some(
              (m) => m.restaurantId === restaurantId || m.restaurant?.id === restaurantId
            )
        );

        if (!verifiedInMe) {
          // Provisioning succeeded on the server, but GET /api/me refresh failed or lagged.
          // Preserve requestId & createdRestaurantId so the user can retry account verification
          // without ever re-submitting POST /api/restaurants/onboard!
          const syncedPending = {
            userId: initUserId,
            requestId,
            payloadFingerprint: pendingRequest?.payloadFingerprint || null,
            state: SUBMISSION_STATES.CONFIRMED_SUCCESS,
            createdRestaurantId: restaurantId,
            legacyMigrated: false,
          };
          writePendingOnboardingState(syncedPending);
          setPendingRequest(syncedPending);
          setCreatedResult({ restaurantId, idempotentReplay, quota });
          setSubmissionState(SUBMISSION_STATES.CONFIRMED_SUCCESS);
          setSubmitError({
            outcome: 'account_sync_failed',
            code: 'ACCOUNT_REFRESH_FAILED',
            message:
              'Your restaurant workspace was created, but SmartServe could not refresh your account status yet. Click "Retry account verification" to continue without creating a duplicate.',
          });
          return;
        }

        clearPendingOnboardingState(initUserId, requestId);
        setPendingRequest(null);
        setCreatedResult(null);
        setSubmissionState(SUBMISSION_STATES.IDLE);

        navigate(
          restaurantId
            ? `/onboarding/success?restaurantId=${encodeURIComponent(restaurantId)}`
            : '/onboarding/success',
          {
            replace: true,
            state: {
              createdRestaurantId: restaurantId || null,
              idempotentReplay: Boolean(idempotentReplay),
              quota: quota || null,
            },
          }
        );
      } finally {
        if (isOperationCurrent(opGen, initUserId, initSessionId)) {
          setRetryingAccountSync(false);
        }
      }
    },
    [isOperationCurrent, navigate, pendingRequest?.payloadFingerprint, refreshAccount]
  );

  const handleRetryAccountSync = async () => {
    if (!createdResult?.restaurantId || !currentUserId || retryingAccountSync) return;
    operationGenRef.current += 1;
    const opGen = operationGenRef.current;
    await completeAndNavigateToSuccess({
      restaurantId: createdResult.restaurantId,
      requestId: pendingRequest?.requestId || null,
      idempotentReplay: createdResult.idempotentReplay,
      quota: createdResult.quota,
      opGen,
      initUserId: currentUserId,
      initSessionId: currentSessionId,
    });
  };

  const handleCheckPendingStatus = async () => {
    if (!pendingRequest?.requestId || !currentUserId || checkingStatus || submitting) return;

    operationGenRef.current += 1;
    const opGen = operationGenRef.current;
    const initUserId = currentUserId;
    const initSessionId = currentSessionId;
    const targetRequestId = pendingRequest.requestId;

    abortActiveNetworkRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setCheckingStatus(true);
    setReconcileNotice('');

    try {
      const statusData = await checkStatusFn(targetRequestId, { signal: controller.signal });
      if (!isOperationCurrent(opGen, initUserId, initSessionId)) {
        return;
      }

      if (statusData?.status === 'committed' && statusData.restaurant?.id) {
        setSubmitError(null);
        await completeAndNavigateToSuccess({
          restaurantId: statusData.restaurant.id,
          requestId: targetRequestId,
          idempotentReplay: true,
          quota: null,
          opGen,
          initUserId,
          initSessionId,
        });
        return;
      }

      if (statusData?.status === 'deleted') {
        setReconcileNotice(
          'Server status: the restaurant created by this earlier request no longer exists. You may discard this request and start a fresh submission.'
        );
        return;
      }

      if (statusData?.status === 'unauthorized') {
        setReconcileNotice(
          'Server status: you no longer have active membership access to the restaurant from this earlier request. Discard this request to start fresh.'
        );
        return;
      }

      // `not_found`: explicitly honest — a concurrent transaction may still be in flight!
      setReconcileNotice(
        'Server status: no committed restaurant record was found for this request yet. Note that a slow request could still be in flight — you can retry safely with the same request ID or explicitly discard it to start fresh.'
      );
    } catch (err) {
      if (isRequestAbortedError(err) || !isOperationCurrent(opGen, initUserId, initSessionId)) {
        return;
      }
      setReconcileNotice(
        'Could not check the previous request status due to a temporary error. Your pending request ID has been preserved.'
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isOperationCurrent(opGen, initUserId, initSessionId)) {
        setCheckingStatus(false);
      }
    }
  };

  const handleDiscardUncertainRequest = () => {
    if (submitting || checkingStatus) return;
    if (currentUserId && pendingRequest?.requestId) {
      clearPendingOnboardingState(currentUserId, pendingRequest.requestId);
    }
    setPendingRequest(null);
    setCreatedResult(null);
    setSubmitError(null);
    setReconcileNotice('');
    setSubmissionState(SUBMISSION_STATES.IDLE);
  };

  const handleSubmit = async (e, { sameRequestRetry = false } = {}) => {
    if (e?.preventDefault) e.preventDefault();
    if (inFlightRef.current || submitting || checkingStatus || !currentUserId) return;

    // If provisioning already succeeded and only account verification failed, retry /api/me only!
    if (hasAwaitingAccountSync) {
      await handleRetryAccountSync();
      return;
    }

    const allErrors = validateAllOnboardingSteps(values);
    if (Object.keys(allErrors).length > 0) {
      setFieldErrors(allErrors);
      const step1Keys = ['ownerFullName', 'ownerPhone', 'restaurantName', 'slug', 'description'];
      const step2Keys = [
        'contactEmail',
        'contactPhone',
        'addressLine1',
        'addressCity',
        'addressState',
        'addressPostalCode',
        'addressCountry',
      ];
      if (step1Keys.some((k) => allErrors[k])) {
        setStep(1);
      } else if (step2Keys.some((k) => allErrors[k])) {
        setStep(2);
      }
      focusStepHeading();
      return;
    }

    // Lock synchronously BEFORE awaiting async SHA-256 calculation to prevent submission races
    inFlightRef.current = true;
    operationGenRef.current += 1;
    const opGen = operationGenRef.current;
    const initUserId = currentUserId;
    const initSessionId = currentSessionId;
    const wasUncertain = submissionState === SUBMISSION_STATES.UNCERTAIN || hasUnresolvedSubmission;

    try {
      const freshDigest = await computePayloadFingerprint(normalizedPreview);
      if (!isOperationCurrent(opGen, initUserId, initSessionId)) {
        return;
      }

      const existingPending =
        pendingRequest && pendingRequest.userId === initUserId ? pendingRequest : null;

      // Guard: NEVER silently generate a new requestId while an earlier request is unresolved!
      if (existingPending && wasUncertain) {
        const mismatch =
          Boolean(existingPending.payloadFingerprint) &&
          existingPending.payloadFingerprint !== freshDigest;

        if (mismatch) {
          setSubmitError({
            outcome: 'uncertain',
            code: 'PENDING_PAYLOAD_CHANGED',
            message: sameRequestRetry
              ? 'Your form details no longer match the original unresolved submission. Restore your original details to retry safely with the same request ID, check its status on the server, or explicitly discard it to start fresh.'
              : 'An earlier onboarding submission is still unresolved. Check its status first or explicitly discard it before submitting changed details, so you do not accidentally create a duplicate restaurant.',
          });
          setSubmissionState(SUBMISSION_STATES.UNCERTAIN);
          return;
        }
      }

      // Same-request retry MUST strictly reuse the original requestId
      const activeRequestId =
        existingPending && (wasUncertain || sameRequestRetry)
          ? existingPending.requestId
          : generateIdempotencyKey();

      // Persist `submitting` state with SHA-256 digest BEFORE dispatching the network request
      const inFlightPending = {
        userId: initUserId,
        requestId: activeRequestId,
        payloadFingerprint: freshDigest,
        state: SUBMISSION_STATES.SUBMITTING,
        createdRestaurantId: null,
        legacyMigrated: false,
      };
      writePendingOnboardingState(inFlightPending);
      setPendingRequest(inFlightPending);
      setSubmissionState(SUBMISSION_STATES.SUBMITTING);
      setSubmitError(null);
      setReconcileNotice('');
      setFieldErrors({});

      abortActiveNetworkRequest();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const created = await submitFn(normalizedPreview, {
        requestId: activeRequestId,
        signal: controller.signal,
      });

      if (!isOperationCurrent(opGen, initUserId, initSessionId)) {
        return;
      }

      const createdId = created.restaurant?.id || null;
      await completeAndNavigateToSuccess({
        restaurantId: createdId,
        requestId: activeRequestId,
        idempotentReplay: Boolean(created.idempotentReplay),
        quota: created.quota || null,
        opGen,
        initUserId,
        initSessionId,
      });
    } catch (err) {
      if (isRequestAbortedError(err) || !isOperationCurrent(opGen, initUserId, initSessionId)) {
        return;
      }

      const normalized = normalizeOnboardingError(err, { wasUncertain });
      setSubmitError(normalized);

      if (normalized.fieldErrors) {
        setFieldErrors(normalized.fieldErrors);
        if (
          normalized.fieldErrors.slug ||
          normalized.fieldErrors.ownerFullName ||
          normalized.fieldErrors.restaurantName
        ) {
          setStep(1);
          focusStepHeading();
        }
      }

      if (normalized.outcome === 'uncertain') {
        const currentStored = readPendingOnboardingState(initUserId);
        const retainedRequestId =
          currentStored?.requestId || pendingRequest?.requestId || generateIdempotencyKey();
        const retainedFingerprint = currentStored?.payloadFingerprint || currentFingerprint;
        const uncertainPending = {
          userId: initUserId,
          requestId: retainedRequestId,
          payloadFingerprint: retainedFingerprint,
          state: SUBMISSION_STATES.UNCERTAIN,
          createdRestaurantId: null,
          legacyMigrated: false,
        };
        writePendingOnboardingState(uncertainPending);
        setPendingRequest(uncertainPending);
        setSubmissionState(SUBMISSION_STATES.UNCERTAIN);
      } else {
        // Definite rejection on a FRESH (non-uncertain) submission -> safe to release pending key
        clearPendingOnboardingState(initUserId, pendingRequest?.requestId || null);
        setPendingRequest(null);
        setSubmissionState(SUBMISSION_STATES.CONFIRMED_REJECTED);
      }
    } finally {
      abortControllerRef.current = null;
      if (operationGenRef.current === opGen) {
        inFlightRef.current = false;
      }
    }
  };

  const activeStepMeta = STEPS[step - 1];
  const locationSummary = [
    normalizedPreview.address.city,
    normalizedPreview.address.state,
    normalizedPreview.address.country,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <section className="py-10 sm:py-14">
      <Container>
        <div className="mx-auto max-w-5xl space-y-6">
          {/* Top Breadcrumb & Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <Link
                to="/account"
                className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-ink-secondary transition-colors hover:text-ink"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Back to account
              </Link>
              <h1 className="mt-2 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                {memberships.length > 0 ? 'Create a new restaurant workspace' : 'Set up your restaurant'}
              </h1>
              <p className="mt-1 text-sm text-ink-secondary">
                Provision your restaurant profile and owner access atomically in three quick steps.
              </p>
            </div>
            <Badge tone="brand">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Step {step} of 3
            </Badge>
          </div>

          {/* Stepper Navigation */}
          <nav aria-label="Onboarding progress" className="surface-card p-3 sm:p-4">
            <ol className="grid grid-cols-3 gap-2 sm:gap-3">
              {STEPS.map((item) => {
                const isActive = item.id === step;
                const isCompleted = item.id < step;
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => goToStep(item.id)}
                      disabled={submitting || checkingStatus}
                      aria-current={isActive ? 'step' : undefined}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
                        isActive
                          ? 'border-brand bg-brand-subtle text-ink'
                          : isCompleted
                            ? 'border-line bg-canvas text-ink hover:border-line-strong'
                            : 'border-transparent bg-canvas-subtle/60 text-ink-secondary hover:border-line hover:text-ink'
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold',
                          isActive
                            ? 'bg-brand text-white'
                            : isCompleted
                              ? 'bg-[#E9F5EE] text-[#17603A]'
                              : 'border border-line bg-canvas-surface text-ink-secondary'
                        )}
                      >
                        {isCompleted ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          item.id
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold sm:text-sm">
                          {item.shortLabel}
                        </span>
                        <span className="hidden truncate text-[11px] text-ink-secondary md:block">
                          {isCompleted ? 'Completed' : isActive ? 'In progress' : 'Upcoming'}
                        </span>
                      </span>
                      <Icon
                        className="ml-auto hidden h-4 w-4 shrink-0 text-ink-secondary/70 sm:block"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          {/* Main Grid: Form (8 cols) + Contextual Setup Summary (4 cols on desktop) */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
            <div className="surface-card p-6 sm:p-8 lg:col-span-8">
              <div className="border-b border-line pb-5">
                <h2
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="text-lg font-bold tracking-tight text-ink outline-none sm:text-xl"
                >
                  {activeStepMeta.title}
                </h2>
                <p className="mt-1 text-sm text-ink-secondary">{activeStepMeta.description}</p>
              </div>

              {/* Confirmed Creation + Account Sync Retry Banner */}
              {hasAwaitingAccountSync && (
                <div className="mt-5">
                  <AuthAlert tone="warning" title="Workspace created — confirming account status">
                    <p>
                      {submitError?.message ||
                        'Your restaurant workspace was created, but SmartServe could not refresh your account memberships yet.'}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleRetryAccountSync}
                        disabled={retryingAccountSync}
                      >
                        {retryingAccountSync ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Retry account verification
                      </Button>
                      <Button as={Link} to="/account" variant="secondary" size="sm">
                        Go to account
                      </Button>
                    </div>
                  </AuthAlert>
                </div>
              )}

              {/* Uncertain / Interrupted Submission Recovery Banner */}
              {hasUnresolvedSubmission && !hasAwaitingAccountSync && (
                <div className="mt-5 space-y-3">
                  <AuthAlert
                    tone="warning"
                    title={
                      hasPayloadMismatch
                        ? 'Unresolved earlier submission — form details changed'
                        : 'Unresolved onboarding submission'
                    }
                  >
                    <p>
                      {submitError?.message ||
                        (pendingRequest?.legacyMigrated
                          ? 'An earlier onboarding submission from this browser session could not be confirmed. Check its status on the server before starting fresh so you do not create a duplicate restaurant.'
                          : 'A previous onboarding submission was interrupted or could not be confirmed. Check its status or retry safely with the same request ID so SmartServe does not create a duplicate restaurant.')}
                    </p>
                    {reconcileNotice && (
                      <p className="mt-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink">
                        {reconcileNotice}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {!hasPayloadMismatch && !pendingRequest?.legacyMigrated && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={(ev) => handleSubmit(ev, { sameRequestRetry: true })}
                          disabled={submitting || checkingStatus}
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          Retry safely (same request)
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant={hasPayloadMismatch || pendingRequest?.legacyMigrated ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={handleCheckPendingStatus}
                        disabled={submitting || checkingStatus}
                      >
                        {checkingStatus ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <SearchCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Check previous request status
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleDiscardUncertainRequest}
                        disabled={submitting || checkingStatus}
                      >
                        Discard &amp; start fresh
                      </Button>
                    </div>
                    <p className="mt-2 text-[11px] text-ink-secondary">
                      Warning: discarding an unresolved request only clears local browser state. If
                      the earlier request committed on the server, submitting again may create a
                      second restaurant.
                    </p>
                  </AuthAlert>
                </div>
              )}

              {/* Definite Rejection Error Banner */}
              {submitError &&
                submissionState === SUBMISSION_STATES.CONFIRMED_REJECTED &&
                !hasUnresolvedSubmission &&
                !hasAwaitingAccountSync && (
                  <div className="mt-5">
                    <AuthAlert tone="error" title="Could not create restaurant">
                      <p>{submitError.message}</p>
                    </AuthAlert>
                  </div>
                )}

              <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-6">
                {/* STEP 1 — Restaurant & Owner Information */}
                {step === 1 && (
                  <div className="space-y-5">
                    <div className="rounded-xl border border-line bg-canvas/70 p-4 sm:p-5">
                      <p className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                        Owner Profile (Private Account Contact)
                      </p>
                      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <FormField
                          id="ownerFullName"
                          label="Owner full name"
                          value={values.ownerFullName}
                          onChange={(e) => updateField('ownerFullName', e.target.value)}
                          placeholder="e.g., Aarav Mehta"
                          autoComplete="name"
                          required
                          disabled={submitting}
                          error={fieldErrors.ownerFullName}
                          hint={
                            authoritativeName
                              ? 'Prefilled from your active SmartServe profile.'
                              : metadataNameHint
                                ? 'Prefilled from your account registration details.'
                                : 'Used to initialize your SmartServe owner profile.'
                          }
                        />

                        <FormField
                          id="ownerPhone"
                          label="Owner phone"
                          type="tel"
                          value={values.ownerPhone}
                          onChange={(e) => updateField('ownerPhone', e.target.value)}
                          placeholder="+91 98765 43210"
                          autoComplete="tel"
                          disabled={submitting}
                          rightLabel={<OptionalTag />}
                          error={fieldErrors.ownerPhone}
                          hint="Visible only to you and restaurant admins — not shown to guests."
                        />
                      </div>
                    </div>

                    <div className="space-y-4">
                      <p className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                        Restaurant Identity
                      </p>

                      <FormField
                        id="restaurantName"
                        label="Restaurant name"
                        value={values.restaurantName}
                        onChange={(e) => updateField('restaurantName', e.target.value)}
                        placeholder="e.g., Saffron Hearth Bistro"
                        autoComplete="organization"
                        required
                        disabled={submitting}
                        error={fieldErrors.restaurantName}
                      />

                      <FormField
                        id="slug"
                        label="Restaurant URL slug"
                        value={values.slug}
                        onChange={handleSlugChange}
                        onBlur={handleSlugBlur}
                        placeholder="saffron-hearth-bistro"
                        required
                        disabled={submitting}
                        error={fieldErrors.slug}
                        rightLabel={
                          slugManuallyEdited && values.restaurantName ? (
                            <button
                              type="button"
                              onClick={handleResetSlug}
                              className="inline-flex items-center gap-1 text-xs font-medium text-brand-hover hover:underline"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              Use suggested
                            </button>
                          ) : (
                            <span className="font-mono text-[11px] text-ink-secondary">
                              /r/{normalizedPreview.slug || 'your-slug'}
                            </span>
                          )
                        }
                        hint="3–63 characters: lowercase letters, numbers, and single hyphens only. Used in your QR ordering links."
                        inputProps={{ spellCheck: false, autoCapitalize: 'none' }}
                      />

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="description" className="block text-sm font-medium text-ink">
                            Restaurant description
                          </label>
                          <OptionalTag label={`Optional · ${values.description.length}/500`} />
                        </div>
                        <textarea
                          id="description"
                          name="description"
                          rows={3}
                          maxLength={500}
                          value={values.description}
                          onChange={(e) => updateField('description', e.target.value)}
                          placeholder="Briefly describe your cuisine, atmosphere, or service style."
                          disabled={submitting}
                          aria-invalid={Boolean(fieldErrors.description)}
                          aria-describedby={fieldErrors.description ? 'description-error' : undefined}
                          className={cn(
                            'block w-full rounded-xl border bg-canvas-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-[#6E665E] transition-colors focus:outline-none focus:ring-2 focus:ring-offset-0 disabled:cursor-not-allowed disabled:bg-canvas-subtle disabled:opacity-70',
                            fieldErrors.description
                              ? 'border-[#C94A38] focus:border-[#C94A38] focus:ring-[#C94A38]/20'
                              : 'border-line-strong hover:border-ink-secondary/60 focus:border-brand focus:ring-brand/20'
                          )}
                        />
                        {fieldErrors.description && (
                          <p id="description-error" role="alert" className="text-xs font-medium text-[#9A2C1B]">
                            {fieldErrors.description}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 2 — Business Contact & Location */}
                {step === 2 && (
                  <div className="space-y-5">
                    <div className="rounded-xl border border-line bg-canvas/70 px-4 py-3 text-xs leading-relaxed text-ink-secondary">
                      <span className="font-semibold text-ink">Public restaurant contact details:</span>{' '}
                      These fields belong to your venue (guests, receipts, and business inquiries)
                      and are stored separately from your private owner phone and login email.
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <FormField
                        id="contactEmail"
                        label="Business email"
                        type="email"
                        value={values.contactEmail}
                        onChange={(e) => updateField('contactEmail', e.target.value)}
                        placeholder="hello@saffronhearth.in"
                        autoComplete="email"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.contactEmail}
                      />

                      <FormField
                        id="contactPhone"
                        label="Business phone"
                        type="tel"
                        value={values.contactPhone}
                        onChange={(e) => updateField('contactPhone', e.target.value)}
                        placeholder="+91 22 4000 1234"
                        autoComplete="tel"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.contactPhone}
                        hint="International format supported (e.g., +44, +1, +91)."
                      />
                    </div>

                    <FormField
                      id="addressLine1"
                      label="Street address"
                      value={values.addressLine1}
                      onChange={(e) => updateField('addressLine1', e.target.value)}
                      placeholder="14 Chapel Road, Bandra West"
                      autoComplete="street-address"
                      disabled={submitting}
                      rightLabel={<OptionalTag />}
                      error={fieldErrors.addressLine1}
                    />

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <FormField
                        id="addressCity"
                        label="City"
                        value={values.addressCity}
                        onChange={(e) => updateField('addressCity', e.target.value)}
                        placeholder="Mumbai"
                        autoComplete="address-level2"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.addressCity}
                      />

                      <FormField
                        id="addressState"
                        label="State or region"
                        value={values.addressState}
                        onChange={(e) => updateField('addressState', e.target.value)}
                        placeholder="Maharashtra"
                        autoComplete="address-level1"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.addressState}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <FormField
                        id="addressPostalCode"
                        label="Postal code"
                        value={values.addressPostalCode}
                        onChange={(e) => updateField('addressPostalCode', e.target.value)}
                        placeholder="400050 or SW1A 1AA"
                        autoComplete="postal-code"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.addressPostalCode}
                        hint="Any domestic or international postal format."
                      />

                      <FormField
                        id="addressCountry"
                        label="Country"
                        value={values.addressCountry}
                        onChange={(e) => updateField('addressCountry', e.target.value)}
                        placeholder="India"
                        autoComplete="country-name"
                        disabled={submitting}
                        rightLabel={<OptionalTag />}
                        error={fieldErrors.addressCountry}
                        inputProps={{ list: 'smartserve-country-suggestions' }}
                      />
                      <datalist id="smartserve-country-suggestions">
                        {COUNTRY_SUGGESTIONS.map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                )}

                {/* STEP 3 — Preferences & Complete Final Review */}
                {step === 3 && (
                  <div className="space-y-6">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div className="space-y-1.5">
                        <label htmlFor="currency" className="block text-sm font-medium text-ink">
                          Currency
                        </label>
                        <select
                          id="currency"
                          name="currency"
                          value={values.currency}
                          onChange={(e) => updateField('currency', e.target.value)}
                          disabled={submitting}
                          aria-invalid={Boolean(fieldErrors.currency)}
                          className={SELECT_CLASS}
                        >
                          {CURRENCY_OPTIONS.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {fieldErrors.currency && (
                          <p role="alert" className="text-xs font-medium text-[#9A2C1B]">
                            {fieldErrors.currency}
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5 sm:col-span-2">
                        <label htmlFor="timezone" className="block text-sm font-medium text-ink">
                          Timezone
                        </label>
                        <select
                          id="timezone"
                          name="timezone"
                          value={values.timezone}
                          onChange={(e) => updateField('timezone', e.target.value)}
                          disabled={submitting}
                          aria-invalid={Boolean(fieldErrors.timezone)}
                          className={SELECT_CLASS}
                        >
                          {TIMEZONE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {fieldErrors.timezone && (
                          <p role="alert" className="text-xs font-medium text-[#9A2C1B]">
                            {fieldErrors.timezone}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="max-w-xs">
                      <FormField
                        id="taxRatePercent"
                        label="Default tax rate (%)"
                        type="number"
                        value={values.taxRatePercent}
                        onChange={(e) => updateField('taxRatePercent', e.target.value)}
                        placeholder="0"
                        disabled={submitting}
                        error={fieldErrors.taxRatePercent}
                        hint="Defaults to 0%. Enter the rate applicable to your venue — SmartServe does not determine legal tax obligations."
                        inputProps={{ min: 0, max: 100, step: '0.01', inputMode: 'decimal' }}
                      />
                    </div>

                    {/* Complete Final Review Summary */}
                    <div className="rounded-2xl border border-line bg-canvas p-5">
                      <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
                        <h3 className="text-sm font-bold text-ink">Final review</h3>
                        <span className="text-xs text-ink-secondary">
                          Verify all details before creating
                        </span>
                      </div>

                      <div className="mt-4 space-y-4 text-sm">
                        <div className="flex items-start justify-between gap-4 border-b border-line/70 pb-4">
                          <div className="min-w-0 space-y-1">
                            <p className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                              Restaurant &amp; Owner
                            </p>
                            <p className="font-semibold text-ink">
                              {normalizedPreview.restaurantName || '—'}
                            </p>
                            <p className="font-mono text-xs text-ink-secondary">
                              slug: {normalizedPreview.slug || '—'}
                            </p>
                            <p className="text-xs text-ink-secondary">
                              Owner: {normalizedPreview.ownerFullName || '—'}
                              {normalizedPreview.ownerPhone ? ` · ${normalizedPreview.ownerPhone}` : ''}
                            </p>
                            {normalizedPreview.description && (
                              <p className="pt-1 text-xs leading-relaxed text-ink-secondary">
                                {normalizedPreview.description}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => goToStep(1)}
                            disabled={submitting}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-canvas-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:border-line-strong"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            Edit
                          </button>
                        </div>

                        <div className="flex items-start justify-between gap-4 border-b border-line/70 pb-4">
                          <div className="min-w-0 space-y-1">
                            <p className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                              Business Contact &amp; Location
                            </p>
                            <p className="text-xs text-ink">
                              {normalizedPreview.contactEmail || 'No public email set'}
                              {normalizedPreview.contactPhone ? ` · ${normalizedPreview.contactPhone}` : ''}
                            </p>
                            <p className="text-xs text-ink-secondary">
                              {[
                                normalizedPreview.address.line1,
                                normalizedPreview.address.city,
                                normalizedPreview.address.state,
                                normalizedPreview.address.postalCode,
                                normalizedPreview.address.country,
                              ]
                                .filter(Boolean)
                                .join(', ') || 'No street address set yet'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => goToStep(2)}
                            disabled={submitting}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-canvas-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:border-line-strong"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            Edit
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <p className="text-xs text-ink-secondary">Currency</p>
                            <p className="font-mono text-sm font-semibold text-ink">
                              {normalizedPreview.currency}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs text-ink-secondary">Timezone</p>
                            <p className="truncate font-mono text-xs font-semibold text-ink">
                              {normalizedPreview.timezone}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs text-ink-secondary">Default Tax Rate</p>
                            <p className="font-mono text-sm font-semibold text-ink">
                              {normalizedPreview.taxRatePercent}%
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Wizard Footer Actions */}
                <div className="flex flex-col-reverse gap-3 border-t border-line pt-5 sm:flex-row sm:items-center sm:justify-between">
                  {step > 1 ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="lg"
                      onClick={handlePrevious}
                      disabled={submitting || checkingStatus}
                    >
                      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                      <span>Previous</span>
                    </Button>
                  ) : (
                    <Button as={Link} to="/account" variant="ghost" size="lg">
                      Cancel
                    </Button>
                  )}

                  {step < 3 ? (
                    <Button
                      key="wizard-next"
                      type="button"
                      size="lg"
                      onClick={handleNext}
                      disabled={submitting || checkingStatus}
                    >
                      <span>Continue</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : (
                    <Button
                      key="wizard-submit"
                      type="submit"
                      size="lg"
                      disabled={submitting || checkingStatus || hasPayloadMismatch}
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          <span>Creating workspace...</span>
                        </>
                      ) : hasAwaitingAccountSync ? (
                        <>
                          <RefreshCw className="h-4 w-4" aria-hidden="true" />
                          <span>Retry account verification</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          <span>Create restaurant workspace</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </form>
            </div>

            {/* Compact Contextual Setup Summary (Desktop Aside) */}
            <aside
              aria-label="Live setup summary"
              className="hidden space-y-4 lg:col-span-4 lg:block"
            >
              <div className="surface-card p-5">
                <div className="flex items-center gap-2.5 border-b border-line pb-3.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
                    <Building2 className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                      Setup Summary
                    </p>
                    <p className="truncate text-sm font-bold text-ink">
                      {normalizedPreview.restaurantName || 'Your Restaurant'}
                    </p>
                  </div>
                </div>

                <dl className="mt-4 space-y-3 text-xs">
                  <div>
                    <dt className="text-ink-secondary">Public QR URL</dt>
                    <dd className="mt-0.5 truncate font-mono text-ink">
                      smartserve.app/r/{normalizedPreview.slug || 'your-slug'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-secondary">Owner</dt>
                    <dd className="mt-0.5 truncate font-medium text-ink">
                      {normalizedPreview.ownerFullName || 'Not entered yet'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-secondary">Location</dt>
                    <dd className="mt-0.5 truncate font-medium text-ink">
                      {locationSummary || 'India'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
                    <span className="inline-flex items-center gap-1 text-ink-secondary">
                      <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                      Billing &amp; Time
                    </span>
                    <span className="font-mono font-semibold text-ink">
                      {normalizedPreview.currency} · {normalizedPreview.taxRatePercent}%
                    </span>
                  </div>
                </dl>
              </div>

              <div className="rounded-2xl border border-line bg-canvas-subtle/70 p-4 text-xs leading-relaxed text-ink-secondary">
                <p className="font-semibold text-ink">Atomic owner provisioning</p>
                <p className="mt-1">
                  Your profile, restaurant record, and owner role are created in a single
                  PostgreSQL transaction protected by Row Level Security and idempotency keys.
                </p>
              </div>
            </aside>
          </div>
        </div>
      </Container>
    </section>
  );
}
