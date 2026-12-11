# Design Document

## Map-Based Patient Tracker

## Overview

The Map-Based Patient Tracker extends the DigiToken admin panel with a geographic view of customers. It has two layers: a static address layer where staff geocode customer addresses into map pins, and an opt-in live location layer where customers share their device position through a shareable link. Both layers render inside `admin.html` behind the existing admin role check.

The feature is implemented in four areas:

1. **Server-side API** — new routes added to `server.js` following the existing `handleApi` pattern.
2. **Database layer** — a new `customer_locations` table created on server start via `db.js`.
3. **Admin map module** — a new `assets/js/admin/map.js` ES module and `view-map` section in `admin.html`.
4. **Customer consent page** — a new static `track.html` served by `serveStatic`.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  admin.html + assets/js/admin/map.js                            │
│  ┌────────────┐  ┌──────────────────┐  ┌────────────────────┐  │
│  │ view-map   │  │  Leaflet map     │  │ Unresolved sidebar │  │
│  │ (tab panel)│  │  address pins    │  │ (failed geocodes)  │  │
│  │            │  │  live pins       │  │                    │  │
│  └────────────┘  └──────────────────┘  └────────────────────┘  │
│       │                  │  SSE location_updated event          │
│       │          ┌───────┴──────────────────────────────────┐  │
│       │          │   /api/events (existing SSE endpoint)     │  │
│       │          └───────────────────────────────────────────┘  │
└───────┼─────────────────────────────────────────────────────────┘
        │  REST (admin JWT required)
┌───────▼─────────────────────────────────────────────────────────┐
│  server.js  (handleApi additions)                               │
│  GET  /api/locations                                            │
│  POST /api/locations                                            │
│  PATCH /api/locations/:id                                       │
│  POST /api/locations/:id/live-token                             │
│  POST /api/locations/live     (no JWT — location_token auth)    │
└───────┬─────────────────────────────────────────────────────────┘
        │  async geocodeAddress()  (Nominatim, rate-limited)
        │  db.query / db.queryOne / db.transaction
┌───────▼─────────────────────────────────────────────────────────┐
│  db.js (PostgreSQL pool)                                        │
│  customer_locations table                                       │
└─────────────────────────────────────────────────────────────────┘
        │  JSON fallback
┌───────▼──────────────────────────────────────┐
│  data/store.json  → "customer_locations": [] │
└──────────────────────────────────────────────┘

┌──────────────────────────────────────────────┐
│  track.html  (static, served by serveStatic) │
│  Consent UI + geolocation + 30s poll         │
│  POST /api/locations/live (no JWT)           │
└──────────────────────────────────────────────┘
```

## Components and Interfaces

#### 1. Database Schema — `customer_locations` table

The table is created by server startup code and mirrored in both schema files.

```sql
CREATE TABLE IF NOT EXISTS customer_locations (
    id               TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
    token_id         TEXT        NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    address          TEXT        NOT NULL DEFAULT '',
    lat              DOUBLE PRECISION,
    lng              DOUBLE PRECISION,
    geocode_status   TEXT        NOT NULL DEFAULT 'pending'
                                 CHECK (geocode_status IN ('pending','ok','failed','error')),
    location_token   TEXT        UNIQUE,
    live_lat         DOUBLE PRECISION,
    live_lng         DOUBLE PRECISION,
    live_reported_at TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cust_loc_token_id ON customer_locations (token_id);
CREATE INDEX IF NOT EXISTS idx_cust_loc_loc_token ON customer_locations (location_token);
```

The `ON DELETE CASCADE` on `token_id` ensures that deleting a token automatically removes its location record. When PostgreSQL is unavailable, the same fields are stored as objects in the `"customer_locations"` array in `data/store.json`.

#### 2. Server startup — table creation

In `server.js`, before `server.listen(...)`, call an `initDb()` function:

```javascript
async function initDb() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS customer_locations (
      id               TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      token_id         TEXT        NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
      address          TEXT        NOT NULL DEFAULT '',
      lat              DOUBLE PRECISION,
      lng              DOUBLE PRECISION,
      geocode_status   TEXT        NOT NULL DEFAULT 'pending'
                                   CHECK (geocode_status IN ('pending','ok','failed','error')),
      location_token   TEXT        UNIQUE,
      live_lat         DOUBLE PRECISION,
      live_lng         DOUBLE PRECISION,
      live_reported_at TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_cust_loc_token_id ON customer_locations (token_id)
  `);
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_cust_loc_loc_token ON customer_locations (location_token)
  `);
}
```

`initDb()` is called once at startup inside `if (require.main === module)`. Errors are logged but do not prevent the server from starting.

#### 3. Data model — `rowToLocation`

A mapper converts raw database rows to the camelCase API shape, consistent with `rowToToken` and `rowToNotification`:

```javascript
function rowToLocation(row) {
  if (!row) return null;
  return {
    id:             row.id,
    tokenId:        row.token_id,
    address:        row.address,
    lat:            row.lat ?? null,
    lng:            row.lng ?? null,
    geocodeStatus:  row.geocode_status,
    locationToken:  row.location_token ?? null,
    liveLat:        row.live_lat ?? null,
    liveLng:        row.live_lng ?? null,
    liveReportedAt: row.live_reported_at ?? null,
    createdAt:      row.created_at
  };
}
```

#### 4. JSON fallback — location store helpers

When PostgreSQL is unavailable the feature uses `data/store.json`. Two helpers manage this, mirroring the existing `readStore` / `writeStore` pattern:

```javascript
// Read all customer_locations from the JSON fallback
async function readLocationStore() {
  const raw = await fs.readFile(path.join(ROOT, 'data/store.json'), 'utf8');
  const store = JSON.parse(raw);
  return Array.isArray(store.customer_locations) ? store.customer_locations : [];
}

