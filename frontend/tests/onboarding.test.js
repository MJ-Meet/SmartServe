import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, '..');

let vite;

test.before(async () => {
  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
});

test.after(async () => {
  if (vite) await vite.close();
});

test('O1: Onboarding validation, slug generation, international fields, and canonical payload fingerprints', async () => {
  const {
    generateSlugFromName,
    validateStep1,
    validateStep2,
    validateStep3,
    buildNormalizedOnboardingRequest,
    computePayloadFingerprint,
    readPendingOnboardingState,
    writePendingOnboardingState,
    clearPendingOnboardingState,
    PENDING_ONBOARDING_STORAGE_KEY,
  } = await vite.ssrLoadModule('/src/utils/onboardingValidation.js');

  assert.equal(generateSlugFromName('The Saffron Hearth & Bar!'), 'the-saffron-hearth-bar');
  assert.equal(generateSlugFromName('  Café   Lumière  '), 'cafe-lumiere');

  // Step 1 rejects invalid values
  const s1Errs = validateStep1({
    ownerFullName: 'A',
    ownerPhone: 'abc',
    restaurantName: 'X',
    slug: '-bad--slug-',
    description: 'a'.repeat(501),
  });
  assert.ok(s1Errs.ownerFullName);
  assert.ok(s1Errs.ownerPhone);
  assert.ok(s1Errs.restaurantName);
  assert.ok(s1Errs.slug);
  assert.ok(s1Errs.description);

  // Step 2 supports international formats without hardcoding Indian phone/postal masks
  assert.deepEqual(
    validateStep2({
      contactEmail: 'bonjour@lumiere.fr',
      contactPhone: '+33 1 42 68 53 00',
      addressLine1: '10 Rue de Rivoli',
      addressCity: 'Paris',
      addressState: 'Île-de-France',
      addressPostalCode: '75004',
      addressCountry: 'France',
    }),
    {}
  );
  assert.ok(validateStep2({ contactEmail: 'bad-email' }).contactEmail);

  // Step 3 defaults, bounds & supported-currency allow-list
  assert.deepEqual(
    validateStep3({ currency: 'INR', timezone: 'Asia/Kolkata', taxRatePercent: '0' }),
    {}
  );
  assert.ok(validateStep3({ currency: 'INVALID', timezone: 'Mars/Phobos', taxRatePercent: '120' }).currency);
  assert.ok(validateStep3({ currency: 'ZZZ', timezone: 'Asia/Kolkata', taxRatePercent: '0' }).currency, 'Unsupported 3-letter currency must fail');
  assert.ok(validateStep3({ currency: 'USD', timezone: 'Mars/Phobos', taxRatePercent: '5' }).timezone);
  assert.ok(validateStep3({ currency: 'USD', timezone: 'UTC', taxRatePercent: '-1' }).taxRatePercent);

  // Equivalent normalized inputs produce identical cryptographic SHA-256 digests with ZERO raw PII
  const fpA = await computePayloadFingerprint(
    buildNormalizedOnboardingRequest({
      ownerFullName: '  Aarav Mehta ',
      ownerPhone: '+91 98765 43210',
      restaurantName: 'Saffron Hearth',
      slug: '  Saffron   Hearth ',
      contactEmail: 'INFO@SAFFRON.IN',
      currency: 'inr',
      timezone: 'Asia/Kolkata',
      taxRatePercent: '5',
    })
  );
  const fpB = await computePayloadFingerprint(
    buildNormalizedOnboardingRequest({
      ownerFullName: 'Aarav Mehta',
      ownerPhone: '+91 98765 43210',
      restaurantName: 'Saffron Hearth',
      slug: 'saffron-hearth',
      contactEmail: 'info@saffron.in',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: '5.00',
    })
  );
  const fpDifferent = await computePayloadFingerprint(
    buildNormalizedOnboardingRequest({
      ownerFullName: 'Aarav Mehta',
      restaurantName: 'Different Restaurant',
      slug: 'different-restaurant',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: '5',
    })
  );
  assert.match(fpA, /^[0-9a-f]{64}$/, 'Fingerprint must be a 64-char hex SHA-256 digest');
  assert.equal(fpA, fpB);
  assert.notEqual(fpA, fpDifferent);
  assert.equal(fpA.includes('Aarav'), false);
  assert.equal(fpA.includes('Saffron'), false);
  assert.equal(fpA.includes('98765'), false);

  // Account-scoped pending state: legacy raw-JSON scrub, submitting->uncertain promotion, user isolation
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    // Legacy raw JSON record -> PII scrubbed immediately while preserving requestId as uncertain
    store.set(
      PENDING_ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        userId: 'user-A',
        requestId: '11111111-1111-4111-8111-111111111111',
        payloadFingerprint: '{"ownerFullName":"Aarav Mehta","ownerPhone":"+919876543210"}',
        uncertainOutcome: false,
      })
    );
    const migrated = readPendingOnboardingState('user-A');
    assert.equal(migrated?.requestId, '11111111-1111-4111-8111-111111111111');
    assert.equal(migrated?.state, 'uncertain');
    assert.equal(migrated?.payloadFingerprint, null);
    assert.equal(migrated?.legacyMigrated, true);
    assert.equal(store.get(PENDING_ONBOARDING_STORAGE_KEY).includes('Aarav'), false);

    // Interrupted `submitting` state restored as `uncertain`
    writePendingOnboardingState({
      userId: 'user-A',
      requestId: '11111111-1111-4111-8111-111111111111',
      payloadFingerprint: fpA,
      state: 'submitting',
    });
    const restoredSubmitting = readPendingOnboardingState('user-A');
    assert.equal(restoredSubmitting?.state, 'uncertain');
    assert.equal(restoredSubmitting?.payloadFingerprint, fpA);

    // Scoped clear for wrong user does NOT wipe user-A's record
    clearPendingOnboardingState('user-B', '11111111-1111-4111-8111-111111111111');
    assert.ok(store.has(PENDING_ONBOARDING_STORAGE_KEY));

    // Reading as user-B clears mismatched record
    assert.equal(readPendingOnboardingState('user-B'), null, 'Mismatched user must clear pending state');
    assert.equal(store.has(PENDING_ONBOARDING_STORAGE_KEY), false);
    clearPendingOnboardingState();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('O2: normalizeOnboardingError classifies definite rejections vs uncertain retryable outcomes', async () => {
  const { normalizeOnboardingError } = await vite.ssrLoadModule('/src/services/onboardingService.js');

  const dupSlug = normalizeOnboardingError({
    response: { status: 409, data: { error: { code: 'DUPLICATE_SLUG', message: 'dup' } } },
  });
  assert.equal(dupSlug.outcome, 'definite_rejection');
  assert.ok(dupSlug.fieldErrors?.slug);

  // Also test apiClient's normalized Error shape (status/code/details directly on Error, no .response)
  const apiClientDupSlug = Object.assign(new Error('This restaurant URL slug is already in use.'), {
    status: 409,
    code: 'DUPLICATE_SLUG',
    details: null,
    serverMessage: 'This restaurant URL slug is already in use.',
  });
  const parsedClientDup = normalizeOnboardingError(apiClientDupSlug);
  assert.equal(parsedClientDup.outcome, 'definite_rejection');
  assert.equal(parsedClientDup.code, 'DUPLICATE_SLUG');
  assert.ok(parsedClientDup.fieldErrors?.slug);

  const apiClientRolling = Object.assign(new Error('Rolling limit'), {
    status: 429,
    code: 'ROLLING_CREATION_QUOTA_EXCEEDED',
    details: { retryAfterSeconds: 600 },
    retryAfterSeconds: 600,
    serverMessage: 'Rolling limit',
  });
  const parsedClientRolling = normalizeOnboardingError(apiClientRolling);
  assert.equal(parsedClientRolling.outcome, 'definite_rejection');
  assert.equal(parsedClientRolling.retryAfterSeconds, 600);

  const rolling = normalizeOnboardingError({
    response: {
      status: 429,
      headers: { 'retry-after': '1800' },
      data: { error: { code: 'ROLLING_CREATION_QUOTA_EXCEEDED', details: { retryAfterSeconds: 1800 } } },
    },
  });
  assert.equal(rolling.outcome, 'definite_rejection');
  assert.equal(rolling.retryAfterSeconds, 1800);
  assert.match(rolling.message, /30 minutes/i);

  const lifetime = normalizeOnboardingError({
    response: { status: 403, data: { error: { code: 'LIFETIME_CREATION_QUOTA_EXCEEDED' } } },
  });
  assert.equal(lifetime.outcome, 'definite_rejection');

  const netErr = normalizeOnboardingError(new Error('Network Error'));
  assert.equal(netErr.outcome, 'uncertain');

  const srv503 = normalizeOnboardingError({
    response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } },
  });
  assert.equal(srv503.outcome, 'uncertain');

  const conc409 = normalizeOnboardingError({
    response: { status: 409, data: { error: { code: 'CONCURRENT_MODIFICATION' } } },
  });
  assert.equal(conc409.outcome, 'uncertain');

  // Idempotency conflict proves the request_id was already associated with another payload -> uncertain!
  const idemConflict = normalizeOnboardingError({
    status: 409,
    code: 'IDEMPOTENCY_KEY_CONFLICT',
  });
  assert.equal(idemConflict.outcome, 'uncertain');

  // 401 or 429 during retry of an earlier uncertain submission MUST remain uncertain!
  const retry401 = normalizeOnboardingError(
    { status: 401, code: 'UNAUTHORIZED' },
    { wasUncertain: true }
  );
  assert.equal(retry401.outcome, 'uncertain');

  const retry429 = normalizeOnboardingError(
    { status: 429, code: 'ONBOARDING_RATE_LIMITED', retryAfterSeconds: 60 },
    { wasUncertain: true }
  );
  assert.equal(retry429.outcome, 'uncertain');
});

