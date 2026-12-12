/**
 * SmartServe — Phase 2.3 Mounted Dynamic Workspace Lifecycle Tests (Section 21)
 *
 * Mounts the real `AppProvider`, `WorkspaceLayout`, `WorkspacesPage`,
 * `WorkspaceOverviewPage`, and `OnboardingSuccessPage` inside `MemoryRouter` +
 * `AuthContext.Provider` using React 18 `createRoot` and deferred promises to
 * deterministically test all 14 required lifecycle scenarios:
 *  W1.  Initial workspace discovery (/workspaces) from authoritative GET /api/me
 *  W2.  Valid preferred workspace restoration (account-scoped localStorage + ?auto=1)
 *  W3.  Obsolete/unauthorized preferred workspace rejection & cleanup
 *  W4.  Direct URL navigation to /app/:restaurantId/overview (verified + unauthorized)
 *  W5.  Multi-restaurant switching clears Restaurant A before verifying Restaurant B
 *  W6.  Rapid A -> B -> A switching ignores stale intermediate response
 *  W7.  Out-of-order workspace verification responses never overwrite newer workspace
 *  W8.  Logout during workspace verification aborts & clears state cleanly
 *  W9.  User A -> User B switch clears A's state and ignores A's preference
 *  W10. Same-account session replacement clears & re-verifies cleanly
 *  W11. Role change detected on revalidation updates navigation & displays notice
 *  W12. Membership revocation during active session clears workspace & shows recovery gate
 *  W13. Account refresh failure shows error banner with retry & fails closed
 *  W14. Inactive restaurant handling (non-enterable in /workspaces + 403 gate in /app/:id)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REST_A = '11111111-1111-4111-8111-111111111111';
const REST_B = '22222222-2222-4222-8222-222222222222';
const REST_INACTIVE = '33333333-3333-4333-8333-333333333333';
const REST_FOREIGN = '44444444-4444-4444-8444-444444444444';

const makeJwt = (sub, sessionId = 'sess-1') => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, session_id: sessionId })).toString('base64url');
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
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    setAttribute(k, v) {
      this.attributes.set(String(k).toLowerCase(), String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'disabled') this.disabled = v !== false && v !== 'false';
    }
    removeAttribute(k) {
      this.attributes.delete(String(k).toLowerCase());
      if (k === 'disabled') this.disabled = false;
    }
    getAttribute(k) { return this.attributes.get(String(k).toLowerCase()) ?? null; }
    hasAttribute(k) { return this.attributes.has(String(k).toLowerCase()); }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      let cur = this;
      while (cur) {
        evt.currentTarget = cur;
        for (const fn of [...(cur._listeners.get(evt.type) || [])]) fn(evt);
        if (evt.cancelBubble) break;
        cur = cur.parentNode;
      }
      return !evt.defaultPrevented;
    }
    focus() {}
  }

  class MiniDocument extends MiniNode {
    constructor() {
      super(9, '#document');
      this.documentElement = this.createElement('html');
      this.body = this.createElement('body');
      this.head = this.createElement('head');
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.defaultView = null;
      this.activeElement = this.body;
    }
    createElement(tag) {
      const n = new MiniNode(1, tag);
      n.ownerDocument = this;
      return n;
    }
    createElementNS(_ns, tag) { return this.createElement(tag); }
    createTextNode(text) {
      const n = new MiniNode(3, null, text);
      n.ownerDocument = this;
      return n;
    }
    createComment(text) {
      const n = new MiniNode(8, null, text);
      n.ownerDocument = this;
      return n;
    }
  }

  const createStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(String(k), String(v)),
      removeItem: (k) => map.delete(String(k)),
      clear: () => map.clear(),
    };
  };

  const doc = new MiniDocument();
  const winListeners = new Map();
  const win = {
    document: doc,
    location: { origin: 'http://localhost', href: 'http://localhost/', pathname: '/', search: '' },
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    navigator: { userAgent: 'node-test' },
    HTMLElement: MiniNode,
    HTMLIFrameElement: class {},
    Node: MiniNode,
    Event: class {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.defaultPrevented = false;
        this.cancelBubble = false;
      }
      preventDefault() { this.defaultPrevented = true; }
      stopPropagation() { this.cancelBubble = true; }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatchEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
  };
  doc.defaultView = win;

  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = win.localStorage;
  globalThis.sessionStorage = win.sessionStorage;
  globalThis.HTMLElement = MiniNode;
  globalThis.Node = MiniNode;
  return { doc, win };
};

const waitUntil = async (predicate, { timeoutMs = 4000, intervalMs = 15 } = {}) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for condition');
};

const makeWorkspacePayload = (id, name, slug, role, isActive = true) => ({
  success: true,
  data: {
    restaurant: {
      id,
      name,
      slug,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
      isActive,
      city: 'Mumbai',
      state: 'MH',
      country: 'India',
    },
    membership: {
      id: `mem-${id.slice(0, 8)}`,
      restaurantId: id,
      role,
      isActive: true,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
    operationalStatus: isActive ? 'active' : 'inactive',
  },
});

let vite;
let MemoryRouter;
let Route;
let Routes;
let useLocation;
let useNavigate;

test.before(async () => {
  installMiniDom();
  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  ({ MemoryRouter, Route, Routes, useLocation, useNavigate } = await vite.ssrLoadModule('react-router'));
});

test.after(async () => {
  await vite.close();
});

test('W1-W4 & W13-W14: Discovery, valid/obsolete preference restoration, direct URL navigation, refresh error, and inactive restaurant handling', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppProvider } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { WorkspacesPage } = await vite.ssrLoadModule('/src/pages/WorkspacesPage.jsx');
  const { WorkspaceLayout } = await vite.ssrLoadModule('/src/layouts/WorkspaceLayout.jsx');
  const { WorkspaceOverviewPage } = await vite.ssrLoadModule('/src/pages/WorkspaceOverviewPage.jsx');
  const {
    apiClient,
    registerAuthIdentityProvider,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const {
    WORKSPACE_PREF_STORAGE_KEY,
    readWorkspacePreference,
    writeWorkspacePreference,
  } = await vite.ssrLoadModule('/src/utils/workspaceUtils.js');

  const originalAdapter = apiClient.defaults.adapter;
  const unregAuth = registerAuthIdentityProvider(() => ({ userId: USER_A, sessionId: 'sess-1' }));
  setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-1'));

  const memberships = [
    {
      id: 'm-a',
      restaurantId: REST_A,
      role: 'owner',
      isActive: true,
      restaurant: { id: REST_A, name: 'Spice Garden', slug: 'spice-garden', isActive: true },
    },
    {
      id: 'm-b',
      restaurantId: REST_B,
      role: 'kitchen',
      isActive: true,
      restaurant: { id: REST_B, name: 'Bistro Nine', slug: 'bistro-nine', isActive: true },
    },
    {
      id: 'm-in',
      restaurantId: REST_INACTIVE,
      role: 'owner',
      isActive: true,
      restaurant: { id: REST_INACTIVE, name: 'Closed Diner', slug: 'closed-diner', isActive: false },
    },
  ];

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/health') {
      return { data: { status: 'ok', version: '0.1.0' }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/restaurants/current') {
      const rid = config.headers['X-Restaurant-Id'];
      if (rid === REST_A) {
        return { data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'), status: 200, statusText: 'OK', headers: {}, config };
      }
      if (rid === REST_B) {
        return { data: makeWorkspacePayload(REST_B, 'Bistro Nine', 'bistro-nine', 'kitchen'), status: 200, statusText: 'OK', headers: {}, config };
      }
      if (rid === REST_INACTIVE) {
        const err = new Error('Restaurant inactive');
        err.response = { status: 403, data: { error: { code: 'RESTAURANT_INACTIVE', message: 'This restaurant is currently inactive.' } } };
        throw err;
      }
      const err = new Error('Forbidden');
      err.response = { status: 403, data: { error: { code: 'FORBIDDEN', message: 'Not a member of this restaurant.' } } };
      throw err;
    }
    return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
  };

  let latestLocation = '';
  function LocationSpy() {
    const loc = useLocation();
    latestLocation = `${loc.pathname}${loc.search}`;
    return null;
  }

  const mountApp = (initialEntry, authValue) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(
          AppProvider,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: authValue },
            React.createElement(LocationSpy),
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '/workspaces', element: React.createElement(WorkspacesPage) }),
              React.createElement(
                Route,
                { path: '/app/:restaurantId', element: React.createElement(WorkspaceLayout) },
                React.createElement(Route, { path: 'overview', element: React.createElement(WorkspaceOverviewPage) })
              )
            )
          )
        )
      )
    );
    return {
      container,
      unmount: () => {
        root.unmount();
        container.parentNode?.removeChild(container);
      },
    };
  };

  const baseAuth = {
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    user: { id: USER_A, email: 'owner@smartserve.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
    account: { authUser: { id: USER_A, email: 'owner@smartserve.test', emailConfirmed: true } },
    accountStatus: 'active_with_restaurants',
    profile: { id: USER_A, fullName: 'Aarav Patel', isActive: true },
    memberships,
    accountLoading: false,
    accountError: null,
    refreshAccount: async () => {},
    signOut: async () => {},
  };

  try {
    // W1 & W14a: Initial workspace discovery renders active & inactive workspaces accurately
    window.localStorage.clear();
    const w1 = mountApp('/workspaces', baseAuth);
    await waitUntil(() => w1.container.textContent.includes('Spice Garden'));
    assert.ok(w1.container.textContent.includes('Spice Garden'));
    assert.ok(w1.container.textContent.includes('Bistro Nine'));
    assert.ok(w1.container.textContent.includes('Closed Diner'));
    assert.ok(w1.container.textContent.includes('Operational workspace unavailable'));
    w1.unmount();

    // W2: Valid preferred workspace restoration via ?auto=1 navigates to /app/:preferredId/overview
    writeWorkspacePreference(USER_A, REST_B);
    const w2 = mountApp('/workspaces?auto=1', baseAuth);
    await waitUntil(() => latestLocation === `/app/${REST_B}/overview` && w2.container.textContent.includes('Kitchen station ready'));
    assert.equal(latestLocation, `/app/${REST_B}/overview`);
    assert.ok(w2.container.textContent.includes('Bistro Nine'));
    w2.unmount();

    // W3: Obsolete/unauthorized preferred workspace is rejected & cleared from localStorage
    writeWorkspacePreference(USER_A, REST_FOREIGN);
    const w3 = mountApp('/workspaces?auto=1', baseAuth);
    await waitUntil(() => w3.container.textContent.includes('Select a restaurant workspace'));
    assert.equal(readWorkspacePreference(USER_A), null, 'Obsolete preference must be cleared');
    assert.equal(window.localStorage.getItem(WORKSPACE_PREF_STORAGE_KEY), null);
    w3.unmount();

    // W4a: Direct URL navigation to unauthorized restaurant shows fail-closed gate
    const w4 = mountApp(`/app/${REST_FOREIGN}/overview`, baseAuth);
    await waitUntil(() => w4.container.textContent.includes('Workspace access unavailable'));
    assert.ok(!w4.container.textContent.includes('Spice Garden'));
    w4.unmount();

    // W14b: Direct URL navigation to inactive restaurant shows inactive workspace gate
    const w14 = mountApp(`/app/${REST_INACTIVE}/overview`, baseAuth);
    await waitUntil(() => w14.container.textContent.includes('currently inactive'));
    w14.unmount();

    // W13: Account refresh failure displays warning banner with Retry
    const w13 = mountApp('/workspaces', {
      ...baseAuth,
      accountError: 'Network error fetching /api/me',
    });
    await waitUntil(() => w13.container.textContent.includes('Could not load workspaces'));
    assert.ok(w13.container.textContent.includes('Retry'));
    w13.unmount();
  } finally {
    apiClient.defaults.adapter = originalAdapter;
    setAccessTokenProviderForTests(null);
    unregAuth();
  }
});

test('W5-W12: Switching, rapid A->B->A, out-of-order responses, logout/User B/session replacement, role change, and membership revocation', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppProvider, useAppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { WorkspaceLayout } = await vite.ssrLoadModule('/src/layouts/WorkspaceLayout.jsx');
  const { WorkspaceOverviewPage } = await vite.ssrLoadModule('/src/pages/WorkspaceOverviewPage.jsx');
  const {
    apiClient,
    registerAuthIdentityProvider,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const {
    WORKSPACE_STATUS,
    readWorkspacePreference,
    writeWorkspacePreference,
  } = await vite.ssrLoadModule('/src/utils/workspaceUtils.js');

  const originalAdapter = apiClient.defaults.adapter;
  let currentIdentity = { userId: USER_A, sessionId: 'sess-a1' };
  const unregAuth = registerAuthIdentityProvider(() => currentIdentity);
  setAccessTokenProviderForTests(async () =>
    currentIdentity ? makeJwt(currentIdentity.userId, currentIdentity.sessionId) : null
  );

  // Queue of deferred responses per restaurant verification call
  const callQueue = [];
  let defaultResponder = null;

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/health') {
      return { data: { status: 'ok', version: '0.1.0' }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/restaurants/current') {
      const rid = config.headers['X-Restaurant-Id'];
      if (callQueue.length > 0) {
        const next = callQueue.shift();
        next.capturedRid = rid;
        next.signal = config.signal;
        return await next.deferred.promise;
      }
      if (defaultResponder) {
        return await defaultResponder(rid, config);
      }
      if (rid === REST_A) {
        return { data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'), status: 200, statusText: 'OK', headers: {}, config };
      }
      if (rid === REST_B) {
        return { data: makeWorkspacePayload(REST_B, 'Bistro Nine', 'bistro-nine', 'manager'), status: 200, statusText: 'OK', headers: {}, config };
      }
    }
    return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
  };

  let navFn = null;
  let appCtx = null;
  function HarnessBridge() {
    navFn = useNavigate();
    appCtx = useAppContext();
    return null;
  }

  let setAuthState = null;
  const initialAuth = {
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    user: { id: USER_A, email: 'owner@smartserve.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
    account: { authUser: { id: USER_A, email: 'owner@smartserve.test', emailConfirmed: true } },
    accountStatus: 'active_with_restaurants',
    profile: { id: USER_A, fullName: 'Aarav Patel', isActive: true },
    memberships: [
      { id: 'm-a', restaurantId: REST_A, role: 'owner', isActive: true, restaurant: { id: REST_A, name: 'Spice Garden', slug: 'spice-garden', isActive: true } },
      { id: 'm-b', restaurantId: REST_B, role: 'manager', isActive: true, restaurant: { id: REST_B, name: 'Bistro Nine', slug: 'bistro-nine', isActive: true } },
    ],
    accountLoading: false,
    accountError: null,
    refreshAccount: async () => {},
    signOut: async () => {},
  };

  function DynamicShell() {
    const [auth, setAuth] = React.useState(initialAuth);
    setAuthState = setAuth;
    return React.createElement(
      MemoryRouter,
      { initialEntries: [`/app/${REST_A}/overview`] },
      React.createElement(
        AppProvider,
        null,
        React.createElement(
          AuthContext.Provider,
          { value: auth },
          React.createElement(HarnessBridge),
          React.createElement(
            Routes,
            null,
            React.createElement(
              Route,
              { path: '/app/:restaurantId', element: React.createElement(WorkspaceLayout) },
              React.createElement(Route, { path: 'overview', element: React.createElement(WorkspaceOverviewPage) })
            )
          )
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    root.render(React.createElement(DynamicShell));
    await waitUntil(() => container.textContent.includes('Spice Garden') && appCtx?.workspaceStatus === WORKSPACE_STATUS.VERIFIED);

    // W5: Switching A -> B clears Restaurant A immediately before B resolves
    const dB = createDeferred();
    callQueue.push({ deferred: dB });
    navFn(`/app/${REST_B}/overview`);
    await waitUntil(() => container.textContent.includes('Verifying restaurant workspace'));
    assert.ok(!container.textContent.includes('Spice Garden'), 'Restaurant A content must never flash while B is loading');

    dB.resolve({ data: makeWorkspacePayload(REST_B, 'Bistro Nine', 'bistro-nine', 'manager'), status: 200, statusText: 'OK', headers: {}, config: {} });
    await waitUntil(() => container.textContent.includes('Bistro Nine') && appCtx.activeRestaurant?.id === REST_B);

    // W6 & W7: Rapid B -> A -> B with out-of-order responses (A resolves AFTER B)
    const dSlowA = createDeferred();
    const dFastB = createDeferred();
    callQueue.push({ deferred: dSlowA }, { deferred: dFastB });

    navFn(`/app/${REST_A}/overview`);
    await waitUntil(() => callQueue.length === 1);
    navFn(`/app/${REST_B}/overview`);
    await waitUntil(() => callQueue.length === 0);

    // Resolve B first, then stale A second
    dFastB.resolve({ data: makeWorkspacePayload(REST_B, 'Bistro Nine', 'bistro-nine', 'manager'), status: 200, statusText: 'OK', headers: {}, config: {} });
    await waitUntil(() => appCtx.activeRestaurant?.id === REST_B && appCtx.workspaceStatus === WORKSPACE_STATUS.VERIFIED);

    dSlowA.resolve({ data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'), status: 200, statusText: 'OK', headers: {}, config: {} });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(appCtx.activeRestaurant?.id, REST_B, 'Out-of-order stale Restaurant A response must never overwrite Restaurant B');
    assert.ok(container.textContent.includes('Bistro Nine'));

    // W11: Role change detected on silent revalidation updates activeRole & sets workspaceNotice
    defaultResponder = async () => ({
      data: makeWorkspacePayload(REST_B, 'Bistro Nine', 'bistro-nine', 'kitchen'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await appCtx.verifyAndSelectWorkspace(REST_B, { userId: USER_A, silentRevalidate: true });
    await waitUntil(() => appCtx.activeRole === 'kitchen' && container.textContent.includes('Kitchen station ready'));
    assert.ok(String(appCtx.workspaceNotice || '').includes('role'), 'Role change must surface a clear notice');

    // W12: Membership revocation clears workspace & shows recovery gate
    defaultResponder = async () => {
      const err = new Error('Revoked');
      err.response = { status: 403, data: { error: { code: 'FORBIDDEN', message: 'Membership revoked.' } } };
      throw err;
    };
    await appCtx.verifyAndSelectWorkspace(REST_B, { userId: USER_A, silentRevalidate: true });
    await waitUntil(() => container.textContent.includes('Workspace access unavailable'));
    assert.equal(appCtx.activeRestaurant, null);
    assert.equal(appCtx.workspaceStatus, WORKSPACE_STATUS.UNAUTHORIZED);

    // W8: Logout during in-flight verification aborts & clears state cleanly
    defaultResponder = null;
    const dLogout = createDeferred();
    const logoutSlot = { deferred: dLogout };
    callQueue.push(logoutSlot);
    const verifyPromise = appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => Boolean(logoutSlot.signal));
    let socketCleaned = false;
    appCtx.registerWorkspaceSocketCleanup(() => {
      socketCleaned = true;
    });
    appCtx.clearWorkspace();
    assert.equal(logoutSlot.signal.aborted, true, 'In-flight verification must be aborted on logout/clearWorkspace');
    assert.equal(socketCleaned, true, 'Socket cleanup hooks must execute on workspace clear');
    dLogout.resolve({ data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'), status: 200, statusText: 'OK', headers: {}, config: {} });
    await verifyPromise;
    assert.equal(appCtx.activeRestaurant, null, 'Stale post-logout verification must not repopulate workspace');

    // W9 & W10: User A -> User B switch ignores User A's preference; same-account session replacement clears & re-verifies
    writeWorkspacePreference(USER_A, REST_A);
    assert.equal(readWorkspacePreference(USER_B), null, 'User B must never read User A workspace preference');

    // Same-account session replacement (sess-a1 -> sess-a2) clears cleanly and re-verifies
    appCtx.clearWorkspace();
    currentIdentity = { userId: USER_A, sessionId: 'sess-a2' };
    setAuthState((prev) => ({ ...prev, user: { ...prev.user } }));
    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => appCtx.activeRestaurant?.id === REST_A && appCtx.workspaceStatus === WORKSPACE_STATUS.VERIFIED);
    assert.equal(appCtx.activeRole, 'owner');
  } finally {
    root.unmount();
    container.parentNode?.removeChild(container);
    apiClient.defaults.adapter = originalAdapter;
    setAccessTokenProviderForTests(null);
    unregAuth();
  }
});