// Write updated customer_locations array back to the JSON fallback
async function writeLocationStore(locations) {
  const storePath = path.join(ROOT, 'data/store.json');
  const raw = await fs.readFile(storePath, 'utf8');
  const store = JSON.parse(raw);
  store.customer_locations = locations;
  await fs.writeFile(storePath, JSON.stringify(store, null, 2), 'utf8');
}
```

The JSON fallback is used only when PostgreSQL queries throw. All server-side location functions attempt PostgreSQL first and fall back to JSON on error.

#### 5. Geocoding — `geocodeAddress`

Nominatim is called asynchronously after a record is saved. The call runs outside the HTTP request lifecycle so the API response is immediate; the geocode result is applied in the background.

```javascript
const NOMINATIM_UA = 'DigiToken/1.0 (self-hosted queue system)';

async function geocodeAddress(locationId, address) {
  const url = `https://nominatim.openstreetmap.org/search?` +
    new URLSearchParams({ q: address, format: 'json', limit: '1' });
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': NOMINATIM_UA }
    });
    if (!res.ok) {
      await db.query(
        `UPDATE customer_locations SET geocode_status = 'error' WHERE id = $1`,
        [locationId]
      );
      return;
    }
    const results = await res.json();
    if (!results.length) {
      await db.query(
        `UPDATE customer_locations SET geocode_status = 'failed' WHERE id = $1`,
        [locationId]
      );
      return;
    }
    const { lat, lon } = results[0];
    await db.query(
      `UPDATE customer_locations
         SET lat = $1, lng = $2, geocode_status = 'ok'
       WHERE id = $3`,
      [parseFloat(lat), parseFloat(lon), locationId]
    );
  } catch (err) {
    console.error('[geocode] error for id', locationId, err.message);
    await db.query(
      `UPDATE customer_locations SET geocode_status = 'error' WHERE id = $1`,
      [locationId]
    );
  }
}
```

`geocodeAddress` is called with `geocodeAddress(id, address).catch(console.error)` — fire-and-forget — so it never blocks the response.

#### 6. API routes in `handleApi`

All new routes are added to `handleApi` before the terminal `sendJson(response, 404, ...)` line, following the existing pattern of regex matches and `requireRole` checks.

**`GET /api/locations`** — returns all location records (admin only):

```javascript
if (request.method === 'GET' && pathname === '/api/locations') {
  if (!requireRole(request, response, 'admin')) return;
  const rows = await db.query(
    `SELECT * FROM customer_locations ORDER BY created_at ASC`
  );
  return sendJson(response, 200, rows.map(rowToLocation));
}
```

**`POST /api/locations`** — create or update a location record for a token (admin only):

Validates that `tokenId` is a non-empty string and `address` is a non-empty string (max 500 characters). Upserts on `token_id`. Triggers background geocoding when address is non-empty.

**`PATCH /api/locations/:id`** — update an existing record's address (admin only):

Validates address. Clears `lat`, `lng`, and sets `geocode_status = 'pending'`. Triggers background geocoding.

**`POST /api/locations/:id/live-token`** — generate a shareable live-location link (admin only):

Generates `crypto.randomBytes(32).toString('hex')` as the token. Stores it on the record. Returns `{ url: \`${BASE_URL}/track.html?token=${locationToken}\` }`.

**`POST /api/locations/live`** — accept a live position report (no JWT, uses `location_token`):

No `requireRole`. Validates: `location_token` is a string, `latitude` is a finite number in `[-90, 90]`, `longitude` is a finite number in `[-180, 180]`. Looks up by `location_token`; returns 404 if not found, 422 for out-of-range coordinates. On success, updates `live_lat`, `live_lng`, `live_reported_at`, then broadcasts:

```javascript
broadcast('location_updated', {
  tokenId: row.token_id,
  lat: latitude,
  lng: longitude,
  timestamp: new Date().toISOString()
});
```

**Route match order:** `POST /api/locations/live` must be matched before `PATCH /api/locations/:id` to avoid treating the literal string `live` as an `:id`. The same applies to `POST /api/locations/:id/live-token` versus `POST /api/locations`.

#### 7. `constants.js` additions

```javascript
export const ENDPOINTS = {
  // existing...
  locations:       '/api/locations',
  locationLive:    '/api/locations/live',
  locationLiveToken: (id) => `/api/locations/${id}/live-token`,
};
```

#### 8. `navigation.js` — `VIEW_TITLES` and `switchAdminTab`

Add `map: 'Patient Map'` to `VIEW_TITLES`:

```javascript
const VIEW_TITLES = {
  dashboard: 'Dashboard',
  tokens:    'Active queue',
  analytics: 'History & stats',
  settings:  'Settings',
  map:       'Patient Map'          // new
};
```

No other changes to `navigation.js` are needed; `switchAdminTab('map')` activates `view-map` automatically.

#### 9. `admin.html` — Map Panel section

Add after the existing `view-section` divs:

```html
<!-- View: Patient Map -->
<section class="view-section" id="view-map" aria-label="Patient Map">
  <div class="page-header">
    <h1 class="page-title">Patient Map</h1>
    <button class="btn-primary" id="btn-add-location">+ Add Location</button>
  </div>

  <!-- Map container -->
  <div id="map-container" style="height:480px;border-radius:12px;overflow:hidden;">
    <div id="map" style="height:100%;width:100%;"></div>
    <div id="map-error" class="map-error-banner" hidden>
      Map cannot load. Check your network connection.
    </div>
  </div>

  <!-- Unresolved addresses sidebar list -->
  <div id="map-unresolved" class="map-unresolved-list" aria-live="polite"></div>
</section>
```

Leaflet CSS and JS are loaded via CDN `<link>`/`<script>` tags in the `<head>` / before `</body>`:

```html
<!-- Leaflet (map view) -->
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
```

The nav sidebar and bottom tab bar each gain a Map button with `data-view="map"`.

#### 10. `assets/js/admin/map.js` — Map Module

A new ES module `assets/js/admin/map.js` encapsulates all map logic.

```javascript
import { ENDPOINTS, STORAGE_KEYS } from './constants.js';

let leafletMap = null;
const addressMarkers = new Map();   // locationId → L.Marker
const liveMarkers    = new Map();   // tokenId → L.Marker

export function initMap() {
  if (leafletMap) return;           // already initialised

  const container = document.getElementById('map');
  const errorBanner = document.getElementById('map-error');

  try {
    leafletMap = L.map('map').setView([3.1390, 101.6869], 11);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 19
    }).addTo(leafletMap);
    loadLocationPins();
  } catch (err) {
    console.error('[map] init error', err);
    if (container) container.style.display = 'none';
    if (errorBanner) errorBanner.hidden = false;
  }
}

export async function loadLocationPins() {
  const token = sessionStorage.getItem(STORAGE_KEYS.adminToken);
  const res = await fetch(ENDPOINTS.locations, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return;
  const locations = await res.json();
  renderPins(locations);
  renderUnresolved(locations);
}

export function renderPins(locations) {
  for (const loc of locations) {
    if (loc.geocodeStatus === 'ok' && loc.lat != null && loc.lng != null) {
      const marker = L.marker([loc.lat, loc.lng])
        .bindPopup(buildPopup(loc))
        .addTo(leafletMap);
      addressMarkers.set(loc.id, marker);
    }
    if (loc.locationToken && loc.liveLat != null && loc.liveLng != null) {
      const liveIcon = L.divIcon({ className: 'live-pin', html: '📍' });
      const marker = L.marker([loc.liveLat, loc.liveLng], { icon: liveIcon })
        .addTo(leafletMap);
      liveMarkers.set(loc.tokenId, marker);
    }
  }
}

function buildPopup(loc) {
  return `<strong>${loc.tokenId}</strong><br>${loc.address}<br>Status: ${loc.queueStatus ?? '—'}`;
}

export function renderUnresolved(locations) {
  const container = document.getElementById('map-unresolved');
  if (!container) return;
  const unresolved = locations.filter(
    l => l.geocodeStatus === 'failed' || l.geocodeStatus === 'error'
  );
  if (!unresolved.length) { container.innerHTML = ''; return; }
  container.innerHTML = '<p class="map-warn-label">⚠ Unresolved addresses</p>' +
    unresolved.map(l =>
      `<div class="map-warn-item" data-id="${l.id}">
         <span>${l.tokenId}</span> — <span>${l.address || '(no address)'}</span>
         <span class="badge badge-warn">${l.geocodeStatus}</span>
       </div>`
    ).join('');
}

export function handleLocationUpdatedEvent(data) {
  const { tokenId, lat, lng } = data;
  if (liveMarkers.has(tokenId)) {
    liveMarkers.get(tokenId).setLatLng([lat, lng]);
  } else if (leafletMap) {
    const liveIcon = L.divIcon({ className: 'live-pin', html: '📍' });
    liveMarkers.set(tokenId, L.marker([lat, lng], { icon: liveIcon }).addTo(leafletMap));
  }
}
```

`initMap()` is called lazily from `app.js` when the user switches to the map tab:

```javascript
// in app.js — wrap the existing switchAdminTab exposure
import { initMap, handleLocationUpdatedEvent } from './map.js';

// Inside DOMContentLoaded:
document.querySelector('.sidebar-menu')?.addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  if (!button) return;
  switchAdminTab(button.dataset.view);
  if (button.dataset.view === 'map') initMap();
});
```

The SSE `location_updated` event is wired in `notifications.js` by adding a listener inside `initLiveNotifications`:

```javascript
events.addEventListener('location_updated', event => {
  handleLocationUpdatedEvent(JSON.parse(event.data));
});
```

#### 11. `serveStatic` — allow `track.html`

`track.html` is a plain `.html` file at the root; `serveStatic` already allows any `.html` file, so no changes to the allow-list are needed.

#### 12. `track.html` — Customer Consent Page

A self-contained HTML page. It reads `?token=` from the query string on load.

```
track.html
  ├── Reads ?token= from URL
  ├── Shows consent prompt with "Share location" button
  ├── On grant:
  │     watchPosition (or fallback setInterval getCurrentPosition)
  │     POST /api/locations/live every ≥30 s while page open
  ├── On deny / error: shows "location sharing not activated" message
  └── If navigator.geolocation absent: shows "not supported on this device"
```

Key client-side logic:

```javascript
const token = new URLSearchParams(location.search).get('token');
let lastSentAt = 0;
const MIN_INTERVAL_MS = 30_000;

function startTracking() {
  if (!navigator.geolocation) {
    showMessage('Live location sharing is unavailable on this device.');
    return;
  }
  navigator.geolocation.watchPosition(
    async (pos) => {
      const now = Date.now();
      if (now - lastSentAt < MIN_INTERVAL_MS) return;
      lastSentAt = now;
      await fetch('/api/locations/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          location_token: token,
          latitude:  pos.coords.latitude,
          longitude: pos.coords.longitude
        })
      });
    },
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        showMessage('Location sharing was not activated.');
      }
    },
    { enableHighAccuracy: true, maximumAge: 25_000 }
  );
}

document.getElementById('btn-consent')?.addEventListener('click', startTracking);
```

The 30-second constraint is enforced by `lastSentAt`; `watchPosition` may fire more frequently on some devices but the guard suppresses extra sends.

## Data Models

#### Customer Location Record (API shape)

| Field           | Type            | Description                                        |
|-----------------|-----------------|----------------------------------------------------|
| `id`            | string (UUID)   | Primary key                                        |
| `tokenId`       | string          | Foreign key to `tokens.id`                         |
| `address`       | string          | Free-text address entered by admin                 |
| `lat`           | number \| null  | Geocoded latitude                                  |
| `lng`           | number \| null  | Geocoded longitude                                 |
| `geocodeStatus` | string          | `pending` \| `ok` \| `failed` \| `error`           |
| `locationToken` | string \| null  | Random hex token for live location auth            |
| `liveLat`       | number \| null  | Last reported live latitude                        |
| `liveLng`       | number \| null  | Last reported live longitude                       |
| `liveReportedAt`| string \| null  | ISO 8601 timestamp of last live report             |
| `createdAt`     | string          | ISO 8601 creation timestamp                        |

#### SSE `location_updated` event payload

```json
{
  "tokenId":   "W-003",
  "lat":       3.1234,
  "lng":       101.6543,
  "timestamp": "2025-07-01T10:30:00.000Z"
}
```

## Error Handling

| Scenario | Behaviour |
|---|---|
| Leaflet/tile server unreachable | `initMap` catches the error; hides map div; shows `#map-error` banner |
| Nominatim returns empty results | `geocode_status` set to `"failed"`; address preserved |
| Nominatim network error / non-200 | `geocode_status` set to `"error"`; error logged |
| `POST /api/locations/live` unknown token | HTTP 404 |
| `POST /api/locations/live` out-of-range coordinates | HTTP 422 with field description |
| Unauthenticated access to location API endpoints | HTTP 401 (existing `requireRole`) |
| PostgreSQL unavailable for location records | Falls back to `data/store.json` |
| Customer denies geolocation permission | Consent page shows denial message; no further POSTs |
| Browser lacks Geolocation API | Consent page shows unsupported message |

## Security Considerations

- All admin location endpoints require a valid admin JWT via `requireRole`. An admin JWT is a short-lived (8-hour) HS256 token signed with `JWT_SECRET`.
- `POST /api/locations/live` is intentionally unauthenticated but protected by a 32-byte random hex `location_token` stored in the database. An attacker who does not hold the token cannot update any position. Tokens are single-use-per-session (they remain valid until an admin revokes them by overwriting).
- The `location_token` column has a `UNIQUE` constraint so the same token cannot be assigned to two records.
- Nominatim requests include a descriptive `User-Agent` header as required by the usage policy.
- The `serveStatic` function already disallows path traversal and restricts serving to approved file types; `track.html` is a plain HTML file and falls within the existing allow-list.
- Live position data is stored in PostgreSQL with timestamps. Admins see only the last reported position, not a history.

## Testing Strategy

**Unit tests** cover specific behaviors with concrete inputs:

- `rowToLocation` mapping for null and non-null optional fields.
- `validateLiveInput` rejects out-of-range coordinates and missing tokens.
- `renderPins` with an array containing a mix of `geocodeStatus` values.
- `renderUnresolved` with empty and non-empty unresolved arrays.
- `buildPopup` output contains `tokenId`, `address`, and status text.
- `geocodeAddress` correctly updates `geocode_status` for empty-result and error responses from Nominatim (using a fetch mock).
- JSON fallback read/write helpers for `customer_locations`.

**Property-based tests** cover universal invariants (see Correctness Properties section):

- Pin rendering completeness and exclusivity over arbitrary location arrays.
- Coordinate validation over the full numeric range.
- Role enforcement for all JWT shapes.
- JSON store round-trip for arbitrary location records.
- SSE broadcast payload completeness for arbitrary valid live reports.
- Tracking interval enforcement over arbitrary durations.

**Integration tests** cover infrastructure wiring with example inputs:

- `GET /api/locations` returns HTTP 401 without a JWT and HTTP 200 with one.
- `POST /api/locations/live` with an unknown token returns HTTP 404.
- Server startup creates the `customer_locations` table if absent.
- Deleting a token cascades to delete its Customer Location Record.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Pins rendered match geocoded records

*For any* array of Customer Location Records returned by `/api/locations`, `renderPins` shall create exactly one Address Pin per record whose `geocodeStatus` is `"ok"` and no Address Pin for any record whose `geocodeStatus` is not `"ok"`.

**Validates: Requirements 1.3, 3.1**

### Property 2: Unresolved records appear in sidebar list

*For any* array of Customer Location Records, every record with `geocodeStatus` equal to `"failed"` or `"error"` shall appear in the unresolved sidebar list rendered by `renderUnresolved`, and no record with `geocodeStatus` `"ok"` shall appear in that list.

**Validates: Requirements 3.3**

### Property 3: Address pin popup contains required fields

*For any* Customer Location Record with `geocodeStatus` `"ok"`, the Leaflet popup produced by `buildPopup` shall contain the record's `tokenId`, its `address`, and a queue status indicator.

**Validates: Requirements 3.2**

### Property 4: Role enforcement on location endpoints

*For any* HTTP request to `/api/locations` that does not carry a JWT with `role === "admin"`, `requireRole` shall return null and the endpoint shall respond with HTTP 401.

**Validates: Requirements 1.5**

### Property 5: POST /api/locations creates or updates a record

*For any* valid `tokenId` string and non-empty `address` string submitted to `POST /api/locations` with a valid admin JWT, the server shall create or update the Customer Location Record for that `tokenId` and return HTTP 201 or 200.

**Validates: Requirements 2.1**

### Property 6: Address update clears geocoded coordinates

*For any* existing Customer Location Record that has non-null `lat` and `lng`, submitting a new address via `PATCH /api/locations/:id` shall set both `lat` and `lng` to null and set `geocodeStatus` to `"pending"`.

**Validates: Requirements 2.2**

### Property 7: Geocoding is triggered for every non-empty address

*For any* Customer Location Record saved with a non-empty address string, `geocodeAddress` shall be called with that record's `id` and address.

**Validates: Requirements 2.3**

### Property 8: Nominatim result determines geocode_status

*For any* address string:
- If Nominatim returns a non-empty result, `geocode_status` shall be set to `"ok"` and `lat`/`lng` populated.
- If Nominatim returns an empty array, `geocode_status` shall be set to `"failed"` and `lat`/`lng` left null.
- If Nominatim returns a network error or non-200 status, `geocode_status` shall be set to `"error"` and the address shall be preserved.

**Validates: Requirements 2.4, 2.5**

### Property 9: Nominatim requests always carry a User-Agent header

*For any* call to `geocodeAddress`, the outgoing HTTP request to Nominatim shall include a non-empty `User-Agent` header identifying the application.

**Validates: Requirements 2.6**

### Property 10: Live position validation

*For any* `POST /api/locations/live` request:
- If `latitude` is outside `[-90, 90]` or `longitude` is outside `[-180, 180]`, the server shall return HTTP 422.
- If `location_token` does not match any Customer Location Record, the server shall return HTTP 404.
- If both token and coordinates are valid, the server shall update `live_lat`, `live_lng`, and `live_reported_at` and return HTTP 200.

**Validates: Requirements 4.2, 4.5, 4.6**

### Property 11: Valid live report triggers SSE broadcast

*For any* valid `POST /api/locations/live` request (valid token and in-range coordinates), `broadcast` shall be called with event name `"location_updated"` and a payload containing `tokenId`, `lat`, `lng`, and `timestamp`.

**Validates: Requirements 4.3**

### Property 12: Live pin updates on SSE event without page reload

*For any* `location_updated` SSE event carrying a known `tokenId`, `handleLocationUpdatedEvent` shall move the existing Live Pin to the new coordinates, or create a new Live Pin if none exists, without triggering a page navigation.

**Validates: Requirements 4.4**

### Property 13: Location token uniqueness

*For any* two successive calls to `POST /api/locations/:id/live-token`, the two returned `location_token` values shall be different strings.

**Validates: Requirements 4.1**

### Property 14: JSON fallback round-trip

*For any* Customer Location Record written to the JSON fallback store via `writeLocationStore`, reading it back with `readLocationStore` shall return an object with field values equal to those that were written.

**Validates: Requirements 6.2**

### Property 15: Tracking interval enforcement

*For any* duration `T` for which the consent page is open and the user has granted geolocation permission, the number of `POST /api/locations/live` calls made shall not exceed `floor(T / 30_000) + 1`.

**Validates: Requirements 5.2**
