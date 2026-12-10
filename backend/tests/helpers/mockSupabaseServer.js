import http from 'node:http';

export const TEST_IDS = Object.freeze({
  USER_MANAGER: '11111111-1111-4111-8111-111111111111',
  USER_INACTIVE_PROFILE: '22222222-2222-4222-8222-222222222222',
  USER_NO_PROFILE: '33333333-3333-4333-8333-333333333333',
  USER_DB_ERR: '44444444-4444-4444-8444-444444444444',
  USER_WAITER: '55555555-5555-4555-8555-555555555555',
  USER_KITCHEN: '66666666-6666-4666-8666-666666666666',
  REST_A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  REST_B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  REST_INACTIVE_MEM: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  REST_DB_ERR: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  REST_INACTIVE_VENUE: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
});

const TOKENS = {
  'token-active-manager': { id: TEST_IDS.USER_MANAGER, email: 'manager@test.local' },
  'token-active-waiter': { id: TEST_IDS.USER_WAITER, email: 'waiter@test.local' },
  'token-active-kitchen': { id: TEST_IDS.USER_KITCHEN, email: 'kitchen@test.local' },
  'token-inactive-profile': { id: TEST_IDS.USER_INACTIVE_PROFILE, email: 'inactive@test.local' },
  'token-no-profile': { id: TEST_IDS.USER_NO_PROFILE, email: 'new@test.local' },
  'token-db-err': { id: TEST_IDS.USER_DB_ERR, email: 'dberr@test.local' },
};

const PROFILES = {
  [TEST_IDS.USER_MANAGER]: {
    id: TEST_IDS.USER_MANAGER,
    full_name: 'Maya Manager',
    phone: null,
    is_active: true,
    last_login_at: null,
  },
  [TEST_IDS.USER_WAITER]: {
    id: TEST_IDS.USER_WAITER,
    full_name: 'Will Waiter',
    phone: null,
    is_active: true,
    last_login_at: null,
  },
  [TEST_IDS.USER_KITCHEN]: {
    id: TEST_IDS.USER_KITCHEN,
    full_name: 'Ken Kitchen',
    phone: null,
    is_active: true,
    last_login_at: null,
  },
  [TEST_IDS.USER_INACTIVE_PROFILE]: {
    id: TEST_IDS.USER_INACTIVE_PROFILE,
    full_name: 'Inactive User',
    phone: null,
    is_active: false,
    last_login_at: null,
  },
};

const RESTAURANTS = {
  [TEST_IDS.REST_A]: { id: TEST_IDS.REST_A, is_active: true },
  [TEST_IDS.REST_B]: { id: TEST_IDS.REST_B, is_active: true },
  [TEST_IDS.REST_INACTIVE_MEM]: { id: TEST_IDS.REST_INACTIVE_MEM, is_active: true },
  [TEST_IDS.REST_INACTIVE_VENUE]: { id: TEST_IDS.REST_INACTIVE_VENUE, is_active: false },
};

const MEMBERSHIPS = [
  { id: 'm1', restaurant_id: TEST_IDS.REST_A, user_id: TEST_IDS.USER_MANAGER, role: 'manager', is_active: true },
  { id: 'm2', restaurant_id: TEST_IDS.REST_INACTIVE_MEM, user_id: TEST_IDS.USER_MANAGER, role: 'owner', is_active: false },
  { id: 'm3', restaurant_id: TEST_IDS.REST_A, user_id: TEST_IDS.USER_WAITER, role: 'waiter', is_active: true },
  { id: 'm4', restaurant_id: TEST_IDS.REST_A, user_id: TEST_IDS.USER_KITCHEN, role: 'kitchen', is_active: true },
  { id: 'm5', restaurant_id: TEST_IDS.REST_INACTIVE_VENUE, user_id: TEST_IDS.USER_MANAGER, role: 'owner', is_active: true },
];

/**
 * Starts an isolated local mock HTTP server implementing Supabase Auth & PostgREST
 * endpoints so regression tests never contact any hosted Supabase project.
 */
export const startMockSupabaseServer = async () => {
  let healthMode = 'reachable';

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();

    if (url.pathname === '/auth/v1/health') {
      if (healthMode === 'auth_rejected') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ message: 'Invalid API key' }));
      }
      if (healthMode === 'degraded') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ message: 'Service Unavailable' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ version: 'mock', name: 'GoTrue' }));
    }

    if (url.pathname === '/auth/v1/user') {
      if (bearerToken === 'token-upstream-503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ message: 'Upstream auth outage' }));
      }
      if (bearerToken === 'token-expired') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error_code: 'bad_jwt', msg: 'token is expired' }));
      }
      const user = TOKENS[bearerToken];
      if (!user) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error_code: 'bad_jwt', msg: 'invalid JWT' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(user));
    }

    if (url.pathname === '/rest/v1/profiles') {
      const idParam = (url.searchParams.get('id') || '').replace(/^eq\./, '');
      if (idParam === TEST_IDS.USER_DB_ERR) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: '57P03', message: 'database is starting up' }));
      }
      const profile = PROFILES[idParam] || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(profile ? [profile] : []));
    }

    if (url.pathname === '/rest/v1/restaurants') {
      const idParam = (url.searchParams.get('id') || '').replace(/^eq\./, '');
      const restaurant = RESTAURANTS[idParam] || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(restaurant ? [restaurant] : []));
    }

    if (url.pathname === '/rest/v1/restaurant_members') {
      const restId = (url.searchParams.get('restaurant_id') || '').replace(/^eq\./, '');
      const userId = (url.searchParams.get('user_id') || '').replace(/^eq\./, '');
      const isActiveParam = url.searchParams.get('is_active');
      if (restId === TEST_IDS.REST_DB_ERR) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: '57P03', message: 'database unavailable' }));
      }
      const matched = MEMBERSHIPS.filter(
        (m) =>
          (!restId || m.restaurant_id === restId) &&
          m.user_id === userId &&
          (isActiveParam !== 'eq.true' || m.is_active === true)
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(matched));
    }

    res.writeHead(404);
    return res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    publishableKey: 'sb_publishable_mock_test_only',
    setHealthMode: (mode) => {
      healthMode = mode;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

export const runMiddlewareChain = async (middlewares, errorHandler, headers = {}) => {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }

  const req = {
    method: 'GET',
    originalUrl: '/api/protected',
    get: (name) => normalized[name.toLowerCase()],
  };

  let response = null;
  const res = {
    status(code) {
      response = { statusCode: code, body: null };
      return this;
    },
    json(payload) {
      response.body = payload;
      return this;
    },
  };

  for (const mw of middlewares) {
    let nextErr;
    let called = false;
    await new Promise((resolve) => {
      mw(req, res, (err) => {
        called = true;
        nextErr = err;
        resolve();
      });
    });

    if (nextErr) {
      errorHandler(nextErr, req, res, () => {});
      return { req, response };
    }

    if (!called) {
      break;
    }
  }

  return { req, response: response || { statusCode: 200, body: { success: true } } };
};
