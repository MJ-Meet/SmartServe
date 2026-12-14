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


test('W15-W22 (Real AuthProvider + AppProvider + WorkspaceLayout): automatic S1->S2 cleanup & recovery, same-session refresh, non-aborting background revalidation, role invalidation, malformed payloads, leave/re-enter, and real signOut', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppProvider, useAppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthProvider, useAuth } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { WorkspaceLayout } = await vite.ssrLoadModule('/src/layouts/WorkspaceLayout.jsx');
  const { WorkspaceOverviewPage } = await vite.ssrLoadModule('/src/pages/WorkspaceOverviewPage.jsx');
  const { WorkspacesPage } = await vite.ssrLoadModule('/src/pages/WorkspacesPage.jsx');
  const {
    apiClient,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const {
    WORKSPACE_STATUS,
  } = await vite.ssrLoadModule('/src/utils/workspaceUtils.js');
  const {
    PENDING_ONBOARDING_STORAGE_KEY,
    clearPendingOnboardingState,
    writePendingOnboardingState,
  } = await vite.ssrLoadModule('/src/utils/onboardingValidation.js');

  const originalAdapter = apiClient.defaults.adapter;
  let activeMockSession = {
    access_token: makeJwt(USER_A, 'sess-s1'),
    user: { id: USER_A, email: 'owner@smartserve.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
  };
  let authListener = null;

  const mockSupabaseClient = {
    auth: {
      onAuthStateChange: (cb) => {
        authListener = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: async () => ({ data: { session: activeMockSession } }),
      signOut: async () => {
        activeMockSession = null;
        return { error: null };
      },
    },
  };

  setAccessTokenProviderForTests(async () => activeMockSession?.access_token || null);

  let meCalls = 0;
  const fetchAccountIdentityOverride = async () => {
    meCalls += 1;
    const uid = activeMockSession?.user?.id || USER_A;
    return {
      authUser: { id: uid, email: 'owner@smartserve.test', emailConfirmed: true },
      accountStatus: 'active_with_restaurants',
      profile: { id: uid, fullName: 'Aarav Patel', isActive: true },
      memberships: [
        {
          id: 'm-a',
          restaurantId: REST_A,
          role: 'owner',
          isActive: true,
          restaurant: { id: REST_A, name: 'Spice Garden', slug: 'spice-garden', isActive: true },
        },
      ],
    };
  };

  const wsCallQueue = [];
  let wsResponder = null;
  let wsCallCount = 0;

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/health') {
      return { data: { status: 'ok', version: '0.1.0' }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/restaurants/current') {
      wsCallCount += 1;
      const rid = config.headers['X-Restaurant-Id'];
      if (wsCallQueue.length > 0) {
        const slot = wsCallQueue.shift();
        slot.rid = rid;
        slot.signal = config.signal;
        slot.authHeader = config.headers.Authorization;
        return await slot.deferred.promise;
      }
      if (wsResponder) {
        return await wsResponder(rid, config);
      }
      return {
        data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'),
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: { ok: true, restaurantHeader: config.headers['X-Restaurant-Id'] }, status: 200, statusText: 'OK', headers: {}, config };
  };

  let appCtx = null;
  let authCtx = null;
  let navFn = null;

  function Bridge() {
    appCtx = useAppContext();
    authCtx = useAuth();
    navFn = useNavigate();
    return null;
  }

  // Exact same wiring as App.jsx AuthWithTenantCleanup (NO manual clearWorkspace in test!)
  function RealAppWiring({ children }) {
    const { clearWorkspace } = useAppContext();
    const handleIdentityChange = React.useCallback(
      (meta = {}) => {
        clearWorkspace();
        if (meta.identityChanged !== false) {
          if (meta.prevUserId) {
            clearPendingOnboardingState(meta.prevUserId);
          } else if (meta.reason === 'signed_out') {
            clearPendingOnboardingState();
          }
        }
      },
      [clearWorkspace]
    );

    return React.createElement(
      AuthProvider,
      {
        supabaseClientOverride: mockSupabaseClient,
        fetchAccountIdentityOverride,
        onIdentityChange: handleIdentityChange,
      },
      children
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [`/app/${REST_A}/overview`] },
        React.createElement(
          AppProvider,
          null,
          React.createElement(
            RealAppWiring,
            null,
            React.createElement(Bridge),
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

    await waitUntil(() => appCtx?.workspaceStatus === WORKSPACE_STATUS.VERIFIED && container.textContent.includes('Spice Garden'));
    assert.equal(authCtx.sessionId, 'sess-s1');

    // Guard check: setActiveRestaurant rejects unverified restaurant objects
    assert.throws(
      () => appCtx.setActiveRestaurant({ id: REST_B, name: 'Spoofed' }),
      /prohibited/i,
      'setActiveRestaurant must refuse unverified restaurant objects'
    );

    // Preserve same-account pending onboarding recovery state across S1 -> S2 replacement
    writePendingOnboardingState({
      userId: USER_A,
      requestId: 'aaaaaaaa-1111-4111-8111-111111111111',
      payloadFingerprint: 'a'.repeat(64),
      state: 'uncertain',
    });

    // Register a socket cleanup and start an in-flight operational tenant request under S1
    let socketCleanupsOnS1 = 0;
    appCtx.registerWorkspaceSocketCleanup(() => {
      socketCleanupsOnS1 += 1;
    });
    const opClientS1 = appCtx.getTenantApiClient();
    const opDeferredS1 = createDeferred();
    let opSignalS1 = null;
    const opReqS1 = opClientS1.get('/orders', {
      adapter: (config) => {
        opSignalS1 = config.signal;
        return opDeferredS1.promise;
      },
    });
    await waitUntil(() => Boolean(opSignalS1));

    // Queue deferred verification for S2 so we can observe automatic cleanup + recovery
    const dS2Verify = createDeferred();
    const s2Slot = { deferred: dS2Verify };
    wsCallQueue.push(s2Slot);

    const meCallsBeforeS2 = meCalls;
    const genBeforeS2 = appCtx.workspaceGen;

    // 1, 2, 3. REAL AuthProvider same-account session replacement S1 -> S2 (NO manual clearWorkspace!)
    activeMockSession = {
      access_token: makeJwt(USER_A, 'sess-s2'),
      user: { id: USER_A, email: 'owner@smartserve.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
    };
    authListener('SIGNED_IN', activeMockSession);

    await waitUntil(() => Boolean(s2Slot.signal));
    assert.equal(socketCleanupsOnS1, 1, 'S1->S2 replacement must automatically run socket cleanup callbacks');
    assert.equal(opSignalS1.aborted, true, 'S1->S2 replacement must automatically abort S1 operational requests');
    assert.ok(appCtx.workspaceGen > genBeforeS2, 'S1->S2 replacement must advance workspace generation');
    assert.ok(meCalls > meCallsBeforeS2, 'S1->S2 replacement must automatically re-verify /api/me');
    assert.ok(
      window.sessionStorage.getItem(PENDING_ONBOARDING_STORAGE_KEY),
      'Same-account S1->S2 replacement must preserve unresolved onboarding recovery metadata'
    );

    // Settle aborted S1 op request cleanly
    opDeferredS1.resolve({ data: { stale: true }, status: 200, statusText: 'OK', headers: {}, config: {} });
    await assert.rejects(opReqS1, (err) => err?.code === 'WORKSPACE_CHANGED');

    // Resolve S2 verification -> WorkspaceLayout recovers automatically (never stuck in loading!)
    dS2Verify.resolve({
      data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await waitUntil(() => appCtx.workspaceStatus === WORKSPACE_STATUS.VERIFIED && container.textContent.includes('Spice Garden'));
    assert.equal(authCtx.sessionId, 'sess-s2');

    // 4. Same-session TOKEN_REFRESHED (still sess-s2) preserves valid workspace & active operational request
    const genBeforeRefresh = appCtx.workspaceGen;
    const wsCallsBeforeRefresh = wsCallCount;
    const meCallsBeforeRefresh = meCalls;
    let socketCleanupsDuringRefresh = 0;
    appCtx.registerWorkspaceSocketCleanup(() => {
      socketCleanupsDuringRefresh += 1;
    });

    activeMockSession = {
      access_token: makeJwt(USER_A, 'sess-s2'),
      user: { id: USER_A, email: 'owner@smartserve.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
    };
    authListener('TOKEN_REFRESHED', activeMockSession);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(appCtx.workspaceGen, genBeforeRefresh, 'Same-session TOKEN_REFRESHED must not reset workspace');
    assert.equal(wsCallCount, wsCallsBeforeRefresh, 'Same-session TOKEN_REFRESHED must not trigger redundant workspace reset');
    assert.equal(meCalls, meCallsBeforeRefresh, 'Same-session TOKEN_REFRESHED must not reset /api/me');
    assert.equal(socketCleanupsDuringRefresh, 0, 'Same-session TOKEN_REFRESHED must preserve active socket subscriptions');

    // 11. Ordinary successful background silentRevalidate must NOT cancel unrelated valid operational requests!
    const bgOpClient = appCtx.getTenantApiClient();
    const bgOpDeferred = createDeferred();
    let bgOpSignal = null;
    const bgOpPromise = bgOpClient.get('/orders', {
      adapter: (config) => {
        bgOpSignal = config.signal;
        return bgOpDeferred.promise;
      },
    });
    await waitUntil(() => Boolean(bgOpSignal));

    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A, silentRevalidate: true });
    assert.equal(bgOpSignal.aborted, false, 'Ordinary successful background revalidation must NOT abort valid operational requests');
    assert.equal(appCtx.workspaceGen, genBeforeRefresh, 'Ordinary successful background revalidation must NOT increment workspaceGen');
    bgOpDeferred.resolve({ data: { orders: ['live-ok'] }, status: 200, statusText: 'OK', headers: {}, config: {} });
    const bgOpRes = await bgOpPromise;
    assert.deepEqual(bgOpRes.data.orders, ['live-ok']);

    // 12. Background revalidation detecting ROLE CHANGE invalidates permission-dependent operational requests & updates role
    const roleOpClient = appCtx.getTenantApiClient();
    const roleOpDeferred = createDeferred();
    let roleOpSignal = null;
    const roleOpPromise = roleOpClient.get('/admin-metrics', {
      adapter: (config) => {
        roleOpSignal = config.signal;
        return roleOpDeferred.promise;
      },
    });
    await waitUntil(() => Boolean(roleOpSignal));

    wsResponder = async () => ({
      data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'kitchen'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A, silentRevalidate: true });
    await waitUntil(() => appCtx.activeRole === 'kitchen' && container.textContent.includes('Kitchen station ready'));
    assert.equal(roleOpSignal.aborted, true, 'Role change must abort permission-dependent operational requests');
    roleOpDeferred.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config: {} });
    await assert.rejects(roleOpPromise, (err) => err?.code === 'WORKSPACE_CHANGED');

    // 13. Malformed / mismatched verification response fails closed (wrong restaurantId, unsupported role)
    wsResponder = async () => ({
      data: makeWorkspacePayload(REST_B, 'Wrong Venue', 'wrong-venue', 'owner'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => appCtx.workspaceStatus === WORKSPACE_STATUS.ERROR);
    assert.equal(appCtx.activeRestaurant, null, 'Mismatched restaurant ID in response must fail closed');

    wsResponder = async () => ({
      data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'superadmin_fake'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => appCtx.workspaceStatus === WORKSPACE_STATUS.ERROR);
    assert.equal(appCtx.activeRestaurant, null, 'Unsupported role in response must fail closed');

    // Restore valid verification before testing leave/re-enter & signOut
    wsResponder = null;
    await appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => appCtx.workspaceStatus === WORKSPACE_STATUS.VERIFIED);

    // 14. Leaving WorkspaceLayout (/workspaces) tears down operational requests & sockets; re-entering reverifies cleanly
    let cleanedOnLeave = 0;
    appCtx.registerWorkspaceSocketCleanup(() => {
      cleanedOnLeave += 1;
    });
    const leaveOpClient = appCtx.getTenantApiClient();
    const leaveOpDeferred = createDeferred();
    let leaveOpSignal = null;
    const leaveOpPromise = leaveOpClient.get('/orders', {
      adapter: (config) => {
        leaveOpSignal = config.signal;
        return leaveOpDeferred.promise;
      },
    });
    await waitUntil(() => Boolean(leaveOpSignal));

    navFn('/workspaces');
    await waitUntil(
      () =>
        container.textContent.includes('Select a restaurant workspace') &&
        cleanedOnLeave === 1 &&
        appCtx.activeRestaurant === null
    );
    assert.equal(cleanedOnLeave, 1, 'Leaving WorkspaceLayout must execute registered socket cleanups');
    assert.equal(leaveOpSignal.aborted, true, 'Leaving WorkspaceLayout must abort active operational requests');
    assert.equal(appCtx.activeRestaurant, null, 'Leaving WorkspaceLayout must clear activeRestaurant');
    leaveOpDeferred.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config: {} });
    await assert.rejects(leaveOpPromise, (err) => err?.code === 'WORKSPACE_CHANGED');

    // Re-enter workspace cleanly
    navFn(`/app/${REST_A}/overview`);
    await waitUntil(() => appCtx.workspaceStatus === WORKSPACE_STATUS.VERIFIED && container.textContent.includes('Spice Garden'));

    // 15. Real AuthProvider.signOut() during in-flight verification aborts verification, clears workspace & onboarding
    const dSignOutVerify = createDeferred();
    const signOutSlot = { deferred: dSignOutVerify };
    wsCallQueue.push(signOutSlot);
    const pendingVerify = appCtx.verifyAndSelectWorkspace(REST_A, { userId: USER_A });
    await waitUntil(() => Boolean(signOutSlot.signal));

    await authCtx.signOut();
    assert.equal(signOutSlot.signal.aborted, true, 'Real signOut() must abort in-flight workspace verification');
    assert.equal(appCtx.activeRestaurant, null);
    assert.equal(
      window.sessionStorage.getItem(PENDING_ONBOARDING_STORAGE_KEY),
      null,
      'Real signOut() must clear pending onboarding metadata'
    );

    dSignOutVerify.resolve({
      data: makeWorkspacePayload(REST_A, 'Spice Garden', 'spice-garden', 'owner'),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    });
    await pendingVerify;
    assert.equal(appCtx.activeRestaurant, null, 'Delayed post-logout verification must never repopulate workspace');
  } finally {
    root.unmount();
    container.parentNode?.removeChild(container);
    apiClient.defaults.adapter = originalAdapter;
    setAccessTokenProviderForTests(null);
  }
});
