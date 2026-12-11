process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-audit';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('./db');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const {
  estimateWaits,
  getNextTokenSequence,
  validateTokenInput,
  validateStatusInput,
  validateNotificationInput,
  serveStatic,
  verifyJwt,
  createJwt,
  pruneRateLimitStore,
  rateLimitStore,
  readStore,
  writeStore,
  broadcast,
  rowToLocation,
  clients,
  sendKeepAlive,
  SSE_PING_INTERVAL_MS,
  ssePingTimer,
  handleApi
} = require('./server');

test('token sequence uses the highest existing number', () => {
  const tokens = [
    { id: 'W-001' },
    { id: 'W-005' },
    { id: 'W-003' },
    { id: 'A-009' }
  ];

  assert.equal(getNextTokenSequence(tokens, 'W'), 6);
  assert.equal(getNextTokenSequence(tokens, 'A'), 10);
});

test('token sequence ignores malformed IDs', () => {
  assert.equal(
    getNextTokenSequence([{ id: 'W-test' }, { id: 'W-abc' }], 'W'),
    1
  );
});

test('token input validation rejects invalid requests', () => {
  assert.equal(validateTokenInput(null), 'request body must be a JSON object');
  assert.equal(validateTokenInput({ type: 'invalid', service: 'General' }), 'type must be walkin or online');
  assert.equal(validateTokenInput({ type: 'walkin', service: '' }), 'service is required');
  assert.equal(validateTokenInput({ type: 'walkin', service: 'General', channel: 'fax' }), 'channel must be browser, email, or sms');
  assert.equal(validateTokenInput({ type: 'walkin', service: ' General ', channel: 'browser' }), null);
});

test('status validation accepts supported statuses only', () => {
  assert.equal(validateStatusInput({ status: 'serving' }), null);
  assert.equal(validateStatusInput({ status: 'cancelled' }), null);
  assert.equal(validateStatusInput({ status: 'unsupported' }), 'invalid status');
  assert.equal(validateStatusInput({ status: 'waiting', channel: 'push' }), 'channel must be browser, email, or sms');
});

test('notification validation enforces message and channel rules', () => {
  assert.equal(validateNotificationInput({ message: 'Hello' }), null);
  assert.equal(validateNotificationInput({ message: '' }), 'message is required');
  assert.equal(validateNotificationInput({ message: 'Hello', channel: 'fax' }), 'channel must be browser, email, or sms');
  assert.equal(validateNotificationInput({ message: 'Hello', tokenId: 42 }), 'tokenId must be a string');
});

// --- Security Audit Tests ---

test('serveStatic allows approved public files and forbids sensitive, hidden, and unapproved files', async () => {
  const createMockRes = () => {
    let statusCode = 200;
    let headers = {};
    let body = '';
    return {
      writeHead(code, h) {
        statusCode = code;
        headers = h || {};
      },
      end(chunk) {
        if (chunk) body += chunk;
      },
      get statusCode() { return statusCode; },
      get headers() { return headers; },
      get body() { return body; }
    };
  };

  // Approved public files should be served (200)
  const resIndex = createMockRes();
  await serveStatic(resIndex, '/index.html');
  assert.equal(resIndex.statusCode, 200);

  const resRoot = createMockRes();
  await serveStatic(resRoot, '/');
  assert.equal(resRoot.statusCode, 200);

  const resCss = createMockRes();
  await serveStatic(resCss, '/assets/css/style.css');
  assert.equal(resCss.statusCode, 200);

  const resJs = createMockRes();
  await serveStatic(resJs, '/assets/js/main.js');
  assert.equal(resJs.statusCode, 200);

  const resImg = createMockRes();
  await serveStatic(resImg, '/assets/img/logo.png');
  assert.equal(resImg.statusCode, 200);

  // Forbidden files should return HTTP 403
  const forbiddenTargets = [
    '/server.js',
    '/package.json',
    '/package-lock.json',
    '/data/store.json',
    '/.env',
    '/.env.local',
    '/.git/config',
    '/.claude/settings.json',
    '/README.md',
    '/BACKEND.md',
    '/../server.js',
    '/assets/../server.js',
    '/%2e%2e/server.js'
  ];

  for (const forbiddenPath of forbiddenTargets) {
    const resForbidden = createMockRes();
    await serveStatic(resForbidden, forbiddenPath);
    assert.equal(resForbidden.statusCode, 403, `Expected 403 for ${forbiddenPath}, got ${resForbidden.statusCode}`);
  }

  // Non-existent approved file path should return HTTP 404
  const resMissingHtml = createMockRes();
  await serveStatic(resMissingHtml, '/missing-page.html');
  assert.equal(resMissingHtml.statusCode, 404);

  const resMissingJs = createMockRes();
  await serveStatic(resMissingJs, '/assets/js/nonexistent.js');
  assert.equal(resMissingJs.statusCode, 404);
});

