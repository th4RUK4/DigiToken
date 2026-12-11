# Implementation Plan: Map-Based Patient Tracker

## Overview

Implement the map-based patient tracker in four areas: the `customer_locations` database layer (PostgreSQL with JSON fallback), the location REST/SSE API in `server.js` (including Nominatim geocoding), the admin map panel (`admin.html` + `assets/js/admin/map.js` using Leaflet/OpenStreetMap), and the opt-in customer consent page `track.html`. The implementation language is JavaScript (Node.js, built-in `node --test` runner). Tasks are ordered so the data layer and API come first, then the admin UI, then the consent page, with integration tests wiring everything together at the end.

## Tasks

- [ ] 1. Database layer: schema, mapper, and JSON fallback
  - [x] 1.1 Add `customer_locations` table DDL to `data/schema.sql` and `docs/postgresql-schema.sql` per the design (columns `id`, `token_id`, `address`, `lat`, `lng`, `geocode_status`, `location_token`, `live_lat`, `live_lng`, `live_reported_at`, `created_at`, with `ON DELETE CASCADE` to `tokens` and both indexes)
    - _Requirements: 6.1, 6.3_
  - [x] 1.2 Add `initDb()` in `server.js` that creates the table and indexes if absent, called before `server.listen(...)` inside `if (require.main === module)`; errors are logged but do not stop startup
    - _Requirements: 6.4_
  - [x] 1.3 Implement `rowToLocation(row)` mapper in `server.js` producing the camelCase API shape
    - _Requirements: 3.4_
  - [x] 1.4 Implement `readLocationStore()` / `writeLocationStore(locations)` JSON fallback helpers over `data/store.json` key `"customer_locations"`, using the same field names as the PostgreSQL schema
    - _Requirements: 6.2_
  - [~] 1.5 Write unit tests for `rowToLocation` (null and non-null optional fields) and the JSON fallback read/write helpers
    - _Requirements: 3.4, 6.2_
  - [ ]* 1.6 Write property test for JSON store round-trip
    - **Property 14: JSON fallback round-trip**
    - **Validates: Requirements 6.2**

- [ ] 2. Geocoding service (Nominatim)
  - [~] 2.1 Implement `geocodeAddress(locationId, address)` in `server.js`: call `https://nominatim.openstreetmap.org/search` with `format=json&limit=1`, a descriptive `User-Agent` header (`DigiToken/1.0`), and update `geocode_status` to `"ok"` with coordinates, `"failed"` on empty results, or `"error"` on network/non-200 failure; always preserve the stored address
    - _Requirements: 2.3, 2.4, 2.5, 2.6_
  - [~] 2.2 Make geocoding fire-and-forget (`geocodeAddress(id, address).catch(console.error)`) so HTTP responses are immediate, with a 30-second overall timeout
    - _Requirements: 2.3_
  - [~] 2.3 Write unit tests for `geocodeAddress` with a mocked `fetch`: empty results → `"failed"`, non-200 → `"error"`, network throw → `"error"`, success → `lat`/`lng` populated and `"ok"`
    - _Requirements: 2.4, 2.5_
  - [ ]* 2.4 Write property test for geocode status mapping
    - **Property 8: Nominatim result determines geocode_status**
    - **Validates: Requirements 2.4, 2.5**
  - [ ]* 2.5 Write property test for User-Agent header presence
    - **Property 9: Nominatim requests always carry a User-Agent header**
    - **Validates: Requirements 2.6**