test('O3: OnboardingEligibleRoute enforces eligibility and OnboardingSuccessPage never fabricates restaurants', async () => {
  const { StaticRouter, Routes, Route } = await vite.ssrLoadModule('react-router');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { OnboardingEligibleRoute } = await vite.ssrLoadModule('/src/components/auth/RouteGuards.jsx');
  const { OnboardingSuccessPage } = await vite.ssrLoadModule('/src/pages/OnboardingSuccessPage.jsx');

  const renderGuard = (authValue) =>
    renderToStaticMarkup(
      React.createElement(
        AuthContext.Provider,
        { value: authValue },
        React.createElement(
          StaticRouter,
          { location: '/onboarding' },
          React.createElement(
            Routes,
            null,
            React.createElement(
              Route,
              { element: React.createElement(OnboardingEligibleRoute) },
              React.createElement(
                Route,
                { path: '/onboarding', element: React.createElement('div', null, 'ONBOARDING_WIZARD_VISIBLE') }
              )
            ),
            React.createElement(Route, { path: '/login', element: React.createElement('div', null, 'LOGIN_PAGE') }),
            React.createElement(Route, { path: '/reset-password', element: React.createElement('div', null, 'RESET_PAGE') })
          )
        )
      )
    );

  // Eligible profile_missing + confirmed email -> permitted
  const eligibleHtml = renderGuard({
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    accountLoading: false,
    accountError: null,
    accountStatus: 'profile_missing',
    account: { authUser: { id: 'u1', email: 'a@b.com', emailConfirmed: true } },
    refreshAccount: () => {},
    signOut: async () => {},
  });
  assert.match(eligibleHtml, /ONBOARDING_WIZARD_VISIBLE/);

  // Background refreshAccount() while account is already loaded MUST keep OnboardingPage mounted
  const bgRefreshHtml = renderGuard({
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    accountLoading: true,
    accountError: null,
    accountStatus: 'profile_missing',
    account: { authUser: { id: 'u1', email: 'a@b.com', emailConfirmed: true } },
    refreshAccount: () => {},
    signOut: async () => {},
  });
  assert.match(
    bgRefreshHtml,
    /ONBOARDING_WIZARD_VISIBLE/,
    'Background accountLoading revalidation must not unmount OnboardingPage'
  );

  // Unconfirmed email -> blocked
  const unconfHtml = renderGuard({
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    accountLoading: false,
    accountError: null,
    accountStatus: 'profile_missing',
    account: { authUser: { id: 'u1', email: 'a@b.com', emailConfirmed: false } },
    refreshAccount: () => {},
    signOut: async () => {},
  });
  assert.doesNotMatch(unconfHtml, /ONBOARDING_WIZARD_VISIBLE/);
  assert.match(unconfHtml, /Confirm your email first/i);

  // Deactivated profile -> blocked
  const deactHtml = renderGuard({
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    accountLoading: false,
    accountError: null,
    accountStatus: 'profile_deactivated',
    account: { authUser: { id: 'u1', email: 'a@b.com', emailConfirmed: true } },
    refreshAccount: () => {},
    signOut: async () => {},
  });
  assert.doesNotMatch(deactHtml, /ONBOARDING_WIZARD_VISIBLE/);
  assert.match(deactHtml, /Onboarding unavailable/i);

  // Active recovery flow -> blocked
  const recHtml = renderGuard({
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: true,
    accountLoading: false,
    accountError: null,
    accountStatus: 'active_no_restaurants',
    account: { authUser: { id: 'u1', email: 'a@b.com', emailConfirmed: true } },
    refreshAccount: () => {},
    signOut: async () => {},
  });
  assert.doesNotMatch(recHtml, /ONBOARDING_WIZARD_VISIBLE/);

  // OnboardingSuccessPage refuses to fabricate restaurant when /api/me has no matching membership
  const unverifiedSuccessHtml = renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: { id: 'u1' },
          accountStatus: 'active_no_restaurants',
          memberships: [],
          accountLoading: false,
          accountError: null,
          refreshAccount: () => {},
        },
      },
      React.createElement(
        StaticRouter,
        { location: '/onboarding/success?restaurantId=fake-id' },
        React.createElement(OnboardingSuccessPage)
      )
    )
  );
  assert.match(unverifiedSuccessHtml, /No newly created restaurant found/i);

  // OnboardingSuccessPage displays verified membership from GET /api/me
  const verifiedSuccessHtml = renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: { id: 'u1' },
          accountStatus: 'active_with_restaurants',
          memberships: [
            {
              id: 'm1',
              restaurantId: 'rest-99',
              role: 'owner',
              restaurant: { id: 'rest-99', name: 'Copper Tandoor', slug: 'copper-tandoor', isActive: true },
            },
          ],
          accountLoading: false,
          accountError: null,
          refreshAccount: () => {},
        },
      },
      React.createElement(
        StaticRouter,
        { location: '/onboarding/success?restaurantId=rest-99' },
        React.createElement(OnboardingSuccessPage)
      )
    )
  );
  assert.match(verifiedSuccessHtml, /Copper Tandoor/);
  assert.match(verifiedSuccessHtml, /copper-tandoor/);
});