test('verifyJwt timing safety, byte length mismatch check, and multibyte error protection', () => {
  const validToken = createJwt({ role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 });
  const payload = verifyJwt(validToken);
  assert.ok(payload);
  assert.equal(payload.role, 'admin');

  const [header, body, signature] = validToken.split('.');

  // Multibyte signature matching string length but differing in byteLength
  const multibyteSig = '€'.repeat(signature.length);
  const multibyteToken = `${header}.${body}.${multibyteSig}`;
  assert.doesNotThrow(() => {
    const result = verifyJwt(multibyteToken);
    assert.equal(result, null);
  });

  // Short or mismatched signature length
  const mismatchedToken = `${header}.${body}.tooshort`;
  assert.doesNotThrow(() => {
    const result = verifyJwt(mismatchedToken);
    assert.equal(result, null);
  });

  // Tampered signature with identical byte length
  const tamperedSig = signature.slice(0, -1) + (signature.slice(-1) === 'a' ? 'b' : 'a');
  const tamperedToken = `${header}.${body}.${tamperedSig}`;
  assert.equal(verifyJwt(tamperedToken), null);

  // Expired token
  const expiredToken = createJwt({ role: 'admin', exp: Math.floor(Date.now() / 1000) - 100 });
  assert.equal(verifyJwt(expiredToken), null);

  // Non-string or malformed token
  assert.equal(verifyJwt(null), null);
  assert.equal(verifyJwt(123), null);
  assert.equal(verifyJwt('invalid.token'), null);
});

test('pruneRateLimitStore cleans up expired IP entries to avoid memory leaks', () => {
  const now = Date.now();
  rateLimitStore.clear();

  // Expired entry (window is 60s, this started 120s ago)
  rateLimitStore.set('192.168.1.10', { startedAt: now - 120 * 1000, count: 5 });
  // Active entry (started 10s ago)
  rateLimitStore.set('192.168.1.20', { startedAt: now - 10 * 1000, count: 2 });

  pruneRateLimitStore(now);

  assert.equal(rateLimitStore.has('192.168.1.10'), false, 'Expired IP entry should be deleted');
  assert.equal(rateLimitStore.has('192.168.1.20'), true, 'Active IP entry should be retained');

  rateLimitStore.clear();
});

test('escapeHtml and tokenMarkup sanitize user inputs to prevent Stored XSS', async () => {
  const { escapeHtml, tokenMarkup } = await import('./assets/js/admin/queue.js');

  // Verify escapeHtml
  assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("Tom & Jerry's"), 'Tom &amp; Jerry&#39;s');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');

  // Verify tokenMarkup escaping
  const maliciousToken = {
    id: 'W-001" onclick="alert(\'id\')',
    service: '<img src=x onerror=alert("service")>',
    time: '<script>alert("time")</script>',
    type: 'walkin',
    status: 'waiting'
  };

  const markup = tokenMarkup(maliciousToken);

  assert.ok(!markup.includes('<script>'), 'Markup should not contain unescaped script tag');
  assert.ok(!markup.includes('<img src=x'), 'Markup should not contain unescaped img tag');
  assert.ok(!markup.includes('" onclick="'), 'Attribute should not allow quote breakout');
  assert.ok(markup.includes('W-001&quot; onclick=&quot;alert(&#39;id&#39;)'));
  assert.ok(markup.includes('&lt;img src=x onerror=alert(&quot;service&quot;)&gt;'));
  assert.ok(markup.includes('&lt;script&gt;alert(&quot;time&quot;)&lt;/script&gt;'));
});

