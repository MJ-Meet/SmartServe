import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REST_A = '11111111-1111-4111-8111-111111111111';
const REST_B = '22222222-2222-4222-8222-222222222222';
const CAT_1 = '33333333-3333-4333-8333-333333333333';
const ITEM_1 = '44444444-4444-4444-8444-444444444444';

const makeJwt = (sub, sessionId = 'sess-menu-1') => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, session_id: sessionId })).toString('base64url');
  return `${h}.${p}.sig`;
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
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      evt.currentTarget = this;
      for (const fn of [...(this._listeners.get(evt.type) || [])]) fn(evt);
    }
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
    dispatchEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
  };
  doc.defaultView = win;
  globalThis.window = win;
  globalThis.document = doc;
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  globalThis.localStorage = win.localStorage;
  globalThis.sessionStorage = win.sessionStorage;
  globalThis.HTMLElement = MiniNode;
  globalThis.Node = MiniNode;
  return { doc, win };
};

const findAll = (root, pred, acc = []) => {
  if (pred(root)) acc.push(root);
  for (const c of root.childNodes || []) findAll(c, pred, acc);
  return acc;
};

const clickEl = (el) => {
  let cur = el;
  while (cur) {
    for (const fn of [...(cur._listeners?.get('click') || [])]) {
      fn({ type: 'click', target: el, currentTarget: cur, preventDefault() {}, stopPropagation() {}, nativeEvent: {} });
    }
    cur = cur.parentNode;
  }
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

const flushTicks = async (n = 8) => {
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
};

const waitUntil = async (fn, timeoutMs = 2500) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await flushTicks(2);
  }
  throw new Error('Timed out waiting for menuLifecycle predicate');
};

test('M1: menuValidation enforces JPY decimal precision, impossible required modifiers, and file limits', async () => {
  const { validateMenuItemDraft, validateImageFileSelection, formatMenuMoney } = await import(
    '../src/utils/menuValidation.js'
  );

  const jpyErr = validateMenuItemDraft(
    { categoryId: CAT_1, name: 'Ramen', basePrice: '950.5', variants: [], modifierGroups: [] },
    'JPY'
  );
  assert.ok(jpyErr.basePrice);

  const modErr = validateMenuItemDraft(
    {
      categoryId: CAT_1,
      name: 'Pasta',
      basePrice: '400',
      variants: [],
      modifierGroups: [
        {
          name: 'Sauce',
          isRequired: true,
          minSelections: 2,
          maxSelections: 2,
          options: [{ name: 'Pesto', additionalPrice: '0', isAvailable: true }],
        },
      ],
    },
    'INR'
  );
  assert.ok(modErr.modifierGroups);

  assert.ok(validateImageFileSelection({ type: 'image/svg+xml', size: 100 }));
  assert.ok(validateImageFileSelection({ type: 'image/png', size: 6 * 1024 * 1024 }));
  assert.equal(validateImageFileSelection({ type: 'image/webp', size: 2048 }), null);
  assert.match(formatMenuMoney(450, 'INR'), /450/);
});