- [ ] 3. Location API routes in `handleApi`
  - [~] 3.1 Implement `GET /api/locations` (admin JWT via `requireRole`, returns all records mapped through `rowToLocation`, with JSON fallback on PostgreSQL error)
    - _Requirements: 3.4, 1.5_
  - [~] 3.2 Implement `POST /api/locations` (admin JWT; validate non-empty `tokenId` and `address` ≤ 500 chars; upsert on `token_id`; return 201/200; trigger background geocoding)
    - _Requirements: 2.1, 2.3_
  - [~] 3.3 Implement `PATCH /api/locations/:id` (admin JWT; replace address, set `lat`/`lng` to null and `geocode_status` to `"pending"`, return 200 with updated record; trigger background geocoding)
    - _Requirements: 2.2_
  - [~] 3.4 Implement `POST /api/locations/:id/live-token` (admin JWT; generate `crypto.randomBytes(32).toString('hex')`, store it, return `{ url: "<BASE_URL>/track.html?token=<locationToken>" }`); match this route and `POST /api/locations/live` before the `:id` regex routes
    - _Requirements: 4.1_
  - [~] 3.5 Implement `POST /api/locations/live` (no JWT; validate `location_token` string, `latitude` in [-90, 90], `longitude` in [-180, 180]; 404 for unknown token, 422 with field description for out-of-range values; on success update `live_lat`, `live_lng`, `live_reported_at` and `broadcast("location_updated", { tokenId, lat, lng, timestamp })`)
    - _Requirements: 4.2, 4.3, 4.5, 4.6_
  - [~] 3.6 Write integration tests: `GET /api/locations` returns 401 without JWT and 200 with one; `POST /api/locations/live` with unknown token returns 404; out-of-range coordinates return 422; valid report returns 200 and triggers an SSE `location_updated` event
    - _Requirements: 1.5, 4.2, 4.5, 4.6, 4.3_
  - [ ]* 3.7 Write property test for role enforcement on location endpoints
    - **Property 4: Role enforcement on location endpoints**
    - **Validates: Requirements 1.5**
  - [ ]* 3.8 Write property test for live position validation
    - **Property 10: Live position validation**
    - **Validates: Requirements 4.2, 4.5, 4.6**
  - [ ]* 3.9 Write property test for record creation/update via POST
    - **Property 5: POST /api/locations creates or updates a record**
    - **Validates: Requirements 2.1**
  - [ ]* 3.10 Write property test for address update clearing coordinates
    - **Property 6: Address update clears geocoded coordinates**
    - **Validates: Requirements 2.2**
  - [ ]* 3.11 Write property test for location token uniqueness
    - **Property 13: Location token uniqueness**
    - **Validates: Requirements 4.1**

- [~] 4. Checkpoint - Data layer and API complete
  - Ensure all tests pass (`node --test`), ask the user if questions arise.

- [ ] 5. Admin map panel UI
  - [~] 5.1 Add the `view-map` section to `admin.html` (map container, `#map-error` banner, unresolved sidebar `#map-unresolved`), load Leaflet 1.9.4 CSS/JS from CDN, and add Map buttons with `data-view="map"` to the sidebar and bottom tab bar
    - _Requirements: 1.1, 1.2_
  - [~] 5.2 Add `map: 'Patient Map'` to `VIEW_TITLES` in `navigation.js` so `switchAdminTab('map')` activates the view
    - _Requirements: 1.1_
  - [x] 5.3 Add location endpoints to `ENDPOINTS` in `constants.js` (`locations`, `locationLive`, `locationLiveToken(id)`)
    - _Requirements: 1.3_
  - [~] 5.4 Create `assets/js/admin/map.js` with `initMap()` (Leaflet init with OSM tiles, try/catch showing `#map-error` and hiding the map div on failure), `loadLocationPins()` (fetch `GET /api/locations` with admin JWT), `renderPins()` (address markers for `geocodeStatus === "ok"`, live markers when `locationToken` and live coordinates exist), `renderUnresolved()` (sidebar list for `"failed"`/`"error"` records), `buildPopup()` (tokenId, address, queue status), and `handleLocationUpdatedEvent()` (move or create live pins)
    - _Requirements: 1.2, 1.3, 1.4, 3.1, 3.2, 3.3, 4.4_
  - [~] 5.5 Wire `initMap()` lazily in `app.js` on tab switch to the map view, and register the `location_updated` SSE listener in `notifications.js` inside `initLiveNotifications`, forwarding parsed payloads to `handleLocationUpdatedEvent`
    - _Requirements: 1.1, 4.4_
  - [x] 5.6 Implement the "Add Location" and per-record "Share live link" UI flows in `app.js`/`map.js`: form posting to `POST /api/locations`, address edit calling `PATCH /api/locations/:id`, and a button calling `POST /api/locations/:id/live-token` that shows the returned shareable URL
    - _Requirements: 2.1, 2.2, 4.1_
  - [~] 5.7 Write unit tests for `renderPins`, `renderUnresolved`, and `buildPopup` with mixed `geocodeStatus` arrays (use a DOM stub or JSDOM-free pure-function refactor where needed)
    - _Requirements: 3.1, 3.2, 3.3_
  - [ ]* 5.8 Write property test for pin rendering completeness
    - **Property 1: Pins rendered match geocoded records**
    - **Validates: Requirements 1.3, 3.1**
  - [ ]* 5.9 Write property test for unresolved sidebar contents
    - **Property 2: Unresolved records appear in sidebar list**
    - **Validates: Requirements 3.3**
  - [ ]* 5.10 Write property test for popup field completeness
    - **Property 3: Address pin popup contains required fields**
    - **Validates: Requirements 3.2**
  - [ ]* 5.11 Write property test for live pin update behavior
    - **Property 12: Live pin updates on SSE event without page reload**
    - **Validates: Requirements 4.4**