// --- Concurrency, Atomic Persistence & SSE Stream Tests ---

test('rowToLocation maps snake_case rows to the camelCase API shape', () => {
  assert.equal(rowToLocation(null), null);
  assert.equal(rowToLocation(undefined), null);

  const row = {
    id: 'loc-1',
    token_id: 'W-001',
    address: '12 Jalan Bukit Bintang, KL',
    lat: 3.1579,
    lng: 101.7119,
    geocode_status: 'ok',
    location_token: 'abc123',
    live_lat: 3.1400,
    live_lng: 101.6900,
    live_reported_at: '2025-07-01T10:30:00.000Z',
    created_at: '2025-06-30T08:00:00.000Z'
  };
  const loc = rowToLocation(row);
  assert.deepEqual(loc, {
    id: 'loc-1',
    tokenId: 'W-001',
    address: '12 Jalan Bukit Bintang, KL',
    lat: 3.1579,
    lng: 101.7119,
    geocodeStatus: 'ok',
    locationToken: 'abc123',
    liveLat: 3.1400,
    liveLng: 101.6900,
    liveReportedAt: '2025-07-01T10:30:00.000Z',
    createdAt: '2025-06-30T08:00:00.000Z'
  });
});

test('rowToLocation defaults nullable fields to null when missing', () => {
  const loc = rowToLocation({
    id: 'loc-2',
    token_id: 'W-002',
    address: '',
    geocode_status: 'pending',
    created_at: '2025-06-30T08:00:00.000Z'
  });
  assert.deepEqual(loc, {
    id: 'loc-2',
    tokenId: 'W-002',
    address: '',
    lat: null,
    lng: null,
    geocodeStatus: 'pending',
    locationToken: null,
    liveLat: null,
    liveLng: null,
    liveReportedAt: null,
    createdAt: '2025-06-30T08:00:00.000Z'
  });
});

test('writeStore persists token metadata and queue state in PostgreSQL', async () => {
  const beforeStore = await readStore();
  const tokenId = `W-${Date.now()}`;
  const ownerKey = 'a'.repeat(32);
  const ownerHash = crypto.createHash('sha256').update(ownerKey).digest('hex');
  const token = {
    id: tokenId,
    type: 'walkin',
    service: 'Persistence Test',
    status: 'waiting',
    metadata: { appointmentAt: '2025-07-01T10:00:00.000Z' }
  };

  try {
    await writeStore({
      ...beforeStore,
      tokens: [...beforeStore.tokens, token],
      ownerHashes: { ...beforeStore.ownerHashes, [tokenId]: ownerHash }
    });

    const persistedStore = await readStore();
    assert.deepEqual(persistedStore.tokens.find(item => item.id === tokenId).metadata, token.metadata);
    assert.equal(persistedStore.ownerHashes[tokenId], ownerHash);
  } finally {
    await db.query('DELETE FROM notifications WHERE token_id = $1', [tokenId]);
    await db.query('DELETE FROM tokens WHERE id = $1', [tokenId]);
    await writeStore(beforeStore);
  }
});

