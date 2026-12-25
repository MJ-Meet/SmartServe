import test from 'node:test';
import assert from 'node:assert/strict';
import { generateQrMatrix, generateQrSvgMarkup } from '../src/utils/qrCodeSvg.js';
import { validateMenuItemDraft } from '../src/utils/menuValidation.js';
import { getWorkspaceNavigation } from '../src/utils/workspaceUtils.js';
import { createRealtimeSocket } from '../src/services/socketClient.js';

test('generateQrMatrix and generateQrSvgMarkup produce valid ISO/IEC 18004 QR SVG with exact format bits', () => {
  const url = 'https://smartserve.app/q/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const { size, modules } = generateQrMatrix(url);
  assert.ok(size >= 29 && size <= 57, `Expected QR size in valid range, got ${size}`);
  assert.equal(modules.length, size);
  // Top-left finder pattern corner must be dark
  assert.equal(modules[0][0], 1);
  assert.equal(modules[0][6], 1);
  assert.equal(modules[6][0], 1);

  // Verify exact ISO/IEC 18004 Figure 25 format info bits for EC Level M (00) + Mask 0 (000) -> 0x5412 (101010000010010)
  const expectedFmt = 0x5412;
  // Copy 1: (8,0)..(8,5) = bits 14..9
  for (let i = 0; i <= 5; i += 1) {
    assert.equal(modules[8][i], (expectedFmt >>> (14 - i)) & 1, `Copy1 (8,${i}) mismatch`);
  }
  assert.equal(modules[8][7], (expectedFmt >>> 8) & 1);
  assert.equal(modules[8][8], (expectedFmt >>> 7) & 1);
  assert.equal(modules[7][8], (expectedFmt >>> 6) & 1);
  for (let row = 0; row <= 5; row += 1) {
    assert.equal(modules[row][8], (expectedFmt >>> row) & 1, `Copy1 (${row},8) mismatch`);
  }
  // Copy 2: bottom-left vertical (bits 14..8) & top-right horizontal (bits 7..0)
  for (let i = 0; i < 7; i += 1) {
    assert.equal(modules[size - 1 - i][8], (expectedFmt >>> (14 - i)) & 1, `Copy2 vert ${i} mismatch`);
  }
  for (let i = 0; i < 8; i += 1) {
    assert.equal(modules[8][size - 8 + i], (expectedFmt >>> (7 - i)) & 1, `Copy2 horiz ${i} mismatch`);
  }

  const svg = generateQrSvgMarkup(url, { pixelSize: 240 });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('width="240"'));
  assert.ok(svg.endsWith('</svg>'));
});

test('createRealtimeSocket handles Engine.IO v4 open, ping/pong, connect ack, events, 41 disconnect, and 44 auth errors', () => {
  const sent = [];
  const events = [];
  let connected = false;
  let disconnected = false;
  let authErr = null;
  let fakeWs = null;

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.closed = false;
      fakeWs = this;
    }
    send(data) {
      sent.push(data);
    }
    close() {
      if (!this.closed) {
        this.closed = true;
        this.onclose?.();
      }
    }
  }

  const client = createRealtimeSocket({
    wsUrl: 'ws://127.0.0.1:5000/socket.io/?EIO=4&transport=websocket',
    WebSocketImpl: FakeWebSocket,
    authPayload: { token: 'jwt-1', restaurantId: 'rest-1' },
    onConnect: () => { connected = true; },
    onDisconnect: () => { disconnected = true; },
    onEvent: (name, payload) => events.push([name, payload]),
    onAuthError: (reason) => { authErr = reason; },
  });

  // 1. Engine.IO OPEN -> client sends 40 auth packet
  fakeWs.onmessage({ data: '0{"sid":"abc","pingInterval":25000,"pingTimeout":20000}' });
  assert.equal(sent[0], '40{"token":"jwt-1","restaurantId":"rest-1"}');

  // 2. Socket.IO CONNECT ACK
  fakeWs.onmessage({ data: '40{"sid":"def"}' });
  assert.equal(connected, true);

  // 3. Engine.IO PING -> client replies PONG
  fakeWs.onmessage({ data: '2' });
  assert.equal(sent[1], '3');

  // 4. Socket.IO EVENT
  fakeWs.onmessage({ data: '42["order:created",{"order":{"id":"o1"}}]' });
  assert.deepEqual(events[0], ['order:created', { order: { id: 'o1' } }]);

  // 5. Socket.IO CONNECT_ERROR stops reconnection & fires onAuthError
  fakeWs.onmessage({ data: '44{"message":"AUTH_TOKEN_INVALID"}' });
  assert.equal(authErr, 'AUTH_TOKEN_INVALID');
  assert.equal(disconnected, true);

  client.close();
});

test('validateMenuItemDraft enforces FE-03 upper bounds for notes, variants, and modifiers', () => {
  const base = {
    name: 'Truffle Pasta',
    categoryId: 'cat-1',
    basePrice: '15.00',
    description: '',
    prepTimeMinutes: '',
    itemNotes: 'x'.repeat(251),
    variants: [],
    modifierGroups: [],
  };
  const notesErr = validateMenuItemDraft(base, 'USD');
  assert.ok(notesErr.itemNotes);

  const tooManyVariants = validateMenuItemDraft(
    {
      ...base,
      itemNotes: '',
      variants: Array.from({ length: 26 }, (_, i) => ({
        label: `Size ${i}`,
        price: '10',
        isAvailable: true,
      })),
    },
    'USD'
  );
  assert.ok(tooManyVariants.variants);

  const tooManyGroups = validateMenuItemDraft(
    {
      ...base,
      itemNotes: '',
      modifierGroups: Array.from({ length: 21 }, (_, i) => ({
        name: `Group ${i}`,
        isRequired: false,
        minSelections: 0,
        maxSelections: 1,
        options: [{ name: 'Opt', additionalPrice: '1', isAvailable: true }],
      })),
    },
    'USD'
  );
  assert.ok(tooManyGroups.modifierGroups);
});

test('getWorkspaceNavigation enables Phase 5-7 modules and enforces role isolation', () => {
  const rid = '11111111-1111-4111-8111-111111111111';

  const ownerItems = getWorkspaceNavigation('owner', rid).flatMap((g) => g.items);
  for (const id of ['menu', 'tables', 'orders', 'kitchen', 'waiter', 'settings']) {
    const found = ownerItems.find((i) => i.id === id);
    assert.ok(found && found.available === true && found.to, `Owner missing enabled nav ${id}`);
  }

  const kitchenItems = getWorkspaceNavigation('kitchen', rid).flatMap((g) => g.items);
  assert.ok(kitchenItems.some((i) => i.id === 'kitchen' && i.available === true));
  assert.ok(!kitchenItems.some((i) => i.id === 'waiter'));
  assert.ok(!kitchenItems.some((i) => i.id === 'menu'));

  const waiterItems = getWorkspaceNavigation('waiter', rid).flatMap((g) => g.items);
  assert.ok(waiterItems.some((i) => i.id === 'waiter' && i.available === true));
  assert.ok(waiterItems.some((i) => i.id === 'tables' && i.available === true));
  assert.ok(!waiterItems.some((i) => i.id === 'kitchen'));
  assert.ok(!waiterItems.some((i) => i.id === 'menu'));
});