- [ ] 6. Customer consent page
  - [x] 6.1 Create `track.html` at the project root: read `?token=` from the query string, show a consent prompt with a "Share location" button, and verify it is served by the existing `serveStatic` without allow-list changes
    - _Requirements: 5.1_
  - [~] 6.2 Implement consent logic: on grant, use `navigator.geolocation.watchPosition` (fallback `setInterval` + `getCurrentPosition`) posting to `POST /api/locations/live` at most every 30 seconds (`lastSentAt` guard); on permission denial show "Location sharing was not activated" and stop; if `navigator.geolocation` is absent show "Live location sharing is unavailable on this device"
    - _Requirements: 5.2, 5.3, 5.4_
  - [ ]* 6.3 Write property test for tracking interval enforcement
    - **Property 15: Tracking interval enforcement**
    - **Validates: Requirements 5.2**

- [ ] 7. Integration wiring and cascade behavior
  - [~] 7.1 Write integration tests: server startup creates `customer_locations` when absent (against a test PostgreSQL instance or by asserting `initDb` DDL execution); deleting a `tokens` row cascades to delete its Customer Location Record (or the equivalent application-level check in the JSON fallback)
    - _Requirements: 6.3, 6.4_
  - [~] 7.2 Write an integration test for geocoding being triggered on save: submit `POST /api/locations` with a non-empty address and verify `geocodeAddress` is invoked (mock Nominatim) and `geocode_status` transitions from `"pending"`
    - _Requirements: 2.3_
  - [ ]* 7.3 Write property test for SSE broadcast payload completeness
    - **Property 11: Valid live report triggers SSE broadcast**
    - **Validates: Requirements 4.3_
  - [ ]* 7.4 Write property test for geocoding trigger on every non-empty address
    - **Property 7: Geocoding is triggered for every non-empty address**
    - **Validates: Requirements 2.3_

- [~] 8. Final checkpoint - Ensure all tests pass
  - Run `node --test` and `npm run check`, ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- All property numbers refer to the "Correctness Properties" section of `design.md`; each property sub-task references the requirements clause it checks
- Property tests use a pure-function refactoring of the map/geocode logic (no browser APIs) so they can run under `node --test`
- Implementation language: JavaScript (Node.js, CommonJS server + ES modules in `assets/js/admin`), test runner: built-in `node --test`
- Checkpoints ensure incremental validation after the data layer/API phase and at the end

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "5.3", "6.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5", "2.1"] },
    { "id": 3, "tasks": ["1.6", "2.2", "2.3"] },
    { "id": 4, "tasks": ["2.4", "2.5", "3.1"] },
    { "id": 5, "tasks": ["3.2", "3.3"] },
    { "id": 6, "tasks": ["3.4", "3.5"] },
    { "id": 7, "tasks": ["3.6", "3.7", "3.8", "3.9", "3.10", "3.11"] },
    { "id": 8, "tasks": ["4"] },
    { "id": 9, "tasks": ["5.1", "5.2", "5.4"] },
    { "id": 10, "tasks": ["5.5", "5.6"] },
    { "id": 11, "tasks": ["5.7", "5.8", "5.9", "5.10", "5.11", "6.2"] },
    { "id": 12, "tasks": ["6.3", "7.1", "7.2"] },
    { "id": 13, "tasks": ["7.3", "7.4"] },
    { "id": 14, "tasks": ["8"] }
  ]
}
```
