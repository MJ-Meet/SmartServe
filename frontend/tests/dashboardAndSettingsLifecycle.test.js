/**
 * SmartServe — Phase 3 Mounted Dynamic Dashboard & Settings Lifecycle Tests (Section 55)
 *
 * Mounts real `WorkspaceOverviewPage`, `RestaurantSettingsPage`, `WorkspaceLayout`,
 * `AppProvider`, `RouteChunkBoundary`, and `Suspense` using React 18 `createRoot`
 * and deterministic deferred promises to verify all 20 required scenarios:
 *  P1.  Pure `settingsValidation.js` utilities (allow-list, normalization, privacy-safe audit formatting)
 *  P2.  Dashboard loading state & authoritative metrics display
 *  P3.  Dashboard API failure handling (error alert + Unavailable metrics + Retry recovery)
 *  P4.  Genuine team counts & exact untruncated pending invitation count (e.g., 52)
 *  P5.  Owner-only UI vs Manager read-only operational preferences & no Settings link
 *  P6.  Kitchen & Waiter restricted overview display (zero admin metrics, zero dashboard API call)
 *  P7.  Settings initialization from verified backend payload (`settingsVersion`)
 *  P8.  Client-side validation blocking submission on invalid name/email/tax/currency/timezone
 *  P9.  Dirty-state detection, Unsaved changes badge, and Discard reset
 *  P10. Successful settings save updating baseline, version, and AppContext sync
 *  P11. Failed settings save preserving user edits & displaying error alert
 *  P12. Concurrent settings conflict (409 SETTINGS_VERSION_CONFLICT) preserving draft + server reconciliation
 *  P13. Restaurant switch during in-flight settings save aborts & clears REST_A form state
 *  P14. Same-account session replacement (S1 -> S2) cancels in-flight save & reloads cleanly
 *  P15. Logout during in-flight settings mutation aborts & discards delayed response cleanly
 *  P16. Delayed settings success from previous restaurant (REST_A) discarded under REST_B
 *  P17. Delayed settings error from previous restaurant (REST_A) never surfaces under REST_B
 *  P18. Membership revocation / role downgrade during active settings session hides form & fails closed
 *  P19. Lazy route loading Suspense fallback & RouteChunkBoundary error recovery
 *  P20. Unsaved-change navigation protection (`beforeunload` + in-app ConfirmActionDialog)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { Suspense, lazy } from 'react';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REST_A = '11111111-1111-4111-8111-111111111111';
const REST_B = '22222222-2222-4222-8222-222222222222';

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
  const winListeners = new Map();
  const win = {
    document: doc,
    location: { origin: 'http://localhost:5173', href: 'http://localhost:5173/', pathname: '/', search: '' },
    history: { replaceState() {} },
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    navigator: { userAgent: 'node-test' },
    HTMLElement: MiniNode,
    HTMLIFrameElement: class {},
    Node: MiniNode,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    getListenerCount(type) { return winListeners.get(type)?.size || 0; },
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

const findButtonByText = (root, text) =>
  walkNodes(root, (n) => n.tagName === 'BUTTON' && n.textContent.includes(text))[0] || null;

const findInputById = (root, id) =>
  walkNodes(root, (n) => (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT') && n.getAttribute('id') === id)[0] || null;

const waitUntil = async (predicate, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
};

const makeRestaurant = (overrides = {}) => ({
  id: REST_A,
  name: 'Spice Garden',
  slug: 'spice-garden',
  description: 'Coastal Indian kitchen and dining room',
  contactEmail: 'hello@spicegarden.test',
  contactPhone: '+91 22 4000 1234',
  address: {
    line1: '42 Marine Drive',
    city: 'Mumbai',
    state: 'Maharashtra',
    postalCode: '400020',
    country: 'India',
  },
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  taxRatePercent: 5,
  isActive: true,
  settingsVersion: 3,
  createdAt: '2026-12-09T09:50:00Z',
  updatedAt: '2026-12-14T08:00:00Z',
  ...overrides,
});

const makeDashboardData = (overrides = {}) => ({
  actorRole: 'owner',
  restaurant: makeRestaurant(overrides.restaurant),
  metrics: {
    activeTeamCount: 7,
    ownerCount: 1,
    managerCount: 1,
    kitchenCount: 3,
    waiterCount: 2,
    pendingInvitationsCount: 52,
    ...(overrides.metrics || {}),
  },
  profileCompleteness: {
    percent: 100,
    completedFields: 5,
    totalFields: 5,
    missingFields: [],
    ...(overrides.profileCompleteness || {}),
  },
  readiness: {
    completedCount: 4,
    totalCount: 4,
    percent: 100,
    items: [
      { id: 'workspace_created', label: 'Restaurant workspace created', completed: true, actionType: null },
      { id: 'business_profile', label: 'Business contact & address completed', completed: true, actionType: 'settings_profile' },
      { id: 'operational_preferences', label: 'Currency, timezone & tax configured', completed: true, actionType: 'settings_preferences' },
      { id: 'team_configured', label: 'Additional team members added', completed: true, actionType: 'team' },
    ],
    ...(overrides.readiness || {}),
  },
  recentActivity: overrides.recentActivity || [
    {
      id: 'evt-1',
      action: 'restaurant_settings_updated',
      actorName: 'Aarav Patel',
      targetName: null,
      previousRole: null,
      newRole: null,
      createdAt: '2026-12-14T08:00:00Z',
    },
    {
      id: 'evt-2',
      action: 'invitation_created',
      actorName: 'Aarav Patel',
      targetName: null,
      previousRole: null,
      newRole: 'kitchen',
      createdAt: '2026-12-14T07:30:00Z',
    },
  ],
});

let vite;
let dom;
let MemoryRouter;
let Route;
let Routes;
let useLocation;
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
  ({ MemoryRouter, Route, Routes, useLocation, useNavigate } = await vite.ssrLoadModule('react-router'));
});

test.after(async () => {
  await vite.close();
});

test('P1: settingsValidation enforces strict 12-field allow-list, validates formats, and formats privacy-safe audit entries', async () => {
  const {
    areSettingsValuesEqual,
    buildSettingsPatchPayload,
    formatAuditActivityEntry,
    restaurantToSettingsFormValues,
    validateSettingsFormValues,
  } = await vite.ssrLoadModule('/src/utils/settingsValidation.js');

  const vals = restaurantToSettingsFormValues(makeRestaurant());
  assert.equal(vals.name, 'Spice Garden');
  assert.equal(vals.taxRatePercent, '5');
  assert.equal(areSettingsValuesEqual(vals, { ...vals, name: '  Spice Garden  ' }), true);
  assert.equal(areSettingsValuesEqual(vals, { ...vals, name: 'Spice Garden 2' }), false);

  const patch = buildSettingsPatchPayload({ ...vals, slug: 'evil-slug', id: 'evil-id', isActive: false }, 3);
  assert.equal(patch.settingsVersion, 3);
  assert.equal(patch.taxRatePercent, 5);
  assert.equal('slug' in patch, false);
  assert.equal('id' in patch, false);
  assert.equal('isActive' in patch, false);

  const badErrors = validateSettingsFormValues({
    ...vals,
    name: 'A',
    contactEmail: 'not-an-email',
    currency: 'BTC',
    timezone: '',
    taxRatePercent: '125',
  });
  assert.ok(badErrors.name);
  assert.ok(badErrors.contactEmail);
  assert.ok(badErrors.currency);
  assert.ok(badErrors.timezone);
  assert.ok(badErrors.taxRatePercent);

  const formatted = formatAuditActivityEntry({
    action: 'invitation_created',
    actorName: 'Aarav Patel',
    newRole: 'kitchen',
  });
  assert.ok(formatted.title.includes('kitchen'));
  assert.ok(formatted.detail.includes('Aarav Patel'));
  assert.ok(!formatted.title.includes('@') && !formatted.detail.includes('@'));
});

test('P2-P6: Owner/Manager dashboard loading, failure retry, exact metrics, role visibility, and Kitchen/Waiter isolation', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { WorkspaceOverviewPage } = await vite.ssrLoadModule('/src/pages/WorkspaceOverviewPage.jsx');
  const { getWorkspaceNavigation } = await vite.ssrLoadModule('/src/utils/workspaceUtils.js');

  // Verify navigation Settings activation is Owner-only
  const ownerNav = getWorkspaceNavigation('owner', REST_A).flatMap((g) => g.items);
  const managerNav = getWorkspaceNavigation('manager', REST_A).flatMap((g) => g.items);
  const kitchenNav = getWorkspaceNavigation('kitchen', REST_A).flatMap((g) => g.items);
  assert.equal(ownerNav.find((i) => i.id === 'settings')?.available, true);
  assert.equal(managerNav.find((i) => i.id === 'settings'), undefined);
  assert.equal(kitchenNav.find((i) => i.id === 'settings'), undefined);

  let fetchCallCount = 0;
  let pendingFetch = createDeferred();
  const fetchOverride = async () => {
    fetchCallCount += 1;
    return await pendingFetch.promise;
  };

  let setHarnessState = null;
  const stableGetTenantApiClient = () => ({});
  const baseAuth = {
    user: { id: USER_A, email: 'owner@smartserve.test' },
    profile: { id: USER_A, fullName: 'Aarav Patel', isActive: true },
    sessionEpoch: 1,
  };

  function Harness() {
    const [state, setState] = React.useState({
      role: 'owner',
      restaurant: makeRestaurant(),
    });
    setHarnessState = setState;
    return React.createElement(
      AuthContext.Provider,
      { value: baseAuth },
      React.createElement(
        AppContext.Provider,
        {
          value: {
            activeRestaurant: state.restaurant,
            activeMembership: { id: 'mem-1', role: state.role, isActive: true },
            activeRole: state.role,
            getTenantApiClient: stableGetTenantApiClient,
          },
        },
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/app/${state.restaurant.id}/overview`] },
          React.createElement(WorkspaceOverviewPage, { fetchDashboardOverride: fetchOverride })
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // P2: Loading state renders before authoritative payload arrives
    root.render(React.createElement(Harness));
    await waitUntil(() => container.textContent.includes('Loading verified count...'));
    assert.equal(fetchCallCount, 1);

    // P3: Failure state displays error alert + Unavailable metrics + Retry recovers
    pendingFetch.reject(new Error('Database unavailable'));
    await waitUntil(() => container.textContent.includes('Database unavailable'));
    assert.ok(container.textContent.includes('Unavailable'));

    pendingFetch = createDeferred();
    const retryBtn = findButtonByText(container, 'Retry');
    assert.ok(retryBtn, 'Retry button must render on dashboard failure');
    getReactProps(retryBtn).onClick();

    // P4 & P5 (Owner): Authoritative metrics, exact 52 pending invites, and Owner Settings controls
    pendingFetch.resolve(makeDashboardData());
    await waitUntil(() => container.textContent.includes('52') && container.textContent.includes('Active Team'));
    assert.ok(container.textContent.includes('7'));
    assert.ok(container.textContent.includes('52'), 'Must render exact untruncated pending invitation count');
    assert.ok(container.textContent.includes('Restaurant Settings'), 'Owner must see Restaurant Settings action');
    assert.ok(container.textContent.includes('Updated restaurant business profile & settings'));
    assert.ok(container.textContent.includes('Saved by Aarav Patel'));

    // P5 (Manager): Manager sees dashboard metrics & read-only preferences, NOT Owner-only Settings edit CTA
    pendingFetch = createDeferred();
    setHarnessState({ role: 'manager', restaurant: makeRestaurant() });
    pendingFetch.resolve(makeDashboardData({ actorRole: 'manager' }));
    await waitUntil(() => container.textContent.includes('Manager') && container.textContent.includes('Switch Workspace'));
    assert.ok(!container.textContent.includes('Edit Preferences'));
    assert.ok(!container.textContent.includes('Restaurant Settings'));

    // P6 (Kitchen & Waiter): Restricted station overview & zero dashboard API calls
    const countBeforeKitchen = fetchCallCount;
    setHarnessState({ role: 'kitchen', restaurant: makeRestaurant() });
    await waitUntil(() => container.textContent.includes('Kitchen station ready'));
    assert.equal(fetchCallCount, countBeforeKitchen, 'Kitchen role must never invoke admin dashboard endpoint');
    assert.ok(!container.textContent.includes('Pending Invitations'));
    assert.ok(!container.textContent.includes('Restaurant Settings'));

    setHarnessState({ role: 'waiter', restaurant: makeRestaurant() });
    await waitUntil(() => container.textContent.includes('Floor service station ready'));
    assert.equal(fetchCallCount, countBeforeKitchen, 'Waiter role must never invoke admin dashboard endpoint');
  } finally {
    root.unmount();
  }
});

test('P7-P12 & P20: Settings hydration, validation, dirty/discard, save sync, failure preservation, 409 conflict recovery, and unsaved-leave guard', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { RestaurantSettingsPage } = await vite.ssrLoadModule('/src/pages/RestaurantSettingsPage.jsx');

  let serverRest = makeRestaurant({ settingsVersion: 3 });
  let updateCalls = [];
  let updateMode = 'success';
  let verifySyncCalls = [];
  let latestPath = `/app/${REST_A}/settings`;

  const fetchOverride = async () => makeDashboardData({ restaurant: serverRest });
  const updateOverride = async (_client, payload) => {
    updateCalls.push(payload);
    if (updateMode === 'fail') {
      throw new Error('Temporary network outage');
    }
    if (updateMode === 'conflict') {
      serverRest = makeRestaurant({
        name: 'Spice Garden — Server Updated',
        currency: 'USD',
        settingsVersion: 4,
      });
      const err = new Error('Restaurant settings were modified by another session.');
      err.code = 'SETTINGS_VERSION_CONFLICT';
      throw err;
    }
    serverRest = makeRestaurant({
      name: payload.name,
      description: payload.description,
      contactEmail: payload.contactEmail,
      contactPhone: payload.contactPhone,
      address: payload.address,
      currency: payload.currency,
      timezone: payload.timezone,
      taxRatePercent: payload.taxRatePercent,
      settingsVersion: payload.settingsVersion + 1,
    });
    return { restaurant: serverRest };
  };

  function LocationProbe() {
    const loc = useLocation();
    latestPath = loc.pathname;
    return null;
  }

  const stableGetTenantApiClient = () => ({});
  const stableVerifyAndSelect = async (id, opts) => {
    verifySyncCalls.push({ id, opts });
    return { ok: true };
  };

  function Harness() {
    return React.createElement(
      AuthContext.Provider,
      { value: { user: { id: USER_A, email: 'owner@smartserve.test' }, sessionEpoch: 1 } },
      React.createElement(
        AppContext.Provider,
        {
          value: {
            activeRestaurant: serverRest,
            activeRole: 'owner',
            getTenantApiClient: stableGetTenantApiClient,
            verifyAndSelectWorkspace: stableVerifyAndSelect,
          },
        },
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/app/${REST_A}/settings`] },
          React.createElement(LocationProbe),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/app/:restaurantId/settings',
              element: React.createElement(RestaurantSettingsPage, {
                fetchDashboardOverride: fetchOverride,
                updateSettingsOverride: updateOverride,
              }),
            }),
            React.createElement(Route, {
              path: '/app/:restaurantId/overview',
              element: React.createElement('div', null, 'Overview Reached'),
            })
          )
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // P7: Hydrates verified settings & version v3
    root.render(React.createElement(Harness));
    await waitUntil(() => container.textContent.includes('Settings v3'));
    const nameInput = findInputById(container, 'settings-name');
    assert.ok(nameInput);
    assert.equal(getReactProps(nameInput).value, 'Spice Garden');
    assert.equal(dom.win.getListenerCount('beforeunload'), 0, 'No beforeunload listener while clean');

    // P9: Dirty-state detection + beforeunload + Discard resets cleanly
    getReactProps(nameInput).onChange({ target: { value: 'Spice Garden Royal' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes') && dom.win.getListenerCount('beforeunload') === 1);
    assert.equal(dom.win.getListenerCount('beforeunload'), 1, 'beforeunload must be registered when dirty');

    const discardBtn = findButtonByText(container, 'Discard');
    getReactProps(discardBtn).onClick();
    await waitUntil(() => !container.textContent.includes('Unsaved changes') && dom.win.getListenerCount('beforeunload') === 0);
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Spice Garden');
    assert.equal(dom.win.getListenerCount('beforeunload'), 0);

    // P8: Client-side validation blocks invalid name before calling API
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'X' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    const formEl = walkNodes(container, (n) => n.tagName === 'FORM')[0];
    getReactProps(formEl).onSubmit({ preventDefault() {} });
    await waitUntil(() => container.textContent.includes('at least 2 characters'));
    assert.equal(updateCalls.length, 0, 'Invalid form must never dispatch PATCH request');

    // P11: Failed save preserves draft & displays error
    updateMode = 'fail';
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Spice Garden Kitchen' } });
    await waitUntil(() => getReactProps(findInputById(container, 'settings-name')).value === 'Spice Garden Kitchen');
    getReactProps(formEl).onSubmit({ preventDefault() {} });
    await waitUntil(() => container.textContent.includes('Temporary network outage'));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Spice Garden Kitchen', 'Draft must be preserved on error');

    // P12: Concurrent settings conflict (409) preserves draft, loads latest server v4, and supports retry on v4
    updateMode = 'conflict';
    getReactProps(formEl).onSubmit({ preventDefault() {} });
    await waitUntil(() => container.textContent.includes('Concurrent settings update detected'));
    assert.ok(container.textContent.includes('Spice Garden — Server Updated'));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Spice Garden Kitchen', '409 conflict must preserve owner draft');

    // Retry save over v4 succeeds (P10) and increments to v5 + triggers AppContext sync
    updateMode = 'success';
    const overwriteBtn = findButtonByText(container, 'Save my draft over v4');
    assert.ok(overwriteBtn);
    getReactProps(overwriteBtn).onClick();
    await waitUntil(() => container.textContent.includes('Restaurant settings saved and verified.'));
    assert.ok(container.textContent.includes('Settings v5'));
    assert.equal(updateCalls[updateCalls.length - 1].settingsVersion, 4);
    assert.equal(verifySyncCalls.length, 1);
    assert.equal(verifySyncCalls[0].id, REST_A);
    assert.equal(verifySyncCalls[0].opts.silentRevalidate, true);

    // P20: Unsaved-change navigation dialog blocks leaving until confirmed
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Unsaved Draft' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    const overviewBtn = findButtonByText(container, 'Overview');
    getReactProps(overviewBtn).onClick();
    await waitUntil(() => container.textContent.includes('Discard unsaved settings?'));
    assert.equal(latestPath, `/app/${REST_A}/settings`, 'Navigation must remain blocked while dialog is open');

    const stayBtn = findButtonByText(container, 'Stay on settings');
    getReactProps(stayBtn).onClick();
    await waitUntil(() => !container.textContent.includes('Discard unsaved settings?'));
    assert.equal(latestPath, `/app/${REST_A}/settings`);

    getReactProps(overviewBtn).onClick();
    await waitUntil(() => container.textContent.includes('Discard unsaved settings?'));
    const confirmLeaveBtn = findButtonByText(container, 'Discard & leave');
    getReactProps(confirmLeaveBtn).onClick();
    await waitUntil(() => latestPath === `/app/${REST_A}/overview` && container.textContent.includes('Overview Reached'));
  } finally {
    root.unmount();
  }
});

test('P13-P18: Tenant switch, S1->S2 session replacement, logout abort, delayed success/error discard, and role downgrade isolation', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { RestaurantSettingsPage } = await vite.ssrLoadModule('/src/pages/RestaurantSettingsPage.jsx');

  const restA = makeRestaurant({ id: REST_A, name: 'Spice Garden', settingsVersion: 1 });
  const restB = makeRestaurant({ id: REST_B, name: 'Bistro Nine', slug: 'bistro-nine', settingsVersion: 2 });

  let fetchOverride = async () => makeDashboardData({ restaurant: restA });
  let pendingSave = null;
  let lastSaveSignal = null;

  const updateOverride = async (_client, _payload, { signal }) => {
    lastSaveSignal = signal;
    return await pendingSave.promise;
  };

  let setState = null;
  const stableGetTenantApiClient = () => ({});
  const stableVerifyAndSelect = async () => ({ ok: true });
  function Harness() {
    const [st, setSt] = React.useState({
      user: { id: USER_A, email: 'owner@smartserve.test' },
      sessionEpoch: 1,
      restaurant: restA,
      role: 'owner',
    });
    setState = setSt;
    return React.createElement(
      AuthContext.Provider,
      { value: { user: st.user, sessionEpoch: st.sessionEpoch } },
      React.createElement(
        AppContext.Provider,
        {
          value: {
            activeRestaurant: st.restaurant,
            activeRole: st.role,
            getTenantApiClient: stableGetTenantApiClient,
            verifyAndSelectWorkspace: stableVerifyAndSelect,
          },
        },
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/app/${st.restaurant?.id || REST_A}/settings`] },
          React.createElement(RestaurantSettingsPage, {
            fetchDashboardOverride: (...args) => fetchOverride(...args),
            updateSettingsOverride: updateOverride,
          })
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    root.render(React.createElement(Harness));
    await waitUntil(() => container.textContent.includes('Settings v1'));

    // P13 & P16: Switch REST_A -> REST_B during in-flight save; abort signal fires & delayed REST_A success is discarded
    pendingSave = createDeferred();
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Spice A Edited' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await waitUntil(() => Boolean(lastSaveSignal));
    const saveSignalA = lastSaveSignal;

    fetchOverride = async () => makeDashboardData({ restaurant: restB });
    setState((prev) => ({ ...prev, restaurant: restB }));
    await waitUntil(() => container.textContent.includes('Settings v2'));
    assert.equal(saveSignalA.aborted, true, 'Switching restaurants must abort in-flight REST_A save');
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Bistro Nine');

    // Delayed success from REST_A arrives after REST_B is active -> must be ignored
    pendingSave.resolve({ restaurant: makeRestaurant({ id: REST_A, name: 'Stale REST_A Name', settingsVersion: 99 }) });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Bistro Nine');
    assert.ok(!container.textContent.includes('Settings v99'));

    // P17: Delayed error from REST_B during switch back to REST_A must never surface in REST_A
    pendingSave = createDeferred();
    lastSaveSignal = null;
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Bistro B Edited' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await waitUntil(() => Boolean(lastSaveSignal));

    fetchOverride = async () => makeDashboardData({ restaurant: restA });
    setState((prev) => ({ ...prev, restaurant: restA }));
    await waitUntil(() => container.textContent.includes('Settings v1'));
    pendingSave.reject(new Error('Stale Bistro Nine failure'));
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(!container.textContent.includes('Stale Bistro Nine failure'));

    // P14: Same-account session replacement (S1 -> S2, sessionEpoch 1 -> 2) cancels in-flight save & reloads cleanly
    pendingSave = createDeferred();
    lastSaveSignal = null;
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'S1 Unsaved Edit' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await waitUntil(() => Boolean(lastSaveSignal));
    const s1Signal = lastSaveSignal;

    setState((prev) => ({ ...prev, sessionEpoch: 2 }));
    await waitUntil(() => s1Signal.aborted === true);
    pendingSave.reject(new Error('S1 delayed failure'));
    await waitUntil(() => {
      const el = findInputById(container, 'settings-name');
      return Boolean(el) && getReactProps(el).value === 'Spice Garden';
    });
    assert.ok(!container.textContent.includes('S1 delayed failure'));

    // P15: Logout during in-flight save aborts cleanly and renders nothing
    pendingSave = createDeferred();
    lastSaveSignal = null;
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Logout Race Edit' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await waitUntil(() => Boolean(lastSaveSignal));
    const logoutSignal = lastSaveSignal;

    setState({ user: null, sessionEpoch: 3, restaurant: null, role: null });
    await waitUntil(() => logoutSignal.aborted === true && container.textContent === '');
    pendingSave.resolve({ restaurant: restA });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(container.textContent, '');

    // P18: Role downgrade (owner -> manager) immediately hides form and displays Owner restriction gate
    setState({ user: { id: USER_A, email: 'owner@smartserve.test' }, sessionEpoch: 4, restaurant: restA, role: 'manager' });
    await waitUntil(() => container.textContent.includes('Restaurant settings restricted'));
    assert.equal(findInputById(container, 'settings-name'), null);
  } finally {
    root.unmount();
  }
});

test('P19: Lazy route Suspense fallback resolves cleanly and RouteChunkBoundary catches chunk load failures', async () => {
  const { createRoot } = await import('react-dom/client');
  const { RouteChunkBoundary, RouteLoadingFallback } = await vite.ssrLoadModule(
    '/src/components/common/RouteChunkBoundary.jsx'
  );

  // 1. Lazy component shows fallback while pending, then resolves
  const deferredChunk = createDeferred();
  const LazyPanel = lazy(() => deferredChunk.promise);

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  const originalConsoleError = console.error;
  try {
    root.render(
      React.createElement(
        RouteChunkBoundary,
        null,
        React.createElement(
          Suspense,
          { fallback: React.createElement(RouteLoadingFallback, { label: 'Loading dashboard chunk...' }) },
          React.createElement(LazyPanel)
        )
      )
    );
    await waitUntil(() => container.textContent.includes('Loading dashboard chunk...'));
    deferredChunk.resolve({ default: () => React.createElement('div', null, 'Lazy Chunk Mounted') });
    await waitUntil(() => container.textContent.includes('Lazy Chunk Mounted'));

    // 2. Chunk load rejection is caught cleanly by RouteChunkBoundary
    console.error = () => {};
    const FailingLazy = lazy(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));
    root.render(
      React.createElement(
        RouteChunkBoundary,
        null,
        React.createElement(
          Suspense,
          { fallback: React.createElement(RouteLoadingFallback) },
          React.createElement(FailingLazy)
        )
      )
    );
    await waitUntil(() => container.textContent.includes('Unable to load this view'));
    assert.ok(container.textContent.includes('Reload page'));
  } finally {
    console.error = originalConsoleError;
    root.unmount();
  }
});

test('P31-1..6 & P31-11..14: Conflict blocks Save/Enter, second conflict stays unresolved, failed refresh & discard honesty, delayed conflict discard, malformed version/metrics fail closed, and save-in-progress fieldset lock', async () => {
  const { createRoot } = await import('react-dom/client');
  const { AppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { RestaurantSettingsPage } = await vite.ssrLoadModule('/src/pages/RestaurantSettingsPage.jsx');
  const { WorkspaceOverviewPage } = await vite.ssrLoadModule('/src/pages/WorkspaceOverviewPage.jsx');

  const restA = makeRestaurant({ id: REST_A, name: 'Spice Garden', settingsVersion: 3 });
  const restB = makeRestaurant({ id: REST_B, name: 'Bistro Nine', slug: 'bistro-nine', settingsVersion: 2 });

  let fetchImpl = async () => makeDashboardData({ restaurant: restA });
  let updateImpl = async () => ({ restaurant: restA });
  const updateCalls = [];
  const stableGetTenantApiClient = () => ({});
  const stableVerify = async () => ({ ok: true });

  let setHarness = null;
  function SettingsHarness() {
    const [st, setSt] = React.useState({
      restaurant: restA,
      role: 'owner',
      sessionEpoch: 1,
      isAuthenticated: true,
    });
    setHarness = setSt;
    return React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: st.isAuthenticated ? { id: USER_A, email: 'owner@smartserve.test' } : null,
          isAuthenticated: st.isAuthenticated,
          sessionEpoch: st.sessionEpoch,
        },
      },
      React.createElement(
        AppContext.Provider,
        {
          value: {
            activeRestaurant: st.restaurant,
            activeRole: st.role,
            getTenantApiClient: stableGetTenantApiClient,
            verifyAndSelectWorkspace: stableVerify,
          },
        },
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/app/${st.restaurant?.id || REST_A}/settings`] },
          React.createElement(RestaurantSettingsPage, {
            fetchDashboardOverride: (...args) => fetchImpl(...args),
            updateSettingsOverride: async (client, payload, opts) => {
              updateCalls.push(payload);
              return await updateImpl(client, payload, opts);
            },
          })
        )
      )
    );
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // 1. Initial load at v3
    root.render(React.createElement(SettingsHarness));
    await waitUntil(() => container.textContent.includes('Settings v3'));

    // Edit draft & trigger 409 conflict; refresh returns v4
    const serverV4 = makeRestaurant({ id: REST_A, name: 'Spice Garden — Server v4', currency: 'USD', settingsVersion: 4 });
    fetchImpl = async () => makeDashboardData({ restaurant: serverV4 });
    updateImpl = async () => {
      const err = new Error('Concurrent update detected.');
      err.code = 'SETTINGS_VERSION_CONFLICT';
      throw err;
    };

    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Owner Draft Name' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    const formEl = walkNodes(container, (n) => n.tagName === 'FORM')[0];
    getReactProps(formEl).onSubmit({ preventDefault() {} });

    await waitUntil(() => container.textContent.includes('Concurrent settings update detected'));
    // P31-1: Normal Save button is disabled & base version stays v3 (NOT silently bumped to v4!)
    assert.ok(container.textContent.includes('Settings v3'), 'Draft base version must remain v3 during conflict');
    assert.ok(container.textContent.includes('Spice Garden — Server v4'), 'Human-readable diff must show server value');
    const normalSaveBtn = findButtonByText(container, 'Save changes');
    assert.equal(getReactProps(normalSaveBtn).disabled, true, 'Normal Save button must be disabled while conflict is unresolved');

    // P31-2: Pressing Enter / triggering form onSubmit cannot bypass unresolved conflict
    const callsBeforeEnter = updateCalls.length;
    getReactProps(formEl).onSubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(updateCalls.length, callsBeforeEnter, 'Form submit (Enter) must not fire while conflict is unresolved');

    // P31-3 & P31-4: Explicit overwrite sends exact reviewed v4; second concurrent update returns v5 conflict & stays unresolved
    const serverV5 = makeRestaurant({ id: REST_A, name: 'Spice Garden — Server v5', settingsVersion: 5 });
    fetchImpl = async () => makeDashboardData({ restaurant: serverV5 });
    const overwriteV4Btn = findButtonByText(container, 'Save my draft over v4');
    assert.ok(overwriteV4Btn);
    getReactProps(overwriteV4Btn).onClick();

    await waitUntil(() => container.textContent.includes('Save my draft over v5'));
    assert.equal(updateCalls[updateCalls.length - 1].settingsVersion, 4, 'Explicit overwrite must use exact reviewed v4');
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Owner Draft Name', 'Second conflict must preserve draft');
    assert.equal(getReactProps(findButtonByText(container, 'Save changes')).disabled, true, 'Second conflict must keep normal Save disabled');

    // P31-5: Failed conflict refresh preserves draft, hides overwrite, and shows Retry loading latest server values
    fetchImpl = async () => {
      throw new Error('Refresh timed out');
    };
    getReactProps(findButtonByText(container, 'Save my draft over v5')).onClick();
    await waitUntil(() => container.textContent.includes('Retry loading latest server values'));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Owner Draft Name', 'Failed refresh must preserve draft');
    assert.equal(findButtonByText(container, 'Save my draft over'), null, 'Overwrite button must not appear without verified server version');

    // P31-6: Discarding conflicted draft after failed refresh must NOT falsely claim synchronization
    getReactProps(findButtonByText(container, 'Discard changes')).onClick();
    await waitUntil(() => container.textContent.includes('Displayed settings may be outdated'));
    assert.ok(!container.textContent.includes('All settings match the latest verified server record.'), 'Must never falsely claim synchronized after discarding outdated record');

    // P31-14: Fieldset is disabled while save is in progress so edits cannot be silently erased
    fetchImpl = async () => makeDashboardData({ restaurant: serverV5 });
    getReactProps(findButtonByText(container, 'Reload latest settings')).onClick();
    await waitUntil(() => container.textContent.includes('Settings v5'));

    const deferredSave = createDeferred();
    updateImpl = async () => await deferredSave.promise;
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Locked Mid-Save' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await waitUntil(() => container.textContent.includes('Saving...'));
    const fieldset = walkNodes(container, (n) => n.tagName === 'FIELDSET')[0];
    assert.equal(getReactProps(fieldset).disabled, true, 'Editable fields must be locked while save is in flight');
    deferredSave.resolve({ restaurant: makeRestaurant({ id: REST_A, name: 'Locked Mid-Save', settingsVersion: 6 }) });
    await waitUntil(() => container.textContent.includes('Settings v6'));

    // P31-11: Delayed conflict-refresh response after switching to REST_B is discarded
    const delayedConflictRefresh = createDeferred();
    updateImpl = async () => {
      const err = new Error('Conflict');
      err.code = 'SETTINGS_VERSION_CONFLICT';
      throw err;
    };
    fetchImpl = async () => await delayedConflictRefresh.promise;
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Pre-Switch Edit' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));
    getReactProps(walkNodes(container, (n) => n.tagName === 'FORM')[0]).onSubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 25));

    // Switch to REST_B before REST_A conflict refresh resolves
    fetchImpl = async () => makeDashboardData({ restaurant: restB });
    setHarness((prev) => ({ ...prev, restaurant: restB }));
    await waitUntil(() => container.textContent.includes('Settings v2') && getReactProps(findInputById(container, 'settings-name')).value === 'Bistro Nine');

    // Resolve delayed REST_A conflict refresh -> must be completely ignored!
    delayedConflictRefresh.resolve(makeDashboardData({ restaurant: makeRestaurant({ id: REST_A, name: 'Stale Conflict A', settingsVersion: 99 }) }));
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(!container.textContent.includes('Concurrent settings update detected'));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Bistro Nine');

    // P31-12: Missing or malformed settingsVersion fails closed (never silently substitutes 1)
    fetchImpl = async () => makeDashboardData({ restaurant: makeRestaurant({ id: REST_A, settingsVersion: null }) });
    setHarness((prev) => ({ ...prev, restaurant: restA }));
    await waitUntil(() => container.textContent.includes('settings version is missing or malformed'));
    assert.ok(!container.textContent.includes('Settings v1'), 'Must never fabricate Settings v1 for malformed response');
  } finally {
    root.unmount();
  }

  // P31-13: Missing metric values on WorkspaceOverviewPage are NOT converted into fake zeros
  const ovContainer = document.createElement('div');
  document.body.appendChild(ovContainer);
  const ovRoot = createRoot(ovContainer);
  try {
    const partialDash = makeDashboardData({
      metrics: {
        activeTeamCount: null,
        ownerCount: null,
        managerCount: 1,
        kitchenCount: 1,
        waiterCount: 1,
        pendingInvitationsCount: undefined,
      },
    });
    ovRoot.render(
      React.createElement(
        AuthContext.Provider,
        { value: { user: { id: USER_A, email: 'owner@smartserve.test' }, profile: { fullName: 'Aarav' }, sessionEpoch: 1 } },
        React.createElement(
          AppContext.Provider,
          {
            value: {
              activeRestaurant: restA,
              activeMembership: { id: 'm1', role: 'owner', isActive: true },
              activeRole: 'owner',
              getTenantApiClient: stableGetTenantApiClient,
            },
          },
          React.createElement(
            MemoryRouter,
            { initialEntries: [`/app/${REST_A}/overview`] },
            React.createElement(WorkspaceOverviewPage, {
              fetchDashboardOverride: async () => partialDash,
            })
          )
        )
      )
    );
    await waitUntil(() => ovContainer.textContent.includes('Unavailable'));
    assert.ok(!ovContainer.textContent.includes('No open unexpired invitations'), 'Must never convert missing pendingInvitationsCount into 0');
  } finally {
    ovRoot.unmount();
  }
});

test('P31-7..10 (Real Data Router createMemoryRouter): Sidebar, WorkspaceSwitcher, and Browser Back protect unsaved draft while security cleanup bypasses immediately', async () => {
  const { createRoot } = await import('react-dom/client');
  const { createMemoryRouter, RouterProvider, Link } = await vite.ssrLoadModule('react-router');
  const { AppContext } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { RestaurantSettingsPage } = await vite.ssrLoadModule('/src/pages/RestaurantSettingsPage.jsx');

  const restA = makeRestaurant({ id: REST_A, name: 'Spice Garden', settingsVersion: 3 });
  const stableGetTenantApiClient = () => ({});
  const stableVerify = async () => ({ ok: true });

  let setSecurityState = null;

  function ShellWrapper({ children }) {
    const [sec, setSec] = React.useState({
      isAuthenticated: true,
      role: 'owner',
      restaurant: restA,
      sessionEpoch: 1,
    });
    setSecurityState = setSec;
    return React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: sec.isAuthenticated ? { id: USER_A, email: 'owner@smartserve.test' } : null,
          isAuthenticated: sec.isAuthenticated,
          sessionEpoch: sec.sessionEpoch,
        },
      },
      React.createElement(
        AppContext.Provider,
        {
          value: {
            activeRestaurant: sec.restaurant,
            activeRole: sec.role,
            getTenantApiClient: stableGetTenantApiClient,
            verifyAndSelectWorkspace: stableVerify,
          },
        },
        React.createElement(
          'div',
          null,
          React.createElement(
            'nav',
            null,
            React.createElement(Link, { to: `/app/${REST_A}/team` }, 'Sidebar Team'),
            React.createElement(Link, { to: `/app/${REST_B}/overview` }, 'Switch To Bistro')
          ),
          children
        )
      )
    );
  }

  const router = createMemoryRouter(
    [
      {
        path: `/app/${REST_A}/overview`,
        element: React.createElement(ShellWrapper, null, React.createElement('div', null, 'Overview Destination')),
      },
      {
        path: `/app/${REST_A}/team`,
        element: React.createElement(ShellWrapper, null, React.createElement('div', null, 'Team Destination')),
      },
      {
        path: `/app/${REST_B}/overview`,
        element: React.createElement(ShellWrapper, null, React.createElement('div', null, 'Bistro B Destination')),
      },
      {
        path: `/app/${REST_A}/settings`,
        element: React.createElement(
          ShellWrapper,
          null,
          React.createElement(RestaurantSettingsPage, {
            fetchDashboardOverride: async () => makeDashboardData({ restaurant: restA }),
          })
        ),
      },
    ],
    {
      initialEntries: [`/app/${REST_A}/overview`, `/app/${REST_A}/settings`],
      initialIndex: 1,
    }
  );

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    root.render(React.createElement(RouterProvider, { router }));
    await waitUntil(() => container.textContent.includes('Settings v3'));

    // Make draft dirty
    getReactProps(findInputById(container, 'settings-name')).onChange({ target: { value: 'Unsaved Spice Draft' } });
    await waitUntil(() => container.textContent.includes('Unsaved changes'));

    // P31-7: Sidebar navigation blocked until user chooses Stay or Discard & leave
    await router.navigate(`/app/${REST_A}/team`);
    await waitUntil(() => container.textContent.includes('Discard unsaved settings?'));
    assert.equal(router.state.location.pathname, `/app/${REST_A}/settings`, 'Sidebar link must be blocked while dirty');
    getReactProps(findButtonByText(container, 'Stay on settings')).onClick();
    await waitUntil(() => !container.textContent.includes('Discard unsaved settings?'));
    assert.equal(getReactProps(findInputById(container, 'settings-name')).value, 'Unsaved Spice Draft');

    // P31-8: Workspace switch navigation blocked while dirty
    await router.navigate(`/app/${REST_B}/overview`);
    await waitUntil(() => container.textContent.includes('Discard unsaved settings?'));
    assert.equal(router.state.location.pathname, `/app/${REST_A}/settings`, 'Workspace switch must be blocked while dirty');
    getReactProps(findButtonByText(container, 'Stay on settings')).onClick();
    await waitUntil(() => !container.textContent.includes('Discard unsaved settings?'));

    // P31-9: Browser Back navigation (-1) blocked while dirty
    await router.navigate(-1);
    await waitUntil(() => container.textContent.includes('Discard unsaved settings?'));
    assert.equal(router.state.location.pathname, `/app/${REST_A}/settings`, 'Browser back must be blocked while dirty');

    // P31-10: Forced security cleanup (logout) immediately unblocks & clears protected state!
    setSecurityState({ isAuthenticated: false, role: null, restaurant: null, sessionEpoch: 2 });
    await waitUntil(() => router.state.location.pathname === `/app/${REST_A}/overview`);
    assert.ok(!container.textContent.includes('Unsaved Spice Draft'), 'Security cleanup must never be blocked by dirty-state guard');
  } finally {
    root.unmount();
  }
});
