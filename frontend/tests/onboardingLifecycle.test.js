/**
 * SmartServe — Mounted Dynamic <OnboardingPage> Submission & Identity-Isolation Tests
 *
 * Mounts the real `<OnboardingPage>` inside `MemoryRouter` + `AuthContext.Provider`
 * using `react-dom/client` (`createRoot`) and deferred promises to exercise all
 * 8 dynamic async scenarios required in Phase 2.2.1 Section 4:
 *   OD1. Logout during in-flight submission (abort + stale success ignored + no post-logout nav)
 *   OD2. User A -> User B transition during in-flight submission (abort + stale success/error ignored + User B storage/state untouched)
 *   OD3. Delayed failed response after identity change ignored cleanly
 *   OD4. Reload/remount during in-flight submission restores `uncertain` with preserved requestId & status reconciliation
 *   OD5. Lost response (network failure) -> `uncertain` -> "Retry safely (same request)" reuses exact requestId & succeeds
 *   OD6. Changed payload during `uncertain` outcome blocks silent new request & preserves original requestId
 *   OD7. Successful provisioning followed by GET /api/me failure preserves requestId & retries /api/me without re-posting
 *   OD8. Temporary 401/429 rejection during retry of an earlier uncertain request keeps `uncertain` & original requestId
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, '..');

const makeFakeJwt = (payload) => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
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

// Lightweight zero-dependency DOM shim sufficient for React 18 createRoot + form events
const installMiniDom = () => {
  class MiniNode {
    constructor(nodeType, tagName = null, text = '') {
      this.nodeType = nodeType;
      this.tagName = tagName ? tagName.toUpperCase() : undefined;
      this.nodeName = this.tagName || (nodeType === 3 ? '#text' : '#comment');
      this.childNodes = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.style = {};
      this._listeners = new Map();
      this._text = text;
      this.value = '';
      this.disabled = false;
      this.type = '';
      this.ownerDocument = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get options() { return this.childNodes.filter((c) => c.tagName === 'OPTION'); }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get nodeValue() { return this._text; }
    set nodeValue(v) { this._text = String(v ?? ''); }
    get textContent() {
      if (this.nodeType === 3) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [];
      if (v) this.appendChild(this.ownerDocument.createTextNode(String(v)));
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      if (idx === -1) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'name') this.name = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'disabled') this.disabled = true;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'disabled') this.disabled = false;
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
    focus() {}
    blur() {}
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  const ss = new Map();
  const doc = {
    nodeType: 9,
    nodeName: '#document',
    documentElement: null,
    body: null,
    activeElement: null,
    title: 'SmartServe',
    createElement(tag) {
      const n = new MiniNode(1, tag);
      n.ownerDocument = doc;
      return n;
    },
    createElementNS(_ns, tag) { return this.createElement(tag); },
    createTextNode(text) {
      const n = new MiniNode(3, null, text);
      n.ownerDocument = doc;
      return n;
    },
    createComment(text) {
      const n = new MiniNode(8, null, text);
      n.ownerDocument = doc;
      return n;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    location: { origin: 'http://localhost:5173', pathname: '/onboarding', search: '', hash: '' },
    navigator: { userAgent: 'node-test' },
    sessionStorage: {
      getItem: (k) => (ss.has(k) ? ss.get(k) : null),
      setItem: (k, v) => ss.set(k, String(v)),
      removeItem: (k) => ss.delete(k),
      clear: () => ss.clear(),
    },
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    addEventListener() {},
    removeEventListener() {},
    Event: globalThis.Event || class Event {},
    HTMLIFrameElement: class HTMLIFrameElement {},
  };
  doc.defaultView = win;

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.self = win;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  return { doc, win, ss };
};

const flush = async (ticks = 8) => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 8));
  }
};

const waitUntil = async (predicate, timeoutMs = 1500) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
};

const walkNodes = (root, predicate, acc = []) => {
  if (!root) return acc;
  if (predicate(root)) acc.push(root);
  for (const child of root.childNodes || []) {
    walkNodes(child, predicate, acc);
  }
  return acc;
};

const getReactProps = (node) => {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key ? node[key] : null;
};

const setInputValue = (container, id, value) => {
  const el = walkNodes(container, (n) => n.id === id)[0];
  assert.ok(el, `Could not find input #${id}`);
  el.value = value;
  const props = getReactProps(el);
  assert.ok(props?.onChange, `Input #${id} missing React onChange`);
  props.onChange({ target: { value, id } });
};

const clickButtonByText = (container, regex) => {
  const btn = walkNodes(
    container,
    (n) => n.tagName === 'BUTTON' && regex.test(n.textContent || '')
  )[0];
  assert.ok(btn, `Could not find button matching ${regex} in: ${container.textContent}`);
  const props = getReactProps(btn);
  assert.ok(!props?.disabled, `Button matching ${regex} is disabled`);
  if (props?.onClick) {
    props.onClick({ preventDefault() {} });
  } else if (props?.type === 'submit') {
    const form = walkNodes(container, (n) => n.tagName === 'FORM')[0];
    getReactProps(form)?.onSubmit?.({ preventDefault() {} });
  }
};

const submitForm = (container) => {
  const form = walkNodes(container, (n) => n.tagName === 'FORM')[0];
  assert.ok(form, 'Could not find <form>');
  getReactProps(form)?.onSubmit?.({ preventDefault() {} });
};

let vite;
let createRoot;
let dom;
let AuthContext;
let OnboardingPage;
let PENDING_ONBOARDING_STORAGE_KEY;
let MemoryRouter;
let Routes;
let Route;
let useLocation;

test.before(async () => {
  dom = installMiniDom();
  ({ createRoot } = await import('react-dom/client'));

  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  ({ MemoryRouter, Routes, Route, useLocation } = await vite.ssrLoadModule('react-router'));
  ({ AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx'));
  ({ OnboardingPage } = await vite.ssrLoadModule('/src/pages/OnboardingPage.jsx'));
  ({ PENDING_ONBOARDING_STORAGE_KEY } = await vite.ssrLoadModule('/src/utils/onboardingValidation.js'));
});

test.after(async () => {
  if (vite) await vite.close();
});

const makeAuthValue = ({ userId, sessionId, fullName, refreshAccount }) => ({
  user: userId
    ? { id: userId, email: `${userId}@local.test`, user_metadata: { full_name: fullName } }
    : null,
  session: userId
    ? {
        user: { id: userId },
        access_token: makeFakeJwt({ sub: userId, session_id: sessionId }),
      }
    : null,
  profile: userId ? { id: userId, fullName, phone: '' } : null,
  memberships: [],
  refreshAccount,
});

const mountWizard = async ({ initialAuth, submitFn, checkStatusFn }) => {
  let currentPath = '/onboarding';
  let setExternalAuth = null;

  function LocationSpy() {
    const loc = useLocation();
    currentPath = `${loc.pathname}${loc.search}`;
    return null;
  }

  function Wrapper() {
    const [authState, setAuthState] = React.useState(initialAuth);
    setExternalAuth = setAuthState;
    return React.createElement(
      AuthContext.Provider,
      { value: authState },
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/onboarding'] },
        React.createElement(LocationSpy),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/onboarding',
            element: React.createElement(OnboardingPage, {
              submitOnboardingOverride: submitFn,
              checkStatusOverride: checkStatusFn,
            }),
          }),
          React.createElement(Route, {
            path: '/onboarding/success',
            element: React.createElement('div', null, 'SUCCESS_ROUTE_MOUNTED'),
          })
        )
      )
    );
  }

  const container = dom.doc.createElement('div');
  const root = createRoot(container);
  root.render(React.createElement(Wrapper));
  await flush();

  const advanceToStep3 = async (restaurantName = 'Saffron Hearth', slug = 'saffron-hearth') => {
    setInputValue(container, 'restaurantName', restaurantName);
    setInputValue(container, 'slug', slug);
    await flush(3);
    clickButtonByText(container, /Continue/i);
    await flush(3);
    clickButtonByText(container, /Continue/i);
    await flush(5);
  };

  return {
    container,
    getPath: () => currentPath,
    setAuth: async (next) => {
      setExternalAuth(next);
      await flush(5);
    },
    advanceToStep3,
    unmount: async () => {
      root.unmount();
      await flush(3);
    },
  };
};

test('OD1 & OD2 & OD3: Logout and User A -> User B transitions abort in-flight onboarding and ignore delayed success/failure', async () => {
  dom.ss.clear();

  // --- OD1: Logout during submission ---
  const dLogout = createDeferred();
  let capturedSignal1 = null;
  let refreshCalls1 = 0;

  const h1 = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-A',
      sessionId: 'sess-A1',
      fullName: 'Alice Owner',
      refreshAccount: async () => {
        refreshCalls1 += 1;
        return null;
      },
    }),
    submitFn: async (_payload, { signal }) => {
      capturedSignal1 = signal;
      return dLogout.promise;
    },
    checkStatusFn: async () => ({ status: 'not_found' }),
  });

  await h1.advanceToStep3();
  submitForm(h1.container);
  await waitUntil(() => Boolean(capturedSignal1));
  assert.ok(capturedSignal1 && !capturedSignal1.aborted);

  // User logs out while submission is still in flight
  await h1.setAuth(makeAuthValue({ userId: null, sessionId: null, fullName: '', refreshAccount: async () => null }));
  assert.equal(capturedSignal1.aborted, true, 'Logout must abort obsolete onboarding HTTP request');

  // Delayed success arrives after logout -> MUST be ignored (zero navigation, zero refreshAccount)
  dLogout.resolve({
    restaurant: { id: 'rest-late-1', name: 'Saffron Hearth', slug: 'saffron-hearth' },
    idempotentReplay: false,
  });
  await flush(5);
  assert.equal(h1.getPath(), '/onboarding', 'Post-logout delayed success must NOT navigate to /onboarding/success');
  assert.equal(refreshCalls1, 0);
  await h1.unmount();

  // --- OD2 & OD3: User A -> User B transition (delayed success AND delayed failure ignored) ---
  dom.ss.clear();
  const dUserASuccess = createDeferred();
  let signalA = null;
  let userBRefreshCalls = 0;

  const h2 = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-A',
      sessionId: 'sess-A1',
      fullName: 'Alice Owner',
      refreshAccount: async () => null,
    }),
    submitFn: async (_payload, { signal }) => {
      signalA = signal;
      return dUserASuccess.promise;
    },
    checkStatusFn: async () => ({ status: 'not_found' }),
  });

  await h2.advanceToStep3('Alice Cafe', 'alice-cafe');
  submitForm(h2.container);
  await waitUntil(() => Boolean(signalA));
  assert.ok(signalA && !signalA.aborted);

  // Direct User A -> User B switch while User A's request is in flight
  await h2.setAuth(
    makeAuthValue({
      userId: 'user-B',
      sessionId: 'sess-B1',
      fullName: 'Bob Owner',
      refreshAccount: async () => {
        userBRefreshCalls += 1;
        return null;
      },
    })
  );
  assert.equal(signalA.aborted, true, 'Identity change must abort User A request');

  // Delayed User A success resolves -> User B must NOT navigate or have storage mutated
  dUserASuccess.resolve({
    restaurant: { id: 'rest-alice', name: 'Alice Cafe', slug: 'alice-cafe' },
    idempotentReplay: false,
  });
  await flush(5);
  assert.equal(h2.getPath(), '/onboarding');
  assert.equal(userBRefreshCalls, 0);
  await h2.unmount();

  // OD3: Delayed User A failure after switching to User B must NOT show error banner to User B
  dom.ss.clear();
  const dUserAFail = createDeferred();
  const h3 = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-A',
      sessionId: 'sess-A2',
      fullName: 'Alice Owner',
      refreshAccount: async () => null,
    }),
    submitFn: async () => dUserAFail.promise,
    checkStatusFn: async () => ({ status: 'not_found' }),
  });
  await h3.advanceToStep3('Alice Fail Cafe', 'alice-fail-cafe');
  submitForm(h3.container);
  await flush(4);
  await h3.setAuth(
    makeAuthValue({
      userId: 'user-B',
      sessionId: 'sess-B2',
      fullName: 'Bob Owner',
      refreshAccount: async () => null,
    })
  );
  dUserAFail.reject(Object.assign(new Error('Network down'), { status: null, code: 'NETWORK_ERROR' }));
  await flush(5);
  assert.doesNotMatch(h3.container.textContent, /Unresolved onboarding submission|Could not create/i);
  await h3.unmount();
});

test('OD4, OD5, OD6, OD7 & OD8: Reload recovery, same-request retry, changed-payload guard, /api/me failure recovery, and temporary retry rejection', async () => {
  dom.ss.clear();
  const capturedRequestIds = [];

  // --- OD4: Page reload during in-flight submission -> restored as `uncertain` with status check ---
  const dNeverResolves = createDeferred();
  const h4a = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-R',
      sessionId: 'sess-R1',
      fullName: 'Riya Owner',
      refreshAccount: async () => null,
    }),
    submitFn: async (_payload, { requestId }) => {
      capturedRequestIds.push(requestId);
      return dNeverResolves.promise;
    },
    checkStatusFn: async () => ({ status: 'not_found' }),
  });
  await h4a.advanceToStep3('Reload Cafe', 'reload-cafe');
  submitForm(h4a.container);
  await flush(4);
  // Persisted as `submitting` BEFORE network completes, with 64-char SHA-256 digest (no PII!)
  const storedRaw = dom.ss.get(PENDING_ONBOARDING_STORAGE_KEY);
  assert.ok(storedRaw, 'Pending state must be persisted before HTTP completes');
  assert.equal(storedRaw.includes('Reload Cafe'), false, 'No raw restaurant name in sessionStorage');
  const storedParsed = JSON.parse(storedRaw);
  assert.equal(storedParsed.state, 'submitting');
  assert.match(storedParsed.payloadFingerprint, /^[0-9a-f]{64}$/);
  await h4a.unmount();

  // Remount simulates browser reload -> `submitting` promoted to `uncertain` with status lookup button
  let statusCheckedId = null;
  const h4b = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-R',
      sessionId: 'sess-R1',
      fullName: 'Riya Owner',
      refreshAccount: async () => ({
        authUser: { id: 'user-R', emailConfirmed: true },
        accountStatus: 'active_with_restaurants',
        memberships: [{ restaurantId: 'rest-recovered-1', restaurant: { id: 'rest-recovered-1', name: 'Reload Cafe', slug: 'reload-cafe' } }],
      }),
    }),
    submitFn: async () => { throw new Error('Should not re-submit when status check recovers'); },
    checkStatusFn: async (reqId) => {
      statusCheckedId = reqId;
      return {
        status: 'committed',
        requestId: reqId,
        restaurant: { id: 'rest-recovered-1', name: 'Reload Cafe', slug: 'reload-cafe', isActive: true },
      };
    },
  });
  assert.match(h4b.container.textContent, /Unresolved earlier submission|Unresolved onboarding submission/i);
  clickButtonByText(h4b.container, /Check previous request status/i);
  await flush(6);
  assert.equal(statusCheckedId, capturedRequestIds[0]);
  assert.equal(h4b.getPath(), '/onboarding/success?restaurantId=rest-recovered-1');
  assert.equal(dom.ss.has(PENDING_ONBOARDING_STORAGE_KEY), false, 'Cleared only after verified success');
  await h4b.unmount();

  // --- OD5, OD6, OD8, OD7 combined flow on single owner ---
  dom.ss.clear();
  const seenIds = [];
  let submitAttempt = 0;
  let meShouldSucceed = false;
  let meCallCount = 0;

  const h5 = await mountWizard({
    initialAuth: makeAuthValue({
      userId: 'user-X',
      sessionId: 'sess-X1',
      fullName: 'Xavier Owner',
      refreshAccount: async () => {
        meCallCount += 1;
        if (!meShouldSucceed) return null; // Simulates GET /api/me failure!
        return {
          authUser: { id: 'user-X', emailConfirmed: true },
          accountStatus: 'active_with_restaurants',
          memberships: [{ restaurantId: 'rest-x-1', restaurant: { id: 'rest-x-1', name: 'Retry Bistro', slug: 'retry-bistro' } }],
        };
      },
    }),
    submitFn: async (_payload, { requestId }) => {
      submitAttempt += 1;
      seenIds.push(requestId);
      if (submitAttempt === 1) {
        // Attempt 1: Ambiguous network drop (lost response!)
        throw Object.assign(new Error('Network Error'), { status: null, code: 'NETWORK_ERROR' });
      }
      if (submitAttempt === 2) {
        // Attempt 2 (OD8): Temporary 429 rate-limit during retry of uncertain request
        throw Object.assign(new Error('Too many requests'), {
          status: 429,
          code: 'ONBOARDING_RATE_LIMITED',
          retryAfterSeconds: 30,
        });
      }
      // Attempt 3 (OD5 + OD7): Server returns committed restaurant (idempotent replay)
      return {
        restaurant: { id: 'rest-x-1', name: 'Retry Bistro', slug: 'retry-bistro' },
        idempotentReplay: true,
        requestId,
      };
    },
    checkStatusFn: async () => ({ status: 'not_found' }),
  });

  await h5.advanceToStep3('Retry Bistro', 'retry-bistro');
  submitForm(h5.container);
  await flush(5);
  assert.equal(seenIds.length, 1);
  assert.match(h5.container.textContent, /Unresolved onboarding submission/i);

  // OD8: Retry safely hits temporary 429 -> MUST stay `uncertain` and preserve exact same requestId!
  clickButtonByText(h5.container, /Retry safely \(same request\)/i);
  await flush(5);
  assert.equal(seenIds.length, 2);
  assert.equal(seenIds[1], seenIds[0], 'Same-request retry MUST reuse exact original requestId');
  assert.match(h5.container.textContent, /Unresolved onboarding submission/i);
  assert.equal(JSON.parse(dom.ss.get(PENDING_ONBOARDING_STORAGE_KEY)).requestId, seenIds[0]);

  // OD6: User edits form data while uncertain -> MUST block silent new request & warn!
  setInputValue(h5.container, 'taxRatePercent', '12');
  await flush(5);
  assert.match(h5.container.textContent, /form details changed/i);
  submitForm(h5.container);
  await flush(4);
  assert.equal(seenIds.length, 2, 'Changed payload during uncertain outcome MUST NOT silently dispatch a new request');

  // Restore original tax rate (0) -> Retry safely succeeds on server, but GET /api/me fails (OD7)!
  setInputValue(h5.container, 'taxRatePercent', '0');
  await flush(5);
  clickButtonByText(h5.container, /Retry safely \(same request\)/i);
  await flush(6);
  assert.equal(seenIds.length, 3);
  assert.equal(seenIds[2], seenIds[0], 'All retries must reuse the exact original requestId');
  assert.equal(meCallCount, 1);
  assert.equal(h5.getPath(), '/onboarding', 'Must not navigate blindly when /api/me fails');
  assert.match(h5.container.textContent, /Workspace created — confirming account status/i);
  assert.ok(dom.ss.has(PENDING_ONBOARDING_STORAGE_KEY), 'Must NOT clear requestId while /api/me verification is pending');

  // OD7: Retry account verification succeeds WITHOUT re-calling POST /api/restaurants/onboard!
  meShouldSucceed = true;
  clickButtonByText(h5.container, /Retry account verification/i);
  await flush(6);
  assert.equal(seenIds.length, 3, 'Retrying /api/me must NOT re-submit POST /api/restaurants/onboard');
  assert.equal(meCallCount, 2);
  assert.equal(h5.getPath(), '/onboarding/success?restaurantId=rest-x-1');
  assert.equal(dom.ss.has(PENDING_ONBOARDING_STORAGE_KEY), false);

  await h5.unmount();
});