test('single-transaction token creation updates store and notifications in a single write', async () => {
  // Read current store state
  const beforeStore = await readStore();
  const initialTokensCount = beforeStore.tokens.length;
  const initialNotifsCount = beforeStore.notifications.length;
  let createdTokenId;

  // Set up mock client to monitor SSE broadcasts
  const broadcastMessages = [];
  const mockClient = {
    destroyed: false,
    writableEnded: false,
    write(msg, cb) {
      broadcastMessages.push(msg);
      if (cb) cb();
      return true;
    }
  };
  clients.add(mockClient);

  // Mock request and response for POST /api/tokens
  const requestPayload = JSON.stringify({
    type: 'walkin',
    service: 'Unit Test Service',
    channel: 'browser'
  });

  const req = Readable.from(Buffer.from(requestPayload));
  req.method = 'POST';
  req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = { host: 'localhost:3000' };

  let statusCode = 200;
  let responseData = '';
  const res = {
    writeHead(code) {
      statusCode = code;
    },
    setHeader() {},
    end(data) {
      if (data) responseData += data;
    }
  };

  try {
    await handleApi(req, res, '/api/tokens');

    assert.equal(statusCode, 201);
    const createdToken = JSON.parse(responseData);
    createdTokenId = createdToken.id;
    assert.ok(createdToken.id);
    assert.equal(createdToken.service, 'Unit Test Service');

    // Read the database-backed store to confirm both token and notification are persisted
    const afterStore = await readStore();
    assert.equal(afterStore.tokens.length, initialTokensCount + 1);
    assert.equal(afterStore.notifications.length, Math.min(100, initialNotifsCount + 1));

    const foundToken = afterStore.tokens.find(t => t.id === createdToken.id);
    assert.ok(foundToken, 'Created token must be persisted in store');

    const foundNotification = afterStore.notifications.find(n => n.tokenId === createdToken.id);
    assert.ok(foundNotification, 'Initial notification must be persisted together in store');

    // Verify SSE broadcasts
    const queueUpdatedEvent = broadcastMessages.find(m => m.includes('event: queue-updated'));
    const notificationEvent = broadcastMessages.find(m => m.includes('event: notification'));
    assert.ok(queueUpdatedEvent, 'SSE should broadcast queue-updated');
    assert.ok(notificationEvent, 'SSE should broadcast notification');
  } finally {
    clients.delete(mockClient);
    if (createdTokenId) {
      await db.query('DELETE FROM notifications WHERE token_id = $1', [createdTokenId]);
      await db.query('DELETE FROM tokens WHERE id = $1', [createdTokenId]);
    }
    await writeStore(beforeStore);
  }
});

test('broadcast handles errors and removes dead, destroyed, or failing clients immediately', () => {
  clients.clear();

  const normalMessages = [];
  const normalClient = {
    destroyed: false,
    writableEnded: false,
    write(msg, cb) {
      normalMessages.push(msg);
      if (cb) cb();
      return true;
    }
  };

  const throwingClient = {
    destroyed: false,
    writableEnded: false,
    write() {
      throw new Error('EPIPE: Broken pipe');
    }
  };

  const destroyedClient = {
    destroyed: true,
    writableEnded: false,
    write() {
      assert.fail('Should not attempt to write to destroyed client');
    }
  };

  const callbackErrorClient = {
    destroyed: false,
    writableEnded: false,
    write(msg, cb) {
      if (cb) cb(new Error('Write failed'));
      return false;
    }
  };

  clients.add(normalClient);
  clients.add(throwingClient);
  clients.add(destroyedClient);
  clients.add(callbackErrorClient);

  assert.equal(clients.size, 4);

  // Broadcast should not throw and should prune the 3 broken clients
  assert.doesNotThrow(() => {
    broadcast('test-event', { message: 'hello' });
  });

  assert.equal(clients.size, 1);
  assert.ok(clients.has(normalClient));
  assert.ok(!clients.has(throwingClient));
  assert.ok(!clients.has(destroyedClient));
  assert.ok(!clients.has(callbackErrorClient));
  assert.equal(normalMessages.length, 1);
  assert.ok(normalMessages[0].includes('event: test-event'));

  clients.clear();
});

