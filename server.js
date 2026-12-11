const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const JWT_SECRET = process.env.JWT_SECRET || '';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60;
const rateLimitStore = new Map();
const STORE_PATH = process.env.STORE_PATH || path.join(ROOT, 'data', 'store.json');
const clients = new Set();

const MIME_TYPES = {
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
};

/**
 * Reads and parses the JSON data store from disk.
 * @returns {Promise<Object>} The parsed store containing `tokens` and `notifications` arrays.
 * @throws {Error} If the file cannot be read/parsed or has an invalid structure.
 */
async function readStore() {
  const raw = await fs.readFile(STORE_PATH, 'utf8');
  const store = JSON.parse(raw);
  if (!store || !Array.isArray(store.tokens) || !Array.isArray(store.notifications)) {
    throw new Error('store has an invalid structure');
  }
  return store;
}

/**
 * Persists the store to disk atomically by writing to a temp file and renaming it over the store path.
 * @param {Object} store - The store object to serialize and save.
 * @returns {Promise<void>}
 */
async function writeStore(store) {
  const tempPath = `${STORE_PATH}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tempPath, STORE_PATH);
}

/**
 * Writes a JSON response with standard security headers.
 * @param {http.ServerResponse} response - The HTTP response to write to.
 * @param {number} status - The HTTP status code to send.
 * @param {*} payload - The value to serialize as JSON in the response body.
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });
  response.end(JSON.stringify(payload));
}

/**
 * Enforces a sliding-window rate limit per remote address, sending a 429 response when exceeded.
 * @param {http.IncomingMessage} request - The incoming HTTP request.
 * @param {http.ServerResponse} response - The HTTP response, used to send a 429 if the limit is exceeded.
 * @returns {boolean} True if the request is allowed to proceed, false if it was rejected.
 */
function rateLimit(request, response) {
  const now = Date.now();
  const key = request.socket.remoteAddress || 'unknown';
  const current = rateLimitStore.get(key);

  if (!current || now - current.startedAt >= RATE_LIMIT_WINDOW_MS) {
    rateLimitStore.set(key, { startedAt: now, count: 1 });
    return true;
  }

  current.count += 1;
  if (current.count > RATE_LIMIT_MAX) {
    response.setHeader('Retry-After', '60');
    sendJson(response, 429, { error: 'too many requests' });
    return false;
  }

  return true;
}

/**
 * Encodes a value as a base64url string.
 * @param {string|Buffer} value - The value to encode.
 * @returns {string} The base64url-encoded string.
 */
function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

/**
 * Creates a signed HS256 JWT for the given payload using JWT_SECRET.
 * @param {Object} payload - The claims to embed in the token.
 * @returns {string} The encoded `header.body.signature` JWT string.
 */
function createJwt(payload) {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64Url(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verifies a JWT's signature and expiration.
 * @param {string} token - The JWT string to verify.
 * @returns {Object|null} The decoded payload if the token is valid and unexpired, otherwise null.
 */
function verifyJwt(token) {
  if (!JWT_SECRET || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, body, signature] = parts;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Validates the request's bearer token and ensures it carries the required role, sending a 401 if not.
 * @param {http.IncomingMessage} request - The incoming HTTP request containing the Authorization header.
 * @param {http.ServerResponse} response - The HTTP response, used to send a 401 if authentication fails.
 * @param {string} role - The role required to access the resource.
 * @returns {Object|null} The decoded JWT payload if authorized, otherwise null.
 */
function requireRole(request, response, role) {
  const header = request.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = verifyJwt(token);
  if (!payload || payload.role !== role) {
    sendJson(response, 401, { error: 'authentication required' });
    return null;
  }
  return payload;
}

/**
 * Sends a server-sent event with the given name and JSON payload to all connected SSE clients.
 * @param {string} event - The SSE event name.
 * @param {*} payload - The value to serialize as JSON in the event data.
 */
function broadcast(event, payload) {
  const message = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  clients.forEach(client => client.write(message));
}

const MAX_BODY_SIZE = 64 * 1024;
const TOKEN_TYPES = new Set(['walkin', 'online']);
const NOTIFICATION_CHANNELS = new Set(['browser', 'email', 'sms']);
const TOKEN_STATUSES = new Set(['waiting', 'serving', 'completed', 'no-show']);

/**
 * Reads and parses a JSON request body, enforcing a maximum size.
 * @param {http.IncomingMessage} request - The incoming HTTP request to read the body from.
 * @returns {Promise<Object|null>} The parsed JSON object, an empty object if there was no body,
 *   or null if the body was too large, not valid JSON, or not a plain object.
 */
async function readBody(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_SIZE) return null;
  }
  if (!body) return {};
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Validates the request body for creating a new token.
 * @param {Object} body - The parsed request body.
 * @returns {string|null} An error message if validation fails, otherwise null.
 */
function validateTokenInput(body) {
  if (!body || typeof body !== 'object') return 'request body must be a JSON object';
  if (!TOKEN_TYPES.has(body.type)) return 'type must be walkin or online';
  if (typeof body.service !== 'string' || !body.service.trim()) return 'service is required';
  if (body.service.trim().length > 100) return 'service must be 100 characters or fewer';
  if (body.channel !== undefined && !NOTIFICATION_CHANNELS.has(body.channel)) {
    return 'channel must be browser, email, or sms';
  }
  return null;
}

/**
 * Validates the request body for updating a token's status.
 * @param {Object} body - The parsed request body.
 * @returns {string|null} An error message if validation fails, otherwise null.
 */
function validateStatusInput(body) {
  if (!body || typeof body !== 'object') return 'request body must be a JSON object';
  if (!TOKEN_STATUSES.has(body.status)) return 'invalid status';
  if (body.channel !== undefined && !NOTIFICATION_CHANNELS.has(body.channel)) {
    return 'channel must be browser, email, or sms';
  }
  return null;
}

/**
 * Validates the request body for creating a notification.
 * @param {Object} body - The parsed request body.
 * @returns {string|null} An error message if validation fails, otherwise null.
 */
function validateNotificationInput(body) {
  if (!body || typeof body !== 'object') return 'request body must be a JSON object';
  if (typeof body.message !== 'string' || !body.message.trim()) return 'message is required';
  if (body.message.trim().length > 500) return 'message must be 500 characters or fewer';
  if (body.tokenId !== undefined && body.tokenId !== null && typeof body.tokenId !== 'string') {
    return 'tokenId must be a string';
  }
  if (body.channel !== undefined && !NOTIFICATION_CHANNELS.has(body.channel)) {
    return 'channel must be browser, email, or sms';
  }
  return null;
}

/**
 * Builds a new notification object with a generated id, timestamp, and delivered status.
 * @param {string|null} tokenId - The id of the token the notification relates to, if any.
 * @param {string} message - The notification message text.
 * @param {string} [channel='browser'] - The delivery channel for the notification.
 * @returns {Object} The constructed notification object.
 */
function notificationFrom(tokenId, message, channel = 'browser') {
  return {
    id: crypto.randomUUID(),
    tokenId,
    channel,
    message,
    status: 'delivered',
    createdAt: new Date().toISOString()
  };
}

/**
 * Creates a notification, prepends it to the store (capped at 100 entries), persists the store,
 * and broadcasts the new notification to connected SSE clients.
 * @param {Object} store - The data store containing the notifications array.
 * @param {string|null} tokenId - The id of the token the notification relates to, if any.
 * @param {string} message - The notification message text.
 * @param {string} [channel] - The delivery channel for the notification.
 * @returns {Promise<Object>} The created notification.
 */
async function createNotification(store, tokenId, message, channel) {
  const notification = notificationFrom(tokenId, message, channel);
  store.notifications.unshift(notification);
  store.notifications = store.notifications.slice(0, 100);
  await writeStore(store);
  broadcast('notification', notification);
  return notification;
}

/**
 * Determines the next sequence number for a token prefix by scanning existing token ids.
 * @param {Array<Object>} tokens - The existing tokens to scan.
 * @param {string} prefix - The id prefix to match (e.g. 'W' or 'A').
 * @returns {number} The next available sequence number for the given prefix.
 */
function getNextTokenSequence(tokens, prefix) {
  return tokens.reduce((highest, token) => {
    if (typeof token.id !== 'string') return highest;

    const match = token.id.match(new RegExp(`^${prefix}-(\\d+)$`));

    if (!match) return highest;

    return Math.max(highest, Number(match[1]));
  }, 0) + 1;
}


/**
 * Routes and handles all `/api/*` requests, including auth, health checks, queue/notification
 * management, and server-sent events, applying rate limiting and role checks as needed.
 * @param {http.IncomingMessage} request - The incoming HTTP request.
 * @param {http.ServerResponse} response - The HTTP response to write to.
 * @param {string} pathname - The request's URL pathname.
 * @returns {Promise<void>}
 */
async function handleApi(request, response, pathname) {
  if (!rateLimit(request, response)) return;
  const mutating = request.method === 'POST' || request.method === 'PATCH';
  const body = mutating ? await readBody(request) : null;
  const route = () => routeApi(request, response, pathname, body);
  if (!mutating) return route();
  const result = pendingWrite.then(route);
  pendingWrite = result.catch(() => {});
  return result;
}

// Serialize store reads and writes for mutations in this single-process prototype.
let pendingWrite = Promise.resolve();
let appointmentTimer;

function scheduleAppointments(tokens) {
  clearTimeout(appointmentTimer);
  const times = tokens.filter(ticket => ticket.status === 'scheduled' && ticket.checkedInAt).map(ticket => Date.parse(ticket.appointment));
  if (!times.length) return;
  const delay = Math.min(...times) - Date.now();
  appointmentTimer = setTimeout(() => {
    pendingWrite = pendingWrite.then(activateAppointments).catch(error => {
      console.error(error);
      scheduleAppointments(tokens);
    });
  }, Math.max(1000, Math.min(delay, 2147483647)));
}

async function activateAppointments() {
  const store = await readStore();
  const due = store.tokens.filter(ticket => ticket.status === 'scheduled' && ticket.checkedInAt && Date.parse(ticket.appointment) <= Date.now());
  if (due.length) {
    for (const ticket of due) ticket.status = 'waiting';
    store.tokens = store.tokens.filter(ticket => !due.includes(ticket)).concat(due);
    await writeStore(store);
    broadcast('queue-updated', queueSnapshot(store));
  }
  scheduleAppointments(store.tokens);
}

function countersFor(store) {
  return store.counters || [{ id: 1, services: ['*'] }];
}

function queueSnapshot(store) {
  const counters = countersFor(store);
  return { tokens: store.tokens, counters, estimates: estimateWaits(store.tokens, counters) };
}

// Replay the waiting line against the counters that can handle each service.
function estimateWaits(tokens, counters, now = Date.now()) {
  const samples = new Map();
  const finished = tokens.filter(ticket => ticket.startedAt && ticket.completedAt && ticket.status === 'completed')
    .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
  for (const ticket of finished) {
    const minutes = (Date.parse(ticket.completedAt) - Date.parse(ticket.startedAt)) / 60000;
    if (!(minutes > 0)) continue;
    const values = samples.get(ticket.service) || [];
    if (values.length < 20) values.push(minutes);
    samples.set(ticket.service, values);
  }
  function duration(service) {
    const values = samples.get(service);
    if (!values || values.length < 3) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return [sorted[Math.floor((sorted.length - 1) * 0.25)], sorted[Math.ceil((sorted.length - 1) * 0.75)]];
  }
  const lanes = counters.filter(counter => counter.services.length).map(counter => {
    const active = tokens.find(ticket => ticket.status === 'serving' && (ticket.counter || 1) === counter.id);
    let free = [0, 0];
    if (active) {
      const elapsed = (now - Date.parse(active.startedAt)) / 60000;
      free = Number.isFinite(elapsed) ? duration(active.service)?.map(t => Math.max(0, t - elapsed)) : null;
    }
    return { counter, free };
  });
  const estimates = {};
  for (const ticket of tokens.filter(item => item.status === 'waiting')) {
    const eligible = lanes.filter(lane => accepts(lane.counter, ticket));
    if (!eligible.length) continue;
    const known = eligible.filter(lane => lane.free).sort((a, b) => a.free[1] - b.free[1]);
    if (!known.length) continue;
    const lane = known[0];
    const serviceTime = duration(ticket.service);
    if (serviceTime && known.length === eligible.length) {
      estimates[ticket.id] = [Math.floor(lane.free[0]), Math.ceil(lane.free[1])];
    }
    lane.free = serviceTime && lane.free.map((time, i) => time + serviceTime[i]);
  }
  return estimates;
}

function startService(store, ticket, counter) {
  const current = store.tokens.find(item => item.status === 'serving' && (item.counter || 1) === counter);
  if (current) {
    current.status = 'completed';
    current.completedAt = new Date().toISOString();
  }
  ticket.counter = counter;
  ticket.status = 'serving';
  ticket.startedAt = new Date().toISOString();
}

function accepts(counter, ticket) {
  return counter && (counter.services.includes('*') || counter.services.includes(ticket.service));
}

function appointmentProblem(store, value, service, excludeId) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(09|10|11):(00|15|30|45)$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || Date.parse(value) <= Date.now() ||
      new Date(value).getDate() !== Number(value.slice(8, 10))) {
    return { status: 400, message: 'Choose a future 15-minute slot from 09:00 to 11:45.' };
  }
  if (store.tokens.some(t => t.id !== excludeId && t.status !== 'cancelled' && t.service === service && t.appointment === value)) {
    return { status: 409, message: 'This appointment is already booked.' };
  }
}

