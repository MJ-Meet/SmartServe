import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { TEST_IDS, startMockSupabaseServer } from './helpers/mockSupabaseServer.js';

let mock;
let httpServer;
let io;
let sockPort;
let closeSocketServer;
let socketRooms;
let evictRestaurantMemberSockets;
let emitServiceRequestCreated;
let emitOrderCreated;

const connectSocketEIO = async (authPayload) => {
  const openRes = await fetch(`http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling`);
  const openText = await openRes.text();
  const { sid } = JSON.parse(openText.slice(1));

  await fetch(`http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
    method: 'POST',
    body: `40${JSON.stringify(authPayload)}`,
  });

  const pollRes = await fetch(
    `http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling&sid=${sid}`
  );
  const packet = await pollRes.text();
  return { sid, packet };
};

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  const socketModule = await import('../src/sockets/index.js');
  closeSocketServer = socketModule.closeSocketServer;
  socketRooms = socketModule.socketRooms;
  evictRestaurantMemberSockets = socketModule.evictRestaurantMemberSockets;
  emitServiceRequestCreated = socketModule.emitServiceRequestCreated;
  emitOrderCreated = socketModule.emitOrderCreated;

  httpServer = http.createServer();
  io = socketModule.initSocketServer(httpServer);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  sockPort = httpServer.address().port;
});

test.after(async () => {
  await closeSocketServer();
  await new Promise((resolve) => httpServer.close(resolve));
  await mock.close();
});

test('Socket.IO handshake rejects missing JWT, invalid JWT, inactive profile, and unauthorized restaurant', async () => {
  const noToken = await connectSocketEIO({ restaurantId: TEST_IDS.REST_A });
  assert.ok(noToken.packet.startsWith('44') && noToken.packet.includes('AUTH_TOKEN_MISSING'));

  const badToken = await connectSocketEIO({ token: 'bad-token', restaurantId: TEST_IDS.REST_A });
  assert.ok(badToken.packet.startsWith('44') && badToken.packet.includes('AUTH_TOKEN_INVALID'));

  const inactiveProfile = await connectSocketEIO({
    token: 'token-inactive-profile',
    restaurantId: TEST_IDS.REST_A,
  });
  assert.ok(
    inactiveProfile.packet.startsWith('44') &&
      inactiveProfile.packet.includes('ACTIVE_PROFILE_REQUIRED')
  );

  const wrongRestaurant = await connectSocketEIO({
    token: 'token-active-manager',
    restaurantId: TEST_IDS.REST_B,
  });
  assert.ok(
    wrongRestaurant.packet.startsWith('44') &&
      wrongRestaurant.packet.includes('RESTAURANT_ACCESS_DENIED')
  );
});

test('Socket.IO joins staff strictly to authorized role rooms and ignores arbitrary client room join attempts', async () => {
  const kitchenConn = await connectSocketEIO({
    token: 'token-active-kitchen',
    restaurantId: TEST_IDS.REST_A,
  });
  assert.ok(kitchenConn.packet.startsWith('40'));
  const kitchenSocketId = JSON.parse(kitchenConn.packet.slice(2)).sid;
  const kitchenSocket = io.sockets.sockets.get(kitchenSocketId);

  assert.ok(kitchenSocket.rooms.has(socketRooms.restaurant(TEST_IDS.REST_A)));
  assert.ok(kitchenSocket.rooms.has(socketRooms.kitchen(TEST_IDS.REST_A)));
  assert.equal(kitchenSocket.rooms.has(socketRooms.waiter(TEST_IDS.REST_A)), false);
  assert.equal(kitchenSocket.rooms.has(socketRooms.restaurant(TEST_IDS.REST_B)), false);

  // Client-emitted arbitrary room join must be ignored
  await fetch(
    `http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling&sid=${kitchenConn.sid}`,
    {
      method: 'POST',
      body: `42${JSON.stringify(['join', socketRooms.restaurant(TEST_IDS.REST_B)])}`,
    }
  );
  await delay(100);
  assert.equal(kitchenSocket.rooms.has(socketRooms.restaurant(TEST_IDS.REST_B)), false);

  const waiterConn = await connectSocketEIO({
    token: 'token-active-waiter',
    restaurantId: TEST_IDS.REST_A,
  });
  assert.ok(waiterConn.packet.startsWith('40'));
  const waiterSocketId = JSON.parse(waiterConn.packet.slice(2)).sid;
  const waiterSocket = io.sockets.sockets.get(waiterSocketId);

  assert.ok(waiterSocket.rooms.has(socketRooms.restaurant(TEST_IDS.REST_A)));
  assert.ok(waiterSocket.rooms.has(socketRooms.waiter(TEST_IDS.REST_A)));
  assert.equal(waiterSocket.rooms.has(socketRooms.kitchen(TEST_IDS.REST_A)), false);
});

test('Socket.IO rejects ambiguous credentials, isolates service_request events from kitchen, and evicts revoked staff immediately', async () => {
  const ambiguous = await connectSocketEIO({
    token: 'token-active-waiter',
    guestSessionToken: 'a'.repeat(64),
    restaurantId: TEST_IDS.REST_A,
  });
  assert.ok(
    ambiguous.packet.startsWith('44') && ambiguous.packet.includes('AMBIGUOUS_SOCKET_CREDENTIALS')
  );

  // Connect a kitchen socket and a waiter socket via real WebSocket (if available) or Engine.IO
  const kitchenConn = await connectSocketEIO({
    token: 'token-active-kitchen',
    restaurantId: TEST_IDS.REST_A,
  });
  const waiterConn = await connectSocketEIO({
    token: 'token-active-waiter',
    restaurantId: TEST_IDS.REST_A,
  });

  const kitchenSocket = io.sockets.sockets.get(JSON.parse(kitchenConn.packet.slice(2)).sid);
  const waiterSocket = io.sockets.sockets.get(JSON.parse(waiterConn.packet.slice(2)).sid);
  assert.ok(kitchenSocket && waiterSocket);

  // Emit service_request:created -> waiter receives it, kitchen does NOT
  emitServiceRequestCreated(TEST_IDS.REST_A, {
    id: 'sr-1',
    sessionId: null,
    requestType: 'water',
    status: 'pending',
  });
  // Emit order:created -> both kitchen and waiter receive it
  emitOrderCreated(TEST_IDS.REST_A, {
    id: 'ord-1',
    sessionId: null,
    orderNumber: 'ORD-TEST',
    status: 'placed',
  });

  const kitchenPoll = await (
    await fetch(`http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling&sid=${kitchenConn.sid}`)
  ).text();
  const waiterPoll = await (
    await fetch(`http://127.0.0.1:${sockPort}/socket.io/?EIO=4&transport=polling&sid=${waiterConn.sid}`)
  ).text();

  assert.equal(kitchenPoll.includes('service_request:created'), false, 'Kitchen must never receive service requests');
  assert.ok(kitchenPoll.includes('order:created'), 'Kitchen must receive order:created');
  assert.ok(waiterPoll.includes('service_request:created'), 'Waiter must receive service_request:created');
  assert.ok(waiterPoll.includes('order:created'), 'Waiter must receive order:created');

  // Evict kitchen user immediately without disconnecting waiter
  const evictedCount = evictRestaurantMemberSockets(TEST_IDS.REST_A, kitchenSocket.data.userId, 'MEMBERSHIP_REVOKED');
  assert.ok(evictedCount >= 1);
  assert.equal(kitchenSocket.connected, false);
  assert.equal(waiterSocket.connected, true);
});
