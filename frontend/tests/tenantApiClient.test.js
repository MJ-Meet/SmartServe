/**
 * SmartServe — Phase 2.3 + 2.3.1 Tenant-Scoped API & Request-Race Tests
 *
 * Deterministically tests initiation-time identity/session/tenant binding,
 * explicit Authorization validation, signed-out initiation protection, direct
 * callable Axios invocation & retry preservation, composed AbortSignals, and
 * both stale resolved and stale rejected tenant response discarding.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

const RESTAURANT_A = '11111111-1111-4111-8111-111111111111';
const RESTAURANT_B = '22222222-2222-4222-8222-222222222222';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const makeJwt = (sub, sessionId = 'sess-1') => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = {};
  if (sub !== undefined) payload.sub = sub;
  if (sessionId !== undefined) payload.session_id = sessionId;
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
};

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

let vite;

test.before(async () => {
  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
});

test.after(async () => {
  await vite.close();
});

test('T1-T5: Initiation-time tenant binding, pending-token workspace/account switches, delayed response discard, and AbortController cancellation', async () => {
  const {
    apiClient,
    registerRestaurantIdProvider,
    registerAuthIdentityProvider,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const { createTenantApiClient } = await vite.ssrLoadModule('/src/services/tenantApiClient.js');

  let currentRestaurantId = RESTAURANT_A;
  let currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
  let workspaceGen = 1;

  const unregRest = registerRestaurantIdProvider(() => currentRestaurantId);
  const unregAuth = registerAuthIdentityProvider(() => currentIdentity);

  try {
    // 1. Request initiated for Restaurant A is never sent with Restaurant B's header
    const captured = [];
    const tokenDeferred1 = createDeferred();
    setAccessTokenProviderForTests(() => tokenDeferred1.promise);

    const mockAdapter = async (config) => {
      captured.push({
        url: config.url,
        headers: { ...config.headers },
        config,
      });
      return {
        data: { ok: true, restaurantHeader: config.headers['X-Restaurant-Id'] },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    };

    const reqAPromise = apiClient.get('/orders', { adapter: mockAdapter });
    currentRestaurantId = RESTAURANT_B;
    tokenDeferred1.resolve(makeJwt(USER_A, 'sess-a1'));
    await reqAPromise;
    assert.equal(captured.at(-1).headers['X-Restaurant-Id'], RESTAURANT_A);

    // 2. Switching workspace while token retrieval is pending rejects stale tenantApiClient response
    currentRestaurantId = RESTAURANT_A;
    workspaceGen = 10;
    const tokenDeferred2 = createDeferred();
    setAccessTokenProviderForTests(() => tokenDeferred2.promise);

    const tenantA = createTenantApiClient({
      restaurantId: RESTAURANT_A,
      getWorkspaceGen: () => workspaceGen,
      expectedWorkspaceGen: 10,
      client: apiClient,
    });

    const tenantReqPending = tenantA.get('/restaurants/current', { adapter: mockAdapter });
    currentRestaurantId = RESTAURANT_B;
    workspaceGen = 11;
    tokenDeferred2.resolve(makeJwt(USER_A, 'sess-a1'));

    await assert.rejects(
      tenantReqPending,
      (err) => err?.code === 'WORKSPACE_CHANGED',
      'Tenant-scoped request must reject with WORKSPACE_CHANGED when workspace changes while token is pending'
    );

    // 3. Switching account while token retrieval is pending rejects with AUTH_IDENTITY_CHANGED
    const tokenDeferred3 = createDeferred();
    setAccessTokenProviderForTests(() => tokenDeferred3.promise);
    const adapterCallsBefore = captured.length;
    currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
    currentRestaurantId = RESTAURANT_A;

    const reqDuringAccountSwitch = apiClient.get('/orders', { adapter: mockAdapter });
    currentIdentity = { userId: USER_B, sessionId: 'sess-b1' };
    tokenDeferred3.resolve(makeJwt(USER_B, 'sess-b1'));

    await assert.rejects(
      reqDuringAccountSwitch,
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED',
      'Request initiated under User A must fail closed when account switches to User B'
    );
    assert.equal(captured.length, adapterCallsBefore);

    // 4. Delayed successful response from Restaurant A after entering Restaurant B is discarded
    currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
    setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-a1'));
    workspaceGen = 20;
    const delayedResponse = createDeferred();

    const tenantADelayed = createTenantApiClient({
      restaurantId: RESTAURANT_A,
      getWorkspaceGen: () => workspaceGen,
      expectedWorkspaceGen: 20,
      client: apiClient,
    });

    const inFlightA = tenantADelayed.get('/orders', {
      adapter: async (config) => {
        await delayedResponse.promise;
        return { data: { orders: ['stale-A'] }, status: 200, statusText: 'OK', headers: {}, config };
      },
    });

    workspaceGen = 21;
    delayedResponse.resolve();

    await assert.rejects(
      inFlightA,
      (err) => err?.code === 'WORKSPACE_CHANGED',
      'Delayed Restaurant A response must be rejected after entering Restaurant B'
    );

    // 5. Delayed REJECTED response (e.g. 500) from Restaurant A after entering B is discarded as WORKSPACE_CHANGED,
    //    whereas a legitimate 422 error for the CURRENT workspace is preserved intact!
    workspaceGen = 25;
    const delayedErrDef = createDeferred();
    const tenantAErr = createTenantApiClient({
      restaurantId: RESTAURANT_A,
      getWorkspaceGen: () => workspaceGen,
      expectedWorkspaceGen: 25,
      client: apiClient,
    });

    const inFlightAErr = tenantAErr.get('/orders', {
      adapter: async () => {
        await delayedErrDef.promise;
        const err = new Error('Restaurant A exploded');
        err.response = { status: 500, data: { error: { code: 'INTERNAL_ERROR', message: 'Boom A' } } };
        throw err;
      },
    });

    workspaceGen = 26;
    delayedErrDef.resolve();

    await assert.rejects(
      inFlightAErr,
      (err) => err?.code === 'WORKSPACE_CHANGED' && err?.isCanceled === true,
      'Stale rejected response from Restaurant A must be masked as WORKSPACE_CHANGED after switch'
    );

    const tenantBCurrent = createTenantApiClient({
      restaurantId: RESTAURANT_B,
      getWorkspaceGen: () => workspaceGen,
      expectedWorkspaceGen: 26,
      client: apiClient,
    });

    await assert.rejects(
      tenantBCurrent.get('/orders', {
        adapter: async () => {
          const err = new Error('Validation failed');
          err.response = { status: 422, data: { error: { code: 'VALIDATION_ERROR', message: 'Invalid field' } } };
          throw err;
        },
      }),
      (err) => err?.status === 422 && err?.code === 'VALIDATION_ERROR',
      'Legitimate errors on the current workspace must be preserved'
    );
  } finally {
    setAccessTokenProviderForTests(null);
    unregRest();
    unregAuth();
  }
});

test('T6-T14: Composed caller+workspace AbortSignals, session_id token mismatch, signed-out initiation, explicit Authorization mismatch, direct apiClient(), and retry preservation', async () => {
  const {
    apiClient,
    registerRestaurantIdProvider,
    registerAuthIdentityProvider,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const { createTenantApiClient } = await vite.ssrLoadModule('/src/services/tenantApiClient.js');

  let currentRestaurantId = RESTAURANT_A;
  let currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };

  const unregRest = registerRestaurantIdProvider(() => currentRestaurantId);
  const unregAuth = registerAuthIdentityProvider(() => currentIdentity);
  setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-a1'));

  const captured = [];
  const mockAdapter = async (config) => {
    captured.push({ url: config.url, baseURL: config.baseURL, headers: { ...config.headers }, config });
    return { data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config };
  };

  try {
    // 6. Combined caller + workspace AbortSignals: workspace abort cancels even when caller provides config.signal
    const wsAbort1 = new AbortController();
    const callerAbort1 = new AbortController();
    const tenantCombined1 = createTenantApiClient({
      restaurantId: RESTAURANT_A,
      getWorkspaceGen: () => 1,
      expectedWorkspaceGen: 1,
      signal: wsAbort1.signal,
      client: apiClient,
    });

    let seenSignal1 = null;
    const reqCombined1 = tenantCombined1.get('/orders', {
      signal: callerAbort1.signal,
      adapter: (config) =>
        new Promise((_resolve, reject) => {
          seenSignal1 = config.signal;
          config.signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.code = 'ERR_CANCELED';
            reject(err);
          });
        }),
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.ok(seenSignal1, 'Composed signal must reach adapter');
    assert.equal(seenSignal1.aborted, false);
    wsAbort1.abort();
    assert.equal(seenSignal1.aborted, true, 'Workspace signal abort must abort combined signal even when caller supplied config.signal');
    await assert.rejects(reqCombined1, (err) => err?.code === 'WORKSPACE_CHANGED');

    // Caller abort cancels its own request while leaving workspace signal intact
    const wsAbort2 = new AbortController();
    const callerAbort2 = new AbortController();
    const tenantCombined2 = createTenantApiClient({
      restaurantId: RESTAURANT_A,
      getWorkspaceGen: () => 1,
      expectedWorkspaceGen: 1,
      signal: wsAbort2.signal,
      client: apiClient,
    });

    const reqCombined2 = tenantCombined2.get('/orders', {
      signal: callerAbort2.signal,
      adapter: (config) =>
        new Promise((_resolve, reject) => {
          config.signal.addEventListener('abort', () => {
            const err = new Error('caller canceled');
            err.name = 'CanceledError';
            err.code = 'ERR_CANCELED';
            reject(err);
          });
        }),
    });

    await new Promise((r) => setTimeout(r, 15));
    callerAbort2.abort();
    assert.equal(wsAbort2.signal.aborted, false, 'Caller abort must NOT abort workspace signal');
    await assert.rejects(reqCombined2, (err) => err?.code === 'ERR_CANCELED');

    // 7. Delayed token retrieval returning DIFFERENT session_id for the SAME user -> AUTH_IDENTITY_CHANGED
    const delayedSessTok = createDeferred();
    setAccessTokenProviderForTests(() => delayedSessTok.promise);
    const callsBeforeSess = captured.length;
    const reqSameUserOtherSess = apiClient.get('/restaurants/current', { adapter: mockAdapter });
    delayedSessTok.resolve(makeJwt(USER_A, 'sess-a2-different'));

    await assert.rejects(
      reqSameUserOtherSess,
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED',
      'Token with different session_id for same user must be rejected'
    );
    assert.equal(captured.length, callsBeforeSess);

    // 8. Missing/ambiguous session binding on authenticated identity -> AUTH_BINDING_MISSING
    currentIdentity = { userId: USER_A, sessionId: null };
    setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-a1'));
    await assert.rejects(
      apiClient.get('/restaurants/current', { adapter: mockAdapter }),
      (err) => err?.code === 'AUTH_BINDING_MISSING'
    );

    // 9. Request initiated while SIGNED OUT, followed by sign-in -> NEVER silently attaches new user's token
    currentIdentity = null;
    currentRestaurantId = null;
    setAccessTokenProviderForTests(async () => makeJwt(USER_B, 'sess-b1'));
    const signedOutReq = apiClient.get('/health', { adapter: mockAdapter });
    // User B signs in immediately before microtask interceptor runs
    currentIdentity = { userId: USER_B, sessionId: 'sess-b1' };
    await signedOutReq;
    assert.equal(
      captured.at(-1).headers.Authorization,
      undefined,
      'Request initiated while signed out must NEVER acquire a subsequently signed-in user token'
    );

    // Explicit Authorization header on signed-out initiation -> rejected
    currentIdentity = null;
    await assert.rejects(
      apiClient.get('/me', {
        adapter: mockAdapter,
        headers: { Authorization: `Bearer ${makeJwt(USER_B, 'sess-b1')}` },
      }),
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED'
    );

    // 10. Explicit Authorization header identity/session mismatch -> rejected consistently
    currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
    await assert.rejects(
      apiClient.get('/me', {
        adapter: mockAdapter,
        headers: { Authorization: `Bearer ${makeJwt(USER_B, 'sess-b1')}` },
      }),
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED'
    );
    await assert.rejects(
      apiClient.get('/me', {
        adapter: mockAdapter,
        headers: { Authorization: `Bearer ${makeJwt(USER_A, 'sess-a2')}` },
      }),
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED'
    );
    // Matching explicit Authorization succeeds cleanly
    await apiClient.get('/me', {
      adapter: mockAdapter,
      headers: { Authorization: `Bearer ${makeJwt(USER_A, 'sess-a1')}` },
    });
    assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);
    assert.ok(String(captured.at(-1).headers.Authorization).startsWith('Bearer '));

    // 11. Direct callable invocation `apiClient(config)` binds synchronously & retry preserves original tenant/identity
    currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
    currentRestaurantId = RESTAURANT_A;
    setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-a1'));

    const directPromise = apiClient({ method: 'GET', url: '/orders', adapter: mockAdapter });
    currentRestaurantId = RESTAURANT_B;
    await directPromise;
    const stampedConfig = captured.at(-1).config;
    assert.equal(
      captured.at(-1).headers['X-Restaurant-Id'],
      RESTAURANT_A,
      'Direct callable apiClient(config) must synchronously capture initiating Restaurant A'
    );

    // Retry reusing stampedConfig while global restaurant is now B preserves Restaurant A!
    await apiClient.request(stampedConfig);
    assert.equal(
      captured.at(-1).headers['X-Restaurant-Id'],
      RESTAURANT_A,
      'Retry reusing stamped Axios config must preserve original Restaurant A'
    );

    // Retry reusing stampedConfig AFTER session changed to S2 is rejected!
    currentIdentity = { userId: USER_A, sessionId: 'sess-a2' };
    await assert.rejects(
      apiClient.request(stampedConfig),
      (err) => err?.code === 'AUTH_IDENTITY_CHANGED',
      'Retry reusing old-session config after session replacement must fail closed'
    );

    // 12. Account-level omission, external-origin stripping, and caller baseURL override protection
    currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
    currentRestaurantId = RESTAURANT_B;
    setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-a1'));

    for (const pathUrl of ['/me', '/health', '/restaurants/onboard', '/invitations/accept']) {
      await apiClient.get(pathUrl, { adapter: mockAdapter });
      assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);
    }

    await apiClient.get('https://evil.example.com/exfiltrate', {
      adapter: mockAdapter,
      headers: {
        authorization: `Bearer ${makeJwt(USER_A, 'sess-a1')}`,
        'x-restaurant-id': RESTAURANT_A,
        'Idempotency-Key': 'idem-leak',
      },
    });
    assert.equal(captured.at(-1).headers.Authorization, undefined);
    assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);
    assert.equal(captured.at(-1).headers['Idempotency-Key'], undefined);

    await apiClient.get('/restaurants/current', {
      baseURL: 'https://attacker.example.com/api',
      adapter: mockAdapter,
      headers: {
        Authorization: `Bearer ${makeJwt(USER_A, 'sess-a1')}`,
        'X-Restaurant-Id': RESTAURANT_A,
        'Idempotency-Key': 'idem-123',
      },
    });
    assert.equal(captured.at(-1).headers.Authorization, undefined);
    assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);
    assert.equal(captured.at(-1).headers['Idempotency-Key'], undefined);
  } finally {
    setAccessTokenProviderForTests(null);
    unregRest();
    unregAuth();
  }
});