test('M2-M7: Mounted MenuManagementPage & MenuPreviewPage lifecycle (load, toggle, kitchen 403, workspace switch cancel, preview)', async () => {
  const { doc } = installMiniDom();
  const vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    cacheDir: path.join(os.tmpdir(), `ss-menu-vite-${Date.now()}`),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const [{ MemoryRouter, Route, Routes }, apiClientMod, { AuthContext }, { AppContext }, { MenuManagementPage }, { MenuPreviewPage }] =
      await Promise.all([
        vite.ssrLoadModule('react-router'),
        vite.ssrLoadModule('/src/services/apiClient.js'),
        vite.ssrLoadModule('/src/context/AuthContext.jsx'),
        vite.ssrLoadModule('/src/context/AppContext.jsx'),
        vite.ssrLoadModule('/src/pages/MenuManagementPage.jsx'),
        vite.ssrLoadModule('/src/pages/MenuPreviewPage.jsx'),
      ]);

    const { apiClient, registerRestaurantIdProvider, registerAuthIdentityProvider, setAccessTokenProviderForTests } = apiClientMod;
    let activeRestId = REST_A;
    setAccessTokenProviderForTests(async () => makeJwt(USER_A));
    registerAuthIdentityProvider(() => ({ userId: USER_A, sessionId: 'sess-menu-1' }));
    registerRestaurantIdProvider(() => activeRestId);

    let availStatus = 'available';
    let delayedRestA = null;
    const origAdapter = apiClient.defaults.adapter;

    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      const method = (config.method || 'get').toLowerCase();

      if (config.headers?.['X-Restaurant-Id'] === REST_B && url.includes('/restaurants/menu/summary')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            success: true,
            data: {
              restaurant: { id: REST_B, name: 'Venue B', currency: 'USD' },
              summary: { activeCategoriesCount: 0, activeItemsCount: 0, availableItemsCount: 0, unavailableItemsCount: 0, archivedItemsCount: 0 },
            },
          },
        };
      }

      if (url.includes('/restaurants/menu/summary')) {
        if (delayedRestA) await delayedRestA.promise;
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            success: true,
            data: {
              restaurant: { id: REST_A, name: 'Terracotta Hearth', currency: 'INR' },
              summary: {
                activeCategoriesCount: 1,
                activeItemsCount: 1,
                availableItemsCount: availStatus === 'available' ? 1 : 0,
                unavailableItemsCount: availStatus === 'available' ? 0 : 1,
                archivedItemsCount: 0,
              },
            },
          },
        };
      }

      if (url.includes('/restaurants/menu/categories')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            success: true,
            data: {
              categories:
                config.headers?.['X-Restaurant-Id'] === REST_B
                  ? []
                  : [
                      { id: CAT_1, restaurantId: REST_A, name: 'Starters', sortOrder: 0, isVisible: true, isArchived: false, version: 1, activeItemCount: 1 },
                    ],
            },
          },
        };
      }

      if (url.includes('/restaurants/menu/items/') && url.endsWith('/availability') && method === 'post') {
        availStatus = JSON.parse(config.data).availabilityStatus;
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { success: true, data: { item: { id: ITEM_1, availabilityStatus: availStatus, version: 2 } } },
        };
      }

      if (url.includes('/restaurants/menu/items')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            success: true,
            data: {
              restaurant: { id: REST_A, name: 'Terracotta Hearth', currency: 'INR' },
              items:
                config.headers?.['X-Restaurant-Id'] === REST_B
                  ? []
                  : [
                      {
                        id: ITEM_1,
                        restaurantId: REST_A,
                        categoryId: CAT_1,
                        name: 'Charred Burrata',
                        description: 'Heirloom tomatoes',
                        basePrice: 420,
                        dietaryType: 'veg',
                        allergens: ['dairy'],
                        availabilityStatus: availStatus,
                        isVisible: true,
                        isArchived: false,
                        version: 1,
                        variants: [],
                        modifierGroups: [],
                      },
                    ],
              pagination: { page: 1, pageSize: 12, totalCount: 1, totalPages: 1 },
            },
          },
        };
      }

      if (url.includes('/restaurants/menu/preview')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            success: true,
            data: {
              restaurant: { id: REST_A, name: 'Terracotta Hearth', currency: 'INR' },
              categories: [
                {
                  id: CAT_1,
                  name: 'Starters',
                  isVisible: true,
                  items: [
                    {
                      id: ITEM_1,
                      name: 'Charred Burrata',
                      basePrice: 420,
                      dietaryType: 'veg',
                      availabilityStatus: availStatus,
                      isVisible: true,
                      variants: [{ id: 'v1', label: 'Full', price: 420 }],
                      modifierGroups: [],
                    },
                  ],
                },
              ],
            },
          },
        };
      }

      return { status: 404, statusText: 'Not Found', headers: {}, config, data: {} };
    };

    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const root = createRoot(container);

    const renderWithRole = (role, routePath, restId = REST_A) => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: { user: { id: USER_A }, sessionEpoch: 1 } },
          React.createElement(
            AppContext.Provider,
            {
              value: {
                activeWorkspace: {
                  restaurant: { id: restId, name: restId === REST_A ? 'Terracotta Hearth' : 'Venue B', currency: 'INR' },
                  membership: { role },
                },
              },
            },
            React.createElement(
              MemoryRouter,
              { key: routePath, initialEntries: [routePath] },
              React.createElement(
                Routes,
                null,
                React.createElement(Route, { path: '/app/:restaurantId/menu', element: React.createElement(MenuManagementPage) }),
                React.createElement(Route, { path: '/app/:restaurantId/menu/preview', element: React.createElement(MenuPreviewPage) })
              )
            )
          )
        )
      );
    };

    // 1. Owner loads menu & toggles availability
    renderWithRole('owner', `/app/${REST_A}/menu`);
    await waitUntil(() => doc.body.textContent.includes('Charred Burrata'));

    const availBtn = findAll(container, (n) => n.tagName === 'BUTTON' && n.textContent === 'Available')[0];
    assert.ok(availBtn, 'Availability toggle button should render');
    clickEl(availBtn);
    await waitUntil(() => availStatus === 'unavailable');

    // 2. Kitchen role is denied cleanly
    renderWithRole('kitchen', `/app/${REST_A}/menu`);
    await waitUntil(() => doc.body.textContent.includes('Menu Management Restricted'));

    // 3. Delayed REST_A response discarded when switching to REST_B
    delayedRestA = createDeferred();
    renderWithRole('owner', `/app/${REST_A}/menu`, REST_A);
    await flushTicks(3);
    activeRestId = REST_B;
    renderWithRole('owner', `/app/${REST_B}/menu`, REST_B);
    await waitUntil(() => doc.body.textContent.includes('Start by organizing your menu categories'));
    delayedRestA.resolve();
    await flushTicks(4);
    assert.ok(doc.body.textContent.includes('Start by organizing your menu categories'));

    // 4. Authenticated Digital Menu Preview renders saved items & variants
    activeRestId = REST_A;
    renderWithRole('owner', `/app/${REST_A}/menu/preview`, REST_A);
    await waitUntil(() => doc.body.textContent.includes('Authenticated Preview') && doc.body.textContent.includes('Charred Burrata'));
    assert.ok(doc.body.textContent.includes('Charred Burrata'));
    assert.ok(doc.body.textContent.includes('Full'));

    React.act(() => root.unmount());
    apiClient.defaults.adapter = origAdapter;
  } finally {
    await vite.close();
  }
});

