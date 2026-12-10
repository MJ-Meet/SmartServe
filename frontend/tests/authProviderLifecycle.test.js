/**
 * SmartServe — Dynamic Mounted AuthProvider Lifecycle Regression Tests
 *
 * Actually mounts `<AuthProvider>` via `react-dom/client` (`createRoot`) inside a
 * lightweight zero-dependency DOM shim with deterministic deferred promises to test
 * real asynchronous state transitions, race conditions, cross-tab reconciliation,
 * session-bound recovery markers, and active restaurant tenant cleanup.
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

const makeJwt = (sub, sessionId) => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, session_id: sessionId })).toString('base64url');
  return `${h}.${p}.sig`;
};

const makeSession = (userId, sessionId, email = `${userId}@local.test`) => ({
  access_token: makeJwt(userId, sessionId),
  user: { id: userId, email, email_confirmed_at: '2026-12-10T00:00:00Z' },
});

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/**
 * Minimal zero-dependency DOM + window/sessionStorage shim sufficient for
 * React 18 `createRoot().render()` and `window` `storage` events in Node.js.
 */
const installMinimalDom = () => {
  const listeners = new Map();
  const ss = new Map();

  class MiniNode {
    constructor(nodeType, tagName = null, ownerDocument = null) {
      this.nodeType = nodeType;
      this.tagName = tagName;
      this.nodeName = tagName || '#text';
      this.ownerDocument = ownerDocument;
      this.childNodes = [];
      this.parentNode = null;
      this.style = {};
      this._attrs = new Map();
      this._text = '';
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get textContent() {
      if (this.nodeType === 3) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this._text = String(val ?? '');
      this.childNodes = [];
    }
    get nodeValue() {
      return this._text;
    }
    set nodeValue(val) {
      this._text = String(val ?? '');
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
      this._attrs.set(k, String(v));
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    addEventListener() {}
    removeEventListener() {}
  }

  const doc = {
    nodeType: 9,
    nodeName: '#document',
    documentElement: null,
    activeElement: null,
    defaultView: null,
    createElement: (tag) => new MiniNode(1, tag.toUpperCase(), doc),
    createElementNS: (_ns, tag) => new MiniNode(1, tag.toUpperCase(), doc),
    createTextNode: (text) => {
      const n = new MiniNode(3, null, doc);
      n._text = String(text ?? '');
      return n;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.documentElement = doc.createElement('html');

  const win = {
    document: doc,
    location: { origin: 'http://localhost:5173', pathname: '/', search: '', hash: '' },
    navigator: { userAgent: 'node-test' },
    sessionStorage: {
      getItem: (k) => (ss.has(k) ? ss.get(k) : null),
      setItem: (k, v) => ss.set(k, String(v)),
      removeItem: (k) => ss.delete(k),
      clear: () => ss.clear(),
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchStorage: (key) => {
      for (const fn of listeners.get('storage') || []) {
        fn({ key });
      }
    },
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

const flush = async (ticks = 6) => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
};

let vite;
let AuthProvider;
let useAuth;
let RECOVERY_BINDING_STORAGE_KEY;
let createRoot;
let dom;

test.before(async () => {
  dom = installMinimalDom();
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

  const authMod = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  AuthProvider = authMod.AuthProvider;
  useAuth = authMod.useAuth;
  RECOVERY_BINDING_STORAGE_KEY = authMod.RECOVERY_BINDING_STORAGE_KEY;
});

test.after(async () => {
  if (vite) await vite.close();
});

const mountProvider = async ({ mockClient, fetchIdentity }) => {
  let latestAuth = null;
  let activeRestaurantId = 'rest-initial-1';
  let tenantResets = 0;

  function Inspector() {
    latestAuth = useAuth();
    return React.createElement(
      'div',
      null,
      `user=${latestAuth.user?.id || 'none'}|status=${latestAuth.accountStatus || 'none'}|recovery=${latestAuth.isRecoverySession}|err=${latestAuth.accountError || 'none'}|notice=${latestAuth.authNotice || 'none'}`
    );
  }

  const container = dom.doc.createElement('div');
  const root = createRoot(container);
  root.render(
    React.createElement(
      AuthProvider,
      {
        supabaseClientOverride: mockClient,
        fetchAccountIdentityOverride: fetchIdentity,
        onIdentityChange: () => {
          tenantResets += 1;
          activeRestaurantId = null;
        },
      },
      React.createElement(Inspector)
    )
  );
  await flush();

  return {
    getAuth: () => latestAuth,
    getText: () => container.textContent,
    getTenantResets: () => tenantResets,
    getActiveRestaurant: () => activeRestaurantId,
    setActiveRestaurant: (id) => {
      activeRestaurantId = id;
    },
    unmount: async () => {
      root.unmount();
      await flush(3);
    },
  };
};

test('D1-D5: Initial hydration race, User A->B isolation, stale /api/me discard, logout race, and out-of-order storage sync', async () => {
  dom.ss.clear();

  const initialGetSession = createDeferred();
  let storageGetSessionQueue = [];
  let authListener = null;

  const mockClient = {
    auth: {
      onAuthStateChange: (cb) => {
        authListener = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: () => {
        if (storageGetSessionQueue.length > 0) {
          return storageGetSessionQueue.shift().promise;
        }
        return initialGetSession.promise;
      },
      signOut: async () => ({ error: null }),
    },
  };

  const meDeferreds = [];
  const fetchIdentity = (signal) => {
    const d = createDeferred();
    d.signal = signal;
    meDeferreds.push(d);
    return d.promise;
  };

  const harness = await mountProvider({ mockClient, fetchIdentity });

  // 1. Newer SIGNED_IN (User A) arrives BEFORE initial getSession() resolves
  const sessA = makeSession('user-A', 'sess-A1');
  authListener('SIGNED_IN', sessA);
  await flush();
  assert.equal(harness.getAuth().user.id, 'user-A');
  assert.equal(meDeferreds.length, 1);

  // Stale initial getSession() resolves with null -> MUST BE DISCARDED
  initialGetSession.resolve({ data: { session: null } });
  await flush();
  assert.equal(harness.getAuth().user.id, 'user-A', 'Stale initial getSession must not overwrite User A');

  // Set active restaurant for User A
  harness.setActiveRestaurant('rest-A');

  // 2 & 3. Direct User A -> User B transition while User A's /api/me is STILL PENDING
  const sessB = makeSession('user-B', 'sess-B1');
  authListener('SIGNED_IN', sessB);
  await flush();

  assert.equal(harness.getAuth().user.id, 'user-B');
  assert.equal(harness.getActiveRestaurant(), null, 'Active restaurant must clear synchronously on User A -> User B');
  assert.equal(harness.getAuth().account, null, 'User A account must clear immediately');
  assert.equal(meDeferreds[0].signal.aborted, true, 'User A /api/me AbortController must abort');
  assert.equal(meDeferreds.length, 2);

  // Stale User A /api/me resolves AFTER User B signed in -> MUST BE DISCARDED
  meDeferreds[0].resolve({
    authUser: { id: 'user-A', email: 'user-A@local.test', emailConfirmed: true },
    accountStatus: 'active_with_restaurants',
    profile: { id: 'user-A', fullName: 'Alice' },
    memberships: [{ id: 'm-A' }],
  });
  await flush();
  assert.equal(harness.getAuth().account, null, 'Stale User A account must not repopulate under User B');

  // Resolve User B /api/me -> visible state reflects User B
  meDeferreds[1].resolve({
    authUser: { id: 'user-B', email: 'user-B@local.test', emailConfirmed: true },
    accountStatus: 'active_no_restaurants',
    profile: { id: 'user-B', fullName: 'Bob' },
    memberships: [],
  });
  await flush();
  assert.equal(harness.getAuth().accountStatus, 'active_no_restaurants');
  assert.equal(harness.getAuth().profile.fullName, 'Bob');

  // 5a. Concurrent storage reconciliation race:
  // Older storage sync starts first (would return stale User A), newer storage sync starts
  // second and resolves first with current User B (a no-op that does NOT increment authEventSeqRef).
  // When the older storage sync finally resolves, storageSyncGenRef MUST discard it!
  const olderStorageSync = createDeferred();
  const newerStorageSync = createDeferred();
  storageGetSessionQueue.push(olderStorageSync, newerStorageSync);
  dom.win.dispatchStorage('sb-local-auth-token');
  dom.win.dispatchStorage('sb-local-auth-token');
  await flush(2);
  newerStorageSync.resolve({ data: { session: sessB } });
  await flush(2);
  olderStorageSync.resolve({ data: { session: sessA } });
  await flush(3);
  assert.equal(
    harness.getAuth().user.id,
    'user-B',
    'Older concurrent storage reconciliation must not override newer storage reconciliation'
  );

  // 5b. Out-of-order storage reconciliation: storage sync starts, then SIGNED_OUT fires before storage resolves
  const slowStorageSync = createDeferred();
  storageGetSessionQueue.push(slowStorageSync);
  dom.win.dispatchStorage('sb-local-auth-token');
  await flush(2);

  // Trigger a new /api/me refresh then immediately sign out while both storage sync & /api/me are pending
  const pendingMePromise = harness.getAuth().refreshAccount('user-B');
  await flush(2);
  await harness.getAuth().signOut();
  await flush();

  // 4. Stale pending /api/me resolves after logout -> MUST BE DISCARDED
  meDeferreds[2].resolve({
    authUser: { id: 'user-B', email: 'user-B@local.test', emailConfirmed: true },
    accountStatus: 'active_no_restaurants',
    profile: { id: 'user-B', fullName: 'Bob' },
    memberships: [],
  });
  await pendingMePromise;
  // Stale storage sync resolves with User B after logout -> MUST BE DISCARDED
  slowStorageSync.resolve({ data: { session: sessB } });
  await flush();

  assert.equal(harness.getAuth().user, null, 'Stale storage sync must not restore signed-out user');
  assert.equal(harness.getAuth().account, null, 'Stale /api/me must not restore signed-out account');
  assert.equal(harness.getAuth().authNotice, 'You have been signed out safely.');

  await harness.unmount();
});

test('D6-D11: Token refresh preservation, session-bound recovery replacement, failed signIn/signOut, delayed callback, and malformed /api/me', async () => {
  dom.ss.clear();

  let authListener = null;
  let signOutShouldFail = false;
  let signInShouldFail = false;
  let nextMeResponse = null;

  const mockClient = {
    auth: {
      onAuthStateChange: (cb) => {
        authListener = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: async () => ({ data: { session: null } }),
      signInWithPassword: async () => {
        if (signInShouldFail) return { data: null, error: new Error('Invalid credentials') };
        return { data: { session: makeSession('user-1', 'sess-new') }, error: null };
      },
      signOut: async () => {
        if (signOutShouldFail) return { error: new Error('Sign out network failure') };
        return { error: null };
      },
      updateUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }),
    },
  };

  const harness = await mountProvider({
    mockClient,
    fetchIdentity: async () => nextMeResponse,
  });

  // 6 & 8. Verified recovery session on (user-1, sess-rec-1)
  const recSess = makeSession('user-1', 'sess-rec-1');
  authListener('PASSWORD_RECOVERY', recSess);
  await flush();
  assert.equal(harness.getAuth().isRecoverySession, true);
  assert.ok(dom.ss.get(RECOVERY_BINDING_STORAGE_KEY)?.includes('sess-rec-1'));

  // Same-session TOKEN_REFRESHED preserves verified recovery state
  const refreshedRecSess = makeSession('user-1', 'sess-rec-1');
  authListener('TOKEN_REFRESHED', refreshedRecSess);
  await flush();
  assert.equal(harness.getAuth().isRecoverySession, true, 'Same-session TOKEN_REFRESHED must preserve recovery');

  // Failed signIn MUST NOT discard an unfinished recovery session
  signInShouldFail = true;
  await assert.rejects(
    () => harness.getAuth().signIn({ email: 'user-1@local.test', password: 'wrong' }),
    /Invalid credentials/
  );
  await flush();
  assert.equal(harness.getAuth().isRecoverySession, true, 'Failed signIn must not discard unfinished recovery');

  // 7. Different ordinary session for the SAME user (sess-ord-2) MUST invalidate old recovery marker!
  nextMeResponse = {
    authUser: { id: 'user-1', email: 'user-1@local.test', emailConfirmed: true },
    accountStatus: 'active_with_restaurants',
    profile: { id: 'user-1', fullName: 'Owner One' },
    memberships: [{ id: 'm1' }],
  };
  const ordinarySessSameUser = makeSession('user-1', 'sess-ord-2');
  authListener('SIGNED_IN', ordinarySessSameUser);
  await flush();
  assert.equal(harness.getAuth().isRecoverySession, false, 'New ordinary session for same user must not inherit old recovery marker');
  assert.equal(dom.ss.get(RECOVERY_BINDING_STORAGE_KEY), undefined, 'Obsolete recovery marker must be cleared');
  assert.equal(harness.getAuth().accountStatus, 'active_with_restaurants');

  // Routine same-user TOKEN_REFRESHED preserves valid account & activeRestaurant
  harness.setActiveRestaurant('rest-active-1');
  authListener('TOKEN_REFRESHED', makeSession('user-1', 'sess-ord-2'));
  await flush();
  assert.equal(harness.getAuth().accountStatus, 'active_with_restaurants');
  assert.equal(harness.getActiveRestaurant(), 'rest-active-1', 'Routine token refresh must preserve activeRestaurant');

  // 9. Delayed recovery callback from old session MUST NOT mark the different active session as verified
  const delayedAccepted = harness.getAuth().markRecoverySessionVerified(recSess);
  await flush();
  assert.equal(delayedAccepted, false, 'Delayed callback for old session must be rejected');
  assert.equal(harness.getAuth().isRecoverySession, false);

  // 10. Failed logout MUST NOT set success notice or falsely clear user/account
  signOutShouldFail = true;
  await assert.rejects(() => harness.getAuth().signOut(), /Sign out network failure/);
  await flush();
  assert.equal(harness.getAuth().authNotice, '', 'Failed signOut must not emit success notice');
  assert.equal(harness.getAuth().user.id, 'user-1', 'Failed signOut must not falsely clear user');

  // 11. Malformed /api/me response (missing authUser.id) MUST fail closed
  nextMeResponse = { authUser: {}, accountStatus: 'active_with_restaurants' };
  await harness.getAuth().refreshAccount('user-1');
  await flush();
  assert.equal(harness.getAuth().account, null, 'Malformed /api/me without authUser.id must be rejected');
  assert.match(harness.getAuth().accountError, /Unable to verify authenticated account identity/i);

  // Cleanup: valid sign-out clears everything cleanly
  signOutShouldFail = false;
  await harness.getAuth().signOut();
  await flush();
  assert.equal(harness.getAuth().user, null);
  assert.equal(harness.getAuth().authNotice, 'You have been signed out safely.');

  await harness.unmount();
});
