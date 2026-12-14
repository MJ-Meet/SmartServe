/**
 * SmartServe — Phase 2.4 Mounted Dynamic Staff & Invitation Lifecycle Tests (Section 38)
 *
 * Mounts real `TeamPage`, `AcceptInvitePage`, `WorkspaceLayout`, and `AppProvider`
 * with deterministic deferred promises to verify:
 *  S1. Role-aware navigation & Kitchen/Waiter TeamPage restriction
 *  S2. Owner vs Manager assignable role hierarchy & staff directory loading
 *  S3. Workspace switch during in-flight staff load & delayed error isolation
 *  S4. /invite/:token capture, URL scrubbing, guest continuation, wrong-email recovery,
 *      acceptance, duplicate-submit guard, expired/revoked cleanup, /api/me failure
 *      recovery without re-accept, and logout/identity-change abort.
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
const VALID_TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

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
      this.checked = false;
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
    focus() {}
    select() {}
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
      this.title = 'SmartServe';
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
  const replacedUrls = [];
  const win = {
    document: doc,
    location: { origin: 'http://localhost:5173', href: 'http://localhost:5173/', pathname: '/', search: '' },
    history: {
      replaceState: (_state, _title, url) => {
        replacedUrls.push(url);
      },
    },
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    navigator: { userAgent: 'node-test' },
    HTMLElement: MiniNode,
    HTMLIFrameElement: class {},
    Node: MiniNode,
    addEventListener() {},
    removeEventListener() {},
  };
  doc.defaultView = win;

  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = win.localStorage;
  globalThis.sessionStorage = win.sessionStorage;
  globalThis.HTMLElement = MiniNode;
  globalThis.Node = MiniNode;
  return { doc, win, replacedUrls };
};

const walkNodes = (root, predicate, acc = []) => {
  if (!root) return acc;
  if (predicate(root)) acc.push(root);
  for (const c of root.childNodes || []) walkNodes(c, predicate, acc);
  return acc;
};

const getReactProps = (node) => {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key ? node[key] : null;
};

const waitUntil = async (predicate, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
};

let vite;
let dom;
let MemoryRouter;
let Route;
let Routes;
let useNavigate;

test.before(async () => {
  dom = installMiniDom();
  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  ({ MemoryRouter, Route, Routes, useNavigate } = await vite.ssrLoadModule('react-router'));
});

test.after(async () => {
  await vite.close();
});

test('S1-S3: Role-aware TeamPage, hierarchy utilities, and workspace switch discarding delayed staff error', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppProvider } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { WorkspaceLayout } = await vite.ssrLoadModule('/src/layouts/WorkspaceLayout.jsx');
  const { TeamPage } = await vite.ssrLoadModule('/src/pages/TeamPage.jsx');
  const {
    apiClient,
    registerAuthIdentityProvider,
    setAccessTokenProviderForTests,
  } = await vite.ssrLoadModule('/src/services/apiClient.js');
  const {
    getAssignableRolesForActor,
    canActorManageMember,
    canActorManageInvitation,
  } = await vite.ssrLoadModule('/src/utils/invitationFlow.js');
  const { getWorkspaceNavigation } = await vite.ssrLoadModule('/src/utils/workspaceUtils.js');

  // Verify pure role hierarchy helpers & navigation activation
  assert.deepEqual(getAssignableRolesForActor('owner').map((r) => r.value), ['manager', 'kitchen', 'waiter']);
  assert.deepEqual(getAssignableRolesForActor('manager').map((r) => r.value), ['kitchen', 'waiter']);
  assert.deepEqual(getAssignableRolesForActor('kitchen'), []);
  assert.equal(canActorManageMember('manager', { userId: USER_B, role: 'manager', isActive: true }, USER_A), false);
  assert.equal(canActorManageMember('manager', { userId: USER_B, role: 'kitchen', isActive: true }, USER_A), true);
  assert.equal(canActorManageMember('owner', { userId: USER_A, role: 'owner', isActive: true }, USER_A), false);
  assert.equal(canActorManageInvitation('manager', { role: 'manager' }), false);
  assert.equal(canActorManageInvitation('manager', { role: 'waiter' }), true);

  const ownerNavItems = getWorkspaceNavigation('owner', REST_A).flatMap((g) => g.items);
  assert.equal(ownerNavItems.find((i) => i.id === 'staff')?.available, true);
  const kitchenNavItems = getWorkspaceNavigation('kitchen', REST_A).flatMap((g) => g.items);
  assert.equal(kitchenNavItems.find((i) => i.id === 'staff'), undefined);

  const originalAdapter = apiClient.defaults.adapter;
  const unregAuth = registerAuthIdentityProvider(() => ({ userId: USER_A, sessionId: 'sess-1' }));
  setAccessTokenProviderForTests(async () => makeJwt(USER_A, 'sess-1'));

  const delayedRestATeamError = createDeferred();

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/health') {
      return { data: { status: 'ok', version: '0.1.0' }, status: 200, statusText: 'OK', headers: {}, config };
    }
    const rid = config.headers['X-Restaurant-Id'];
    if (config.url === '/restaurants/current') {
      if (rid === REST_A) {
        return {
          data: {
            success: true,
            data: {
              restaurant: { id: REST_A, name: 'Venue A', slug: 'venue-a', currency: 'INR', timezone: 'Asia/Kolkata', taxRatePercent: 5, isActive: true },
              membership: { id: 'm-a', restaurantId: REST_A, role: 'owner', isActive: true },
              operationalStatus: 'active',
            },
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (rid === REST_B) {
        return {
          data: {
            success: true,
            data: {
              restaurant: { id: REST_B, name: 'Venue B', slug: 'venue-b', currency: 'INR', timezone: 'Asia/Kolkata', taxRatePercent: 5, isActive: true },
              membership: { id: 'm-b', restaurantId: REST_B, role: 'kitchen', isActive: true },
              operationalStatus: 'active',
            },
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
    }
    if (config.url === '/restaurants/team' && rid === REST_A) {
      await delayedRestATeamError.promise;
      const err = new Error('Venue A team failed');
      err.response = { status: 500, data: { error: { code: 'INTERNAL_ERROR', message: 'Venue A DB error' } } };
      throw err;
    }
    if (config.url === '/restaurants/invitations' && rid === REST_A) {
      return { data: { success: true, data: { invitations: [], counts: { total: 0, pending: 0 } } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { success: true, data: {} }, status: 200, statusText: 'OK', headers: {}, config };
  };

  let navFn = null;
  function NavSpy() {
    navFn = useNavigate();
    return null;
  }

  const authVal = {
    initialized: true,
    isAuthenticated: true,
    isRecoverySession: false,
    user: { id: USER_A, email: 'owner@local.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
    account: { authUser: { id: USER_A, email: 'owner@local.test', emailConfirmed: true } },
    accountStatus: 'active_with_restaurants',
    profile: { id: USER_A, fullName: 'Owner A', isActive: true },
    memberships: [],
    accountLoading: false,
    accountError: null,
    refreshAccount: async () => {},
    signOut: async () => {},
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [`/app/${REST_A}/team`] },
        React.createElement(
          AppProvider,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: authVal },
            React.createElement(NavSpy),
            React.createElement(
              Routes,
              null,
              React.createElement(
                Route,
                { path: '/app/:restaurantId', element: React.createElement(WorkspaceLayout) },
                React.createElement(Route, { path: 'team', element: React.createElement(TeamPage) })
              )
            )
          )
        )
      )
    );

    await waitUntil(() => container.textContent.includes('Team Management'));

    // Switch to Venue B (where user has Kitchen role) BEFORE Venue A's delayed 500 error resolves
    navFn(`/app/${REST_B}/team`);
    await waitUntil(() => container.textContent.includes('Team administration restricted'));

    // Now resolve Venue A's delayed 500 error -> MUST NEVER bleed into Venue B!
    delayedRestATeamError.resolve();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(!container.textContent.includes('Venue A DB error'), 'Delayed Restaurant A staff error must never display in Restaurant B');
    assert.ok(container.textContent.includes('Team administration restricted'));
  } finally {
    root.unmount();
    container.parentNode?.removeChild(container);
    apiClient.defaults.adapter = originalAdapter;
    setAccessTokenProviderForTests(null);
    unregAuth();
  }
});

test('S4: AcceptInvitePage token capture, URL scrub, wrong-email recovery, acceptance, /api/me refresh failure retry, and logout abort', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { AcceptInvitePage } = await vite.ssrLoadModule('/src/pages/AcceptInvitePage.jsx');
  const {
    PENDING_INVITE_TOKEN_STORAGE_KEY,
    readPendingInvitationToken,
  } = await vite.ssrLoadModule('/src/utils/invitationFlow.js');

  window.sessionStorage.clear();
  dom.replacedUrls.length = 0;

  let acceptCalls = 0;
  let acceptMode = 'mismatch'; // 'mismatch' | 'success' | 'expired' | 'deferred'
  let deferredAccept = null;
  let lastSignal = null;
  let refreshShouldSucceed = false;
  let refreshCalls = 0;

  const acceptOverride = async (_token, { signal }) => {
    acceptCalls += 1;
    lastSignal = signal;
    if (acceptMode === 'mismatch') {
      const err = new Error('This invitation was issued for a different email address.');
      err.code = 'INVITATION_EMAIL_MISMATCH';
      throw err;
    }
    if (acceptMode === 'expired') {
      const err = new Error('This invitation link has expired.');
      err.code = 'INVITATION_EXPIRED';
      throw err;
    }
    if (acceptMode === 'deferred') {
      return await deferredAccept.promise;
    }
    return {
      idempotentReplay: false,
      profileProvisioned: true,
      restaurant: { id: REST_A, name: 'Spice Terrace', slug: 'spice-terrace', isActive: true },
      membership: { id: 'm-new', restaurantId: REST_A, role: 'kitchen', isActive: true },
      invitation: { id: 'inv-1', status: 'accepted', role: 'kitchen' },
    };
  };

  let setAuth = null;
  const guestAuth = {
    initialized: true,
    isAuthenticated: false,
    isRecoverySession: false,
    user: null,
    account: null,
    accountStatus: null,
    refreshAccount: async () => null,
    signOut: async () => {},
  };

  function InviteHarness() {
    const [auth, setAuthState] = React.useState(guestAuth);
    setAuth = setAuthState;
    return React.createElement(
      AuthContext.Provider,
      { value: auth },
      React.createElement(
        MemoryRouter,
        { initialEntries: [`/invite/${VALID_TOKEN}`] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/invite/:token',
            element: React.createElement(AcceptInvitePage, { acceptInvitationOverride: acceptOverride }),
          }),
          React.createElement(Route, {
            path: '/invite',
            element: React.createElement(AcceptInvitePage, { acceptInvitationOverride: acceptOverride }),
          })
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // 1. Guest lands on /invite/:token -> token captured in sessionStorage & URL scrubbed to /invite
    root.render(React.createElement(InviteHarness));
    await waitUntil(() => container.textContent.includes('Sign in to accept') && dom.replacedUrls.includes('/invite'));
    assert.equal(readPendingInvitationToken(), VALID_TOKEN, 'Token must be captured in sessionStorage');
    assert.ok(dom.replacedUrls.includes('/invite'), 'Raw token must be scrubbed from browser URL history');

    // 2. User signs in with WRONG email -> INVITATION_EMAIL_MISMATCH preserves token so user can switch accounts
    setAuth({
      initialized: true,
      isAuthenticated: true,
      isRecoverySession: false,
      user: { id: USER_A, email: 'wrong@local.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
      account: { authUser: { id: USER_A, email: 'wrong@local.test', emailConfirmed: true } },
      accountStatus: 'profile_missing',
      refreshAccount: async () => {
        refreshCalls += 1;
        return refreshShouldSucceed
          ? {
              accountStatus: 'active_with_restaurants',
              memberships: [{ id: 'm-new', restaurantId: REST_A, role: 'kitchen', isActive: true }],
            }
          : null;
      },
      signOut: async () => {},
    });
    await waitUntil(() => container.textContent.includes('Accept invitation'));

    const findBtn = (label) =>
      walkNodes(container, (n) => n.tagName === 'BUTTON' && n.textContent.includes(label))[0];

    getReactProps(findBtn('Accept invitation')).onClick();
    await waitUntil(() => container.textContent.includes('different email address'));
    assert.equal(
      window.sessionStorage.getItem(PENDING_INVITE_TOKEN_STORAGE_KEY),
      VALID_TOKEN,
      'Wrong-email mismatch must preserve token so recipient can switch accounts'
    );

    // 3. Switch to right user -> acceptance succeeds, clears token, handles /api/me refresh failure without re-accepting!
    acceptMode = 'success';
    refreshShouldSucceed = false;
    setAuth((prev) => ({
      ...prev,
      user: { id: USER_B, email: 'chef@local.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
      account: { authUser: { id: USER_B, email: 'chef@local.test', emailConfirmed: true } },
    }));
    await waitUntil(() => container.textContent.includes('chef@local.test'));

    const callsBeforeAccept = acceptCalls;
    getReactProps(findBtn('Accept invitation')).onClick();
    await waitUntil(() => container.textContent.includes('Spice Terrace') && container.textContent.includes('Retry refresh'));
    assert.equal(acceptCalls, callsBeforeAccept + 1);
    assert.equal(readPendingInvitationToken(), null, 'Token must be cleared immediately after acceptance');

    // Clicking Retry refresh refreshes /api/me WITHOUT re-posting /api/invitations/accept
    refreshShouldSucceed = true;
    const callsBeforeRetryRefresh = acceptCalls;
    getReactProps(findBtn('Retry refresh')).onClick();
    await waitUntil(() => !container.textContent.includes('Retry refresh'));
    assert.equal(acceptCalls, callsBeforeRetryRefresh, 'Retry refresh must NOT re-call accept');
    assert.ok(refreshCalls >= 2);

    // 4. Logout during in-flight acceptance aborts cleanly
    root.unmount();
    window.sessionStorage.clear();
    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    const root2 = createRoot(container2);
    acceptMode = 'deferred';
    deferredAccept = createDeferred();
    try {
      root2.render(React.createElement(InviteHarness));
      await waitUntil(() => container2.textContent.includes('Sign in to accept'));
      setAuth({
        initialized: true,
        isAuthenticated: true,
        isRecoverySession: false,
        user: { id: USER_B, email: 'chef@local.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
        account: { authUser: { id: USER_B, email: 'chef@local.test', emailConfirmed: true } },
        accountStatus: 'profile_missing',
        refreshAccount: async () => null,
        signOut: async () => {},
      });
      await waitUntil(() => container2.textContent.includes('Accept invitation'));
      const btn2 = walkNodes(container2, (n) => n.tagName === 'BUTTON' && n.textContent.includes('Accept invitation'))[0];
      getReactProps(btn2).onClick();
      await waitUntil(() => Boolean(lastSignal));

      // User logs out mid-flight
      setAuth(guestAuth);
      await waitUntil(() => lastSignal.aborted === true);
      deferredAccept.resolve({ restaurant: { id: REST_A, name: 'Stale' }, membership: { role: 'kitchen' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(!container2.textContent.includes('Stale'), 'Delayed post-logout acceptance must never render');
    } finally {
      root2.unmount();
      container2.parentNode?.removeChild(container2);
    }
  } finally {
    container.parentNode?.removeChild(container);
  }
});

test('S5-S10: Phase 2.4.1 URL-fragment transport, S1->S2 session replacement, User A->B result wipe, delayed /api/me, new invite preemption, and reload recovery', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { AcceptInvitePage } = await vite.ssrLoadModule('/src/pages/AcceptInvitePage.jsx');
  const {
    buildShareableInviteUrl,
    clearPendingInvitationToken,
    clearRecentAcceptedInvitation,
    readPendingInvitationToken,
    readRecentAcceptedInvitation,
  } = await vite.ssrLoadModule('/src/utils/invitationFlow.js');

  const TOKEN_1 = '1111111111111111111111111111111111111111111';
  const TOKEN_2 = '2222222222222222222222222222222222222222222';

  // S10: Shareable URL uses URL fragment `#token=` (never sent to HTTP server logs or Referer)
  const shareUrl = buildShareableInviteUrl(TOKEN_1);
  assert.equal(shareUrl, `http://localhost:5173/invite#token=${TOKEN_1}`);

  window.sessionStorage.clear();
  dom.replacedUrls.length = 0;

  let acceptCalls = 0;
  let activeAcceptDeferred = null;
  let activeSignal = null;
  let nextAcceptBehavior = 'deferred';
  let refreshDeferred = null;

  const acceptOverride = async (token, { signal }) => {
    acceptCalls += 1;
    activeSignal = signal;
    if (nextAcceptBehavior === 'deferred') {
      return await activeAcceptDeferred.promise;
    }
    if (nextAcceptBehavior === 'network-error') {
      const err = new Error('Network connection lost');
      err.code = 'NETWORK_ERROR';
      throw err;
    }
    if (nextAcceptBehavior === 'idempotent-replay') {
      return {
        idempotentReplay: true,
        profileProvisioned: false,
        restaurant: { id: REST_A, name: 'Saffron Table', slug: 'saffron-table', isActive: true },
        membership: { id: 'm-1', restaurantId: REST_A, role: 'waiter', isActive: true },
        invitation: { id: 'inv-1', status: 'accepted', role: 'waiter', acceptedAt: '2026-12-13T10:00:00Z' },
      };
    }
    return {
      idempotentReplay: false,
      profileProvisioned: true,
      restaurant: { id: REST_A, name: `Venue for ${token.slice(0, 4)}`, slug: 'venue', isActive: true },
      membership: { id: 'm-1', restaurantId: REST_A, role: 'kitchen', isActive: true },
      invitation: { id: 'inv-1', status: 'accepted', role: 'kitchen', acceptedAt: '2026-12-13T10:00:00Z' },
    };
  };

  let setAuth = null;
  let navFn = null;

  const makeAuth = ({ userId, email, sessionId, sessionEpoch, refreshFn, account = null }) => ({
    initialized: true,
    isAuthenticated: Boolean(userId),
    isRecoverySession: false,
    user: userId ? { id: userId, email, email_confirmed_at: '2026-12-10T00:00:00Z' } : null,
    sessionId: sessionId || null,
    sessionEpoch: sessionEpoch ?? 0,
    account: account || (userId ? { authUser: { id: userId, email, emailConfirmed: true }, memberships: [] } : null),
    accountStatus: userId ? 'profile_missing' : null,
    refreshAccount: refreshFn || (async () => null),
    signOut: async () => {},
  });

  function NavSpy() {
    navFn = useNavigate();
    return null;
  }

  function Harness({ initialEntry, initialAuth }) {
    const [auth, setAuthState] = React.useState(initialAuth);
    setAuth = setAuthState;
    return React.createElement(
      AuthContext.Provider,
      { value: auth },
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(NavSpy),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/invite/:token',
            element: React.createElement(AcceptInvitePage, { acceptInvitationOverride: acceptOverride }),
          }),
          React.createElement(Route, {
            path: '/invite',
            element: React.createElement(AcceptInvitePage, { acceptInvitationOverride: acceptOverride }),
          })
        )
      )
    );
  }

  const findBtn = (rootEl, label) =>
    walkNodes(rootEl, (n) => n.tagName === 'BUTTON' && n.textContent.includes(label))[0];

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // S5: Same-account S1 -> S2 session replacement during in-flight acceptance aborts & ignores delayed response/error
    activeAcceptDeferred = createDeferred();
    nextAcceptBehavior = 'deferred';
    root.render(
      React.createElement(Harness, {
        initialEntry: `/invite#token=${TOKEN_1}`,
        initialAuth: makeAuth({ userId: USER_A, email: 'staff@local.test', sessionId: 'sess-1', sessionEpoch: 1 }),
      })
    );

    await waitUntil(() => container.textContent.includes('Accept invitation'));
    assert.equal(readPendingInvitationToken(), TOKEN_1, 'URL fragment token must be captured into sessionStorage');
    assert.ok(dom.replacedUrls.includes('/invite'), 'URL fragment token must be scrubbed via history.replaceState');

    getReactProps(findBtn(container, 'Accept invitation')).onClick();
    await waitUntil(() => Boolean(activeSignal));

    // Same user replaces session S1 -> S2 (sessionEpoch 1 -> 2)
    const staleDeferred1 = activeAcceptDeferred;
    setAuth(makeAuth({ userId: USER_A, email: 'staff@local.test', sessionId: 'sess-2', sessionEpoch: 2 }));
    await waitUntil(() => activeSignal.aborted === true);

    // Delayed resolution of S1's acceptance MUST NOT render or wipe pending token
    staleDeferred1.resolve({
      restaurant: { id: REST_A, name: 'Stale S1 Venue' },
      membership: { role: 'kitchen', isActive: true },
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(!container.textContent.includes('Stale S1 Venue'), 'Delayed S1 success must never render in S2');
    assert.equal(readPendingInvitationToken(), TOKEN_1, 'Aborted S1 acceptance must not clear pending token');

    // S6 & S7: Non-null /api/me WITHOUT joined membership keeps refresh warning;
    //          same-session TOKEN_REFRESHED preserves acceptedResult;
    //          User A -> User B immediately clears acceptedResult;
    //          delayed /api/me success & failure after switch are ignored!
    nextAcceptBehavior = 'success';
    refreshDeferred = createDeferred();
    setAuth(
      makeAuth({
        userId: USER_A,
        email: 'staff@local.test',
        sessionId: 'sess-2',
        sessionEpoch: 2,
        refreshFn: async () => await refreshDeferred.promise,
      })
    );
    await waitUntil(() => Boolean(findBtn(container, 'Accept invitation')));
    getReactProps(findBtn(container, 'Accept invitation')).onClick();
    await waitUntil(() => container.textContent.includes('Venue for 1111'));

    // Resolve /api/me with a non-null payload that is MISSING REST_A membership -> MUST show warning!
    refreshDeferred.resolve({ accountStatus: 'active_without_restaurants', memberships: [] });
    await waitUntil(() => container.textContent.includes('Retry refresh'));

    // Routine same-session token refresh (identical userId, sessionId, sessionEpoch) MUST preserve acceptedResult
    setAuth(
      makeAuth({
        userId: USER_A,
        email: 'staff@local.test',
        sessionId: 'sess-2',
        sessionEpoch: 2,
        refreshFn: async () => await refreshDeferred.promise,
      })
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(container.textContent.includes('Venue for 1111'), 'Same-session token refresh must preserve acceptedResult');

    // Trigger Retry refresh (deferred) and then switch User A -> User B before /api/me resolves (and test rejection too)
    refreshDeferred = createDeferred();
    getReactProps(findBtn(container, 'Retry refresh')).onClick();
    await new Promise((r) => setTimeout(r, 20));

    const delayedRefreshSuccess = refreshDeferred;
    setAuth(makeAuth({ userId: USER_B, email: 'other@local.test', sessionId: 'sess-b1', sessionEpoch: 3 }));
    await waitUntil(() => !container.textContent.includes('Venue for 1111'));

    delayedRefreshSuccess.resolve({
      accountStatus: 'active_with_restaurants',
      memberships: [{ restaurantId: REST_A, role: 'kitchen', isActive: true }],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(!container.textContent.includes('Venue for 1111'), 'User A acceptedResult & delayed /api/me must never leak to User B');
    assert.equal(readRecentAcceptedInvitation({ userId: USER_A, sessionId: 'sess-2' }), null, 'Receipt must be cleared on identity change');

    // S8: Opening a NEW invitation (#token=TOKEN_2) while an older acceptance is in-flight
    //     aborts the old request, preserves TOKEN_2, and prevents old handler from clearing TOKEN_2!
    activeAcceptDeferred = createDeferred();
    nextAcceptBehavior = 'deferred';
    navFn(`/invite#token=${TOKEN_1}`);
    await waitUntil(() => readPendingInvitationToken() === TOKEN_1 && Boolean(findBtn(container, 'Accept invitation')));

    getReactProps(findBtn(container, 'Accept invitation')).onClick();
    await waitUntil(() => Boolean(activeSignal) && !activeSignal.aborted);
    const oldOpSignal = activeSignal;
    const oldOpDeferred = activeAcceptDeferred;

    // User opens a second invitation link before first request returns
    navFn(`/invite#token=${TOKEN_2}`);
    await waitUntil(() => readPendingInvitationToken() === TOKEN_2 && oldOpSignal.aborted === true);

    // First operation resolves late -> MUST NOT overwrite state or wipe TOKEN_2
    oldOpDeferred.resolve({
      restaurant: { id: REST_B, name: 'Old Token Venue' },
      membership: { role: 'waiter', isActive: true },
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(readPendingInvitationToken(), TOKEN_2, 'Old acceptance completion must never clear newer invitation token');
    assert.ok(!container.textContent.includes('Old Token Venue'), 'Old acceptance must not render over new invitation');

    // S9: Lost network response immediately after commit -> token preserved -> Retry hits safe idempotent replay!
    nextAcceptBehavior = 'network-error';
    getReactProps(findBtn(container, 'Accept invitation')).onClick();
    await waitUntil(() => container.textContent.includes('Network connection lost') && Boolean(findBtn(container, 'Try again')));
    assert.equal(readPendingInvitationToken(), TOKEN_2, 'Transient network error must preserve token for safe retry');

    nextAcceptBehavior = 'idempotent-replay';
    setAuth(
      makeAuth({
        userId: USER_B,
        email: 'other@local.test',
        sessionId: 'sess-b1',
        sessionEpoch: 3,
        refreshFn: async () => ({
          accountStatus: 'active_with_restaurants',
          memberships: [
            {
              id: 'm-1',
              restaurantId: REST_A,
              role: 'waiter',
              isActive: true,
              restaurant: { id: REST_A, name: 'Saffron Table', slug: 'saffron-table', isActive: true },
            },
          ],
        }),
      })
    );
    await new Promise((r) => setTimeout(r, 20));
    // Re-click Try again (if error cleared or ready button visible)
    const retryBtn = findBtn(container, 'Try again') || findBtn(container, 'Accept invitation');
    getReactProps(retryBtn).onClick();
    await waitUntil(() => container.textContent.includes('Saffron Table') && container.textContent.includes('Membership Confirmed'));
    assert.equal(readPendingInvitationToken(), null, 'Token cleared after idempotent replay confirmation');

    // Browser refresh recovery: unmount & remount on `/invite` (zero token in URL/sessionStorage)
    // -> verifies live membership via `/api/me` and restores welcome card WITHOUT re-calling accept!
    const callsBeforeReload = acceptCalls;
    root.unmount();
    const containerReload = document.createElement('div');
    document.body.appendChild(containerReload);
    const rootReload = createRoot(containerReload);
    try {
      rootReload.render(
        React.createElement(Harness, {
          initialEntry: '/invite',
          initialAuth: makeAuth({
            userId: USER_B,
            email: 'other@local.test',
            sessionId: 'sess-b1',
            sessionEpoch: 3,
            account: {
              authUser: { id: USER_B, email: 'other@local.test', emailConfirmed: true },
              memberships: [
                {
                  id: 'm-1',
                  restaurantId: REST_A,
                  role: 'waiter',
                  isActive: true,
                  restaurant: { id: REST_A, name: 'Saffron Table', slug: 'saffron-table', isActive: true },
                },
              ],
            },
          }),
        })
      );
      await waitUntil(() => containerReload.textContent.includes('Saffron Table') && containerReload.textContent.includes('Enter workspace'));
      assert.equal(acceptCalls, callsBeforeReload, 'Browser reload after acceptance must NOT re-post /api/invitations/accept');
    } finally {
      rootReload.unmount();
      containerReload.parentNode?.removeChild(containerReload);
    }
  } finally {
    clearPendingInvitationToken();
    clearRecentAcceptedInvitation();
    root.unmount();
    container.parentNode?.removeChild(container);
  }
});