test('M8-M11: Partial-success item creation + image retry without duplicate, dirty editor dialog, and workspace-bound client', async () => {
  const { doc } = installMiniDom();
  const vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    cacheDir: path.join(os.tmpdir(), `ss-menu-vite-m8-${Date.now()}`),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const { MemoryRouter, Routes, Route } = await vite.ssrLoadModule('react-router');
    const { MenuItemEditorModal } = await vite.ssrLoadModule('/src/components/menu/MenuItemEditorModal.jsx');
    const { createMenuService } = await vite.ssrLoadModule('/src/services/menuService.js');

    // M8: createMenuService uses provided workspace-bound tenantClient
    const calledUrls = [];
    const customClient = {
      get: async (u) => {
        calledUrls.push(u);
        return { data: { data: {} } };
      },
    };
    const boundSvc = createMenuService(customClient);
    await boundSvc.getSummary();
    assert.deepEqual(calledUrls, ['/restaurants/menu/summary']);

    // M9-M10: Partial-success dish creation -> retry photo upload never calls onSaveItem a second time
    let saveCalls = 0;
    let uploadCalls = 0;
    let dirtyObserved = false;
    let closedPayload = null;
    const fakeFile = { name: 'dish.png', size: 1024, type: 'image/png' };
    globalThis.URL = { createObjectURL: () => 'blob:mock-preview', revokeObjectURL: () => {} };

    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const root = createRoot(container);

    React.act(() => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '*',
              element: React.createElement(MenuItemEditorModal, {
                isOpen: true,
                onClose: (res) => {
                  closedPayload = res || 'closed';
                },
                initialItem: null,
                categories: [{ id: CAT_1, name: 'Mains', isArchived: false }],
                currency: 'INR',
                onDirtyChange: (d) => {
                  dirtyObserved = d;
                },
                onSaveItem: async () => {
                  saveCalls += 1;
                  const err = new Error('Storage temporarily unavailable');
                  err.code = 'PARTIAL_IMAGE_UPLOAD_FAILED';
                  err.createdItem = {
                    id: ITEM_1,
                    categoryId: CAT_1,
                    name: 'Smoked Dal',
                    basePrice: 320,
                    dietaryType: 'veg',
                    allergens: [],
                    availabilityStatus: 'available',
                    isVisible: true,
                    version: 1,
                    variants: [],
                    modifierGroups: [],
                  };
                  throw err;
                },
                onUploadImage: async (id, _file, ver) => {
                  uploadCalls += 1;
                  assert.equal(id, ITEM_1);
                  assert.equal(ver, 1);
                  return { itemVersion: 2, media: { signedUrl: 'https://local.test/signed.webp' } };
                },
              }),
            })
          )
        )
      );
    });

    await flushTicks(4);

    const nameInput = findAll(doc.body, (n) => n.attributes?.get('id') === 'item-name')[0];
    const priceInput = findAll(doc.body, (n) => n.attributes?.get('id') === 'item-price')[0];
    const fileInput = findAll(doc.body, (n) => n.tagName === 'INPUT' && n.type === 'file')[0];
    assert.ok(nameInput && priceInput && fileInput);

    const getReactProps = (el) => {
      const key = Object.keys(el || {}).find((k) => k.startsWith('__reactProps$'));
      if (!key) throw new Error('React props not found on MiniNode');
      return el[key];
    };

    await React.act(async () => {
      getReactProps(nameInput).onChange({ target: { value: 'Smoked Dal' } });
    });
    await React.act(async () => {
      getReactProps(priceInput).onChange({ target: { value: '320' } });
    });
    await React.act(async () => {
      getReactProps(fileInput).onChange({ target: { files: [fakeFile], value: 'dish.png' } });
    });
    await flushTicks(2);
    assert.equal(dirtyObserved, true, 'Dirty state must be reported for unsaved dish draft');

    const form = findAll(doc.body, (n) => n.tagName === 'FORM')[0];
    await React.act(async () => {
      await getReactProps(form).onSubmit({ preventDefault() {} });
    });
    assert.equal(saveCalls, 1, `Expected saveCalls=1, got ${saveCalls}. Text: ${doc.body.textContent.slice(-300)}`);
    await waitUntil(() => doc.body.textContent.includes('Retry photo upload'));

    await React.act(async () => {
      await getReactProps(form).onSubmit({ preventDefault() {} });
    });
    await waitUntil(() => uploadCalls === 1 && closedPayload !== null);
    assert.equal(saveCalls, 1, 'Retry must never call createItem again');
    assert.equal(closedPayload.id, ITEM_1);

    React.act(() => root.unmount());
  } finally {
    await vite.close();
  }
});