test('sendKeepAlive sends : ping comments and prunes disconnected clients', () => {
  clients.clear();

  const pingMessages = [];
  const healthyClient = {
    destroyed: false,
    writableEnded: false,
    write(msg, cb) {
      pingMessages.push(msg);
      if (cb) cb();
      return true;
    }
  };

  const deadClient = {
    destroyed: true,
    writableEnded: true,
    write() {
      assert.fail('Should not write to dead client');
    }
  };

  clients.add(healthyClient);
  clients.add(deadClient);

  assert.equal(clients.size, 2);

  sendKeepAlive();

  assert.equal(clients.size, 1);
  assert.ok(clients.has(healthyClient));
  assert.ok(!clients.has(deadClient));
  assert.equal(pingMessages.length, 1);
  assert.equal(pingMessages[0], ': ping\n\n');

  // Verify ping interval configuration
  assert.equal(SSE_PING_INTERVAL_MS, 15000);
  assert.ok(ssePingTimer);

  clients.clear();
});

test('token cancellation endpoint requires the private key and rejects non-waiting tokens', async () => {
  const beforeStore = await readStore();
  const testTokenId = `W-${Date.now()}`;
  const servingTokenId = `W-${Date.now() + 1}`;
  const ownerKey = 'b'.repeat(32);
  const ownerHash = crypto.createHash('sha256').update(ownerKey).digest('hex');
  const testTokenIds = [testTokenId, servingTokenId];
  const testStore = {
    ...beforeStore,
    tokens: [
      ...beforeStore.tokens,
      { id: testTokenId, type: 'walkin', service: 'Cancellation Test', status: 'waiting', time: '10:00' },
      { id: servingTokenId, type: 'walkin', service: 'Already Serving', status: 'serving', time: '09:50' }
    ],
    ownerHashes: { ...beforeStore.ownerHashes, [testTokenId]: ownerHash, [servingTokenId]: ownerHash }
  };
  await writeStore(testStore);

  const createReq = (method, url, body) => {
    const req = Readable.from(Buffer.from(JSON.stringify(body || {})));
    req.method = method;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: 'localhost:3000' };
    return req;
  };

  const createRes = () => {
    let statusCode = 200;
    let data = '';
    return {
      writeHead(code) { statusCode = code; },
      setHeader() {},
      end(chunk) { if (chunk) data += chunk; },
      get statusCode() { return statusCode; },
      get body() { return data ? JSON.parse(data) : {}; }
    };
  };

  try {
    const unauthorizedRes = createRes();
    await handleApi(createReq('POST', `/api/tokens/${testTokenId}/cancel`), unauthorizedRes, `/api/tokens/${testTokenId}/cancel`);
    assert.equal(unauthorizedRes.statusCode, 403);

    // 1. Cancel waiting token
    const res1 = createRes();
    await handleApi(createReq('POST', `/api/tokens/${testTokenId}/cancel`, { ownerKey }), res1, `/api/tokens/${testTokenId}/cancel`);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.ok, true);
    assert.equal(res1.body.token.status, 'cancelled');

    const updatedStore = await readStore();
    const cancelledToken = updatedStore.tokens.find(t => t.id === testTokenId);
    assert.equal(cancelledToken.status, 'cancelled');

    // 2. Attempt to cancel a token that is not waiting (serving)
    const res2 = createRes();
    await handleApi(createReq('POST', `/api/tokens/${servingTokenId}/cancel`, { ownerKey }), res2, `/api/tokens/${servingTokenId}/cancel`);
    assert.equal(res2.statusCode, 400);
    assert.equal(res2.body.error, 'only waiting tokens can be cancelled');

    // 3. Attempt to cancel a non-existent token
    const res3 = createRes();
    await handleApi(createReq('POST', '/api/tokens/NONEXISTENT/cancel'), res3, '/api/tokens/NONEXISTENT/cancel');
    assert.equal(res3.statusCode, 404);
    assert.equal(res3.body.error, 'Ticket not found');
  } finally {
    await db.query('DELETE FROM notifications WHERE token_id = ANY($1::text[])', [testTokenIds]);
    await db.query('DELETE FROM tokens WHERE id = ANY($1::text[])', [testTokenIds]);
    await writeStore(beforeStore);
  }
});