function ownsTicket(store, id, key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key)) return false;
  return store.ownerHashes?.[id] === crypto.createHash('sha256').update(key).digest('hex');
}

async function routeApi(request, response, pathname, body) {
  const store = await readStore();

  if (request.method === 'POST' && pathname === '/api/auth/login') {
    if (!JWT_SECRET || !ADMIN_USERNAME || !ADMIN_PASSWORD) {
      return sendJson(response, 503, { error: 'authentication is not configured' });
    }
    if (!body || body.username !== ADMIN_USERNAME || body.password !== ADMIN_PASSWORD) {
      return sendJson(response, 401, { error: 'invalid credentials' });
    }
    const token = createJwt({
      sub: ADMIN_USERNAME,
      role: 'admin',
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 8
    });
    return sendJson(response, 200, { token, tokenType: 'Bearer', expiresIn: 28800 });
  }

  if (request.method === 'GET' && pathname === '/api/health') {
    return sendJson(response, 200, { ok: true, service: 'DigiToken API' });
  }

  if (request.method === 'GET' && pathname === '/api/ready') {
    try {
      await readStore();
      return sendJson(response, 200, { ready: true });
    } catch {
      return sendJson(response, 503, { ready: false });
    }
  }

  if (request.method === 'GET' && pathname === '/api/queue') {
    return sendJson(response, 200, queueSnapshot(store));
  }

  if (request.method === 'GET' && pathname === '/api/notifications') {
    return sendJson(response, 200, { notifications: store.notifications });
  }

  if (request.method === 'GET' && pathname === '/api/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    response.write('retry: 5000\n\n');
    clients.add(response);
    response.write(`event: queue-updated\ndata: ${JSON.stringify(queueSnapshot(store))}\n\n`);
    request.on('close', () => clients.delete(response));
    return;
  }

  if (request.method === 'POST' && pathname === '/api/tokens') {
    const validationError = validateTokenInput(body);
    if (validationError) return sendJson(response, 400, { error: validationError });

    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(body.requestId))) {
      return sendJson(response, 400, { error: 'Invalid ticket request ID' });
    }
    const previousId = store.ticketRequests?.[body.requestId];
    if (previousId) return sendJson(response, 200, store.tokens.find(ticket => ticket.id === previousId));
    if (body.appointment !== undefined) {
      const problem = appointmentProblem(store, body.appointment, body.service.trim());
      if (body.type !== 'online') return sendJson(response, 400, { error: 'Appointments are for online bookings' });
      if (problem) return sendJson(response, problem.status, { error: problem.message });
    }
    const prefix = body.type === 'walkin' ? 'W' : 'A';
    const sequence = getNextTokenSequence(store.tokens, prefix);
    const token = {
      id: `${prefix}-${String(sequence).padStart(3, '0')}`,
      type: body.type === 'walkin' ? 'walkin' : 'online',
      service: body.service.trim(),
      status: 'waiting',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    if (body.appointment) {
      token.appointment = body.appointment;
      token.status = 'scheduled';
    }
    if (body.requestId) {
      store.ticketRequests ||= {};
      store.ticketRequests[body.requestId] = token.id;
    }
    if (typeof body.ownerKey === 'string' && /^[a-f0-9]{32}$/.test(body.ownerKey)) {
      store.ownerHashes ||= {};
      store.ownerHashes[token.id] = crypto.createHash('sha256').update(body.ownerKey).digest('hex');
    }
    store.tokens.push(token);
    await createNotification(store, token.id, `Token ${token.id} was created (${token.status}).`, body.channel);
    scheduleAppointments(store.tokens);
    broadcast('queue-updated', queueSnapshot(store));
    return sendJson(response, 201, token);
  }

  if (pathname === '/api/tickets/recover' && request.method === 'POST') {
    if (!ownsTicket(store, body?.id, body?.ownerKey)) return sendJson(response, 403, { error: 'Invalid recovery link' });
    return sendJson(response, 200, { id: body.id });
  }

  const counterPath = pathname.match(/^\/api\/counters\/([1-9]\d?)\/(services|next)$/);
  if (counterPath && request.method === 'POST') {
    if (!requireRole(request, response, 'admin')) return;
    const id = Number(counterPath[1]);
    const counters = countersFor(store);
    const counter = counters.find(item => item.id === id);
    if (counterPath[2] === 'services') {
      if (!Array.isArray(body?.services) || body.services.length > 50 ||
          !body.services.every(service => typeof service === 'string' && service.trim() && service.length <= 100)) {
        return sendJson(response, 400, { error: 'Enter a valid service list' });
      }
      const services = [...new Set(body.services.map(service => service.trim()))];
      const current = store.tokens.find(item => item.status === 'serving' && (item.counter || 1) === id);
      if (current && !accepts({ services }, current)) return sendJson(response, 409, { error: 'Finish the current ticket before changing these services' });
      store.counters = counters.filter(item => item.id !== id).concat({ id, services });
      await writeStore(store);
    } else {
      const ticket = store.tokens.find(item => item.status === 'waiting' && accepts(counter, item));
      if (!ticket) return sendJson(response, 409, { error: 'No eligible tickets waiting' });
      startService(store, ticket, id);
      await createNotification(store, ticket.id, ticket.id + ' · Proceed to counter ' + id, 'browser');
    }
    broadcast('queue-updated', queueSnapshot(store));
    return sendJson(response, 200, queueSnapshot(store));
  }

  const change = pathname.match(/^\/api\/tokens\/([\w-]+)\/(cancel|reschedule)$/);
  if (change && request.method === 'POST') {
    const [, id, action] = change;
    if (!ownsTicket(store, id, body?.ownerKey)) return sendJson(response, 403, { error: 'Private ticket link required' });
    const ticket = store.tokens.find(item => item.id === id);
    if (ticket.status !== 'scheduled' || ticket.checkedInAt) return sendJson(response, 409, { error: 'Only appointments before check-in can be changed.' });
    if (action === 'cancel') ticket.status = 'cancelled';
    else {
      const problem = appointmentProblem(store, body.appointment, ticket.service, id);
      if (problem) return sendJson(response, problem.status, { error: problem.message });
      ticket.appointment = body.appointment;
    }
    await writeStore(store);
    scheduleAppointments(store.tokens);
    broadcast('queue-updated', queueSnapshot(store));
    return sendJson(response, 200, ticket);
  }

  const checkIn = pathname.match(/^\/api\/tokens\/([\w-]+)\/check-in$/);
  if (checkIn && request.method === 'POST') {
    const id = checkIn[1];
    if (!ownsTicket(store, id, body?.ownerKey) && !requireRole(request, response, 'admin')) return;
    const ticket = store.tokens.find(item => item.id === id);
    if (!ticket) return sendJson(response, 404, { error: 'Ticket not found' });
    if (ticket.checkedInAt) return sendJson(response, 200, ticket);
    if (ticket.status !== 'scheduled') return sendJson(response, 409, { error: 'Only scheduled visits need check-in' });
    ticket.checkedInAt = new Date().toISOString();
    if (Date.parse(ticket.appointment) <= Date.now()) {
      ticket.status = 'waiting';
      store.tokens = store.tokens.filter(item => item !== ticket).concat(ticket);
    }
    await writeStore(store);
    scheduleAppointments(store.tokens);
    broadcast('queue-updated', queueSnapshot(store));
    return sendJson(response, 200, ticket);
  }

  const statusMatch = pathname.match(/^\/api\/tokens\/([^/]+)\/status$/);
  if (request.method === 'PATCH' && statusMatch) {
    if (!requireRole(request, response, 'admin')) return;
    const validationError = validateStatusInput(body);
    if (validationError) return sendJson(response, 400, { error: validationError });

    const token = store.tokens.find(item => item.id === decodeURIComponent(statusMatch[1]));
    if (!token) return sendJson(response, 404, { error: 'token not found' });

    if (token.status === 'scheduled') return sendJson(response, 409, { error: 'This appointment is scheduled for later' });
    if (body.status === 'no-show' && token.status !== 'serving') {
      return sendJson(response, 409, { error: 'Ticket is no longer being served' });
    }
    const counter = Number(body.counter ?? 1);
    if (body.status === 'serving') {
      if (token.status !== 'waiting' || !accepts(countersFor(store).find(item => item.id === counter), token)) {
        return sendJson(response, 409, { error: 'This ticket cannot be called at this counter' });
      }
      startService(store, token, counter);
    } else {
      if (body.counter !== undefined && (token.counter || 1) !== counter) return sendJson(response, 409, { error: 'Ticket belongs to another counter' });
      if (body.status === 'completed' && token.status === 'serving') token.completedAt = new Date().toISOString();
      token.status = body.status;
    }

    const message = body.status === 'serving'
      ? `Your token ${token.id} is now being served.`
      : `Token ${token.id} status changed to ${body.status}.`;
    await createNotification(store, token.id, message, body.channel);
    broadcast('queue-updated', queueSnapshot(store));
    return sendJson(response, 200, token);
  }

  if (request.method === 'POST' && pathname === '/api/notifications') {
    if (!requireRole(request, response, 'admin')) return;
    const validationError = validateNotificationInput(body);
    if (validationError) return sendJson(response, 400, { error: validationError });
    const notification = await createNotification(store, body.tokenId || null, body.message.trim(), body.channel);
    return sendJson(response, 201, notification);
  }

  sendJson(response, 404, { error: 'API route not found' });
}