// --- JSON fallback location store tests (Requirement 6.2) ---

const { readLocationStore, writeLocationStore } = require('./server');

const STORE_PATH = path.join(__dirname, 'data', 'store.json');

test('readLocationStore returns empty array when customer_locations key is absent', async () => {
  const original = await fs.readFile(STORE_PATH, 'utf8').catch(() => null);
  const store = original ? JSON.parse(original) : {};
  delete store.customer_locations;
  await fs.mkdir(path.join(__dirname, 'data'), { recursive: true });
  await fs.writeFile(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
  try {
    const locations = await readLocationStore();
    assert.deepEqual(locations, []);
  } finally {
    if (original !== null) await fs.writeFile(STORE_PATH, original, 'utf8');
  }
});

test('readLocationStore returns empty array when store file is missing', async () => {
  const original = await fs.readFile(STORE_PATH, 'utf8').catch(() => null);
  if (original !== null) await fs.unlink(STORE_PATH);
  try {
    const locations = await readLocationStore();
    assert.deepEqual(locations, []);
  } finally {
    if (original !== null) await fs.writeFile(STORE_PATH, original, 'utf8');
  }
});

test('writeLocationStore round-trips records and preserves other keys', async () => {
  const original = await fs.readFile(STORE_PATH, 'utf8');
  const originalParsed = JSON.parse(original);
  const sampleLocations = [
    {
      id: 'loc-1',
      token_id: 'W-001',
      address: 'Jalan Example 1, Kuala Lumpur',
      lat: 3.139,
      lng: 101.6869,
      geocode_status: 'ok',
      location_token: 'a'.repeat(64),
      live_lat: 3.14,
      live_lng: 101.69,
      live_reported_at: '2025-07-01T10:30:00.000Z',
      created_at: '2025-07-01T10:00:00.000Z'
    },
    {
      id: 'loc-2',
      token_id: 'A-001',
      address: 'No address yet',
      lat: null,
      lng: null,
      geocode_status: 'pending',
      location_token: null,
      live_lat: null,
      live_lng: null,
      live_reported_at: null,
      created_at: '2025-07-01T11:00:00.000Z'
    }
  ];
  try {
    await writeLocationStore(sampleLocations);
    const readBack = await readLocationStore();
    assert.deepEqual(readBack, sampleLocations);

    const after = JSON.parse(await fs.readFile(STORE_PATH, 'utf8'));
    // Other keys are preserved, not clobbered
    assert.deepEqual(after.tokens, originalParsed.tokens);
    assert.ok(Array.isArray(after.tokens));
    assert.equal(after.customer_locations.length, 2);
  } finally {
    await fs.writeFile(STORE_PATH, original, 'utf8');
  }
});

// --- initDb tests (Requirement 6.4: schema setup errors must not stop startup) ---

const { initDb } = require('./server');

test('initDb completes schema setup without blocking startup', async () => {
  // Schema setup must not prevent the server from starting when the database is unreachable.
  const result = await initDb();
  assert.equal(result, undefined);
});

test('estimates require history and account for parallel eligible counters', () => {
  const counters = [{ id: 1, services: ['Medical'] }, { id: 2, services: ['Medical'] }];
  const waiting = ['A', 'B', 'C'].map(id => ({ id, service: 'Medical', status: 'waiting' }));
  const history = [4, 5, 6].map(minutes => ({
    service: 'Medical', status: 'completed', startedAt: new Date(0), completedAt: new Date(minutes * 60000)
  }));
  assert.deepEqual(estimateWaits(waiting, counters), {});
  assert.deepEqual(estimateWaits([...history, ...waiting], counters), { A: [0, 0], B: [0, 0], C: [4, 6] });
});