/**
 * Serves a static file from the project root, defaulting to index.html, with a path traversal guard.
 * @param {http.ServerResponse} response - The HTTP response to write to.
 * @param {string} pathname - The request's URL pathname identifying the file to serve.
 * @returns {Promise<void>}
 */
async function serveStatic(response, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  if (!/^\/[\w-]+\.html$/.test(requestedPath) && !/^\/assets\/[\w./-]+\.(css|js|png|svg|jpg|webp)$/.test(requestedPath)) {
    return sendJson(response, 404, { error: 'File not found' });
  }
  const filePath = path.resolve(ROOT, `.${requestedPath}`);
  if (!filePath.startsWith(ROOT + path.sep)) return sendJson(response, 403, { error: 'forbidden' });

  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream' });
    response.end(content);
  } catch {
    sendJson(response, 404, { error: 'file not found' });
  }
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (requestUrl.pathname.startsWith('/api/')) {
      await handleApi(request, response, requestUrl.pathname);
    } else {
      await serveStatic(response, requestUrl.pathname);
    }
  } catch (error) {
    console.error(error);
    sendJson(response, 500, { error: 'internal server error' });
  }
});

if (require.main === module) {
  pendingWrite = activateAppointments().catch(console.error);
  server.listen(PORT, () => {
    console.log(`DigiToken running at http://localhost:${PORT}`);
  });
}

module.exports = {
  estimateWaits,
  getNextTokenSequence,
  validateTokenInput,
  validateStatusInput,
  validateNotificationInput
};
