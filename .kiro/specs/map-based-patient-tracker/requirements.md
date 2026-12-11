# Requirements Document

## Introduction

The Map-Based Patient Tracker adds a geographic view to the DigiToken admin panel. It has two layers: a static address layer where staff enter a customer's address which the system geocodes and pins on a Leaflet/OpenStreetMap map, and an opt-in live location layer where customers share their device position through a unique shareable link so the admin can see arrivals in real time. Both layers are displayed inside admin.html, behind the existing admin role check. Location data is stored in PostgreSQL (with a JSON fallback) and exposed through new REST endpoints added to server.js alongside the existing token-queue API.

## Glossary

- **Admin**: An authenticated user who has passed the DigiToken admin login check and holds a valid JWT with the admin role.
- **Customer**: A person who holds a queue token or is about to arrive. May be referred to as "patient" in clinical deployments.
- **Map Panel**: The map view section rendered inside admin.html, identified as `view-map`, using the Leaflet library with an OpenStreetMap tile layer.
- **Address Pin**: A map marker created from a customer record that has a geocoded address. The pin is static until the address changes.
- **Live Pin**: A map marker that reflects the last known GPS/IP-derived position reported by a customer's device via the Location Link.
- **Location Link**: A unique URL containing a one-time token that a customer opens on their device to consent to and begin live position sharing.
- **Geocoder**: The Nominatim API (OpenStreetMap public instance) used to convert a free-text address into latitude/longitude coordinates without an API key.
- **Customer Location Record**: A database row in `customer_locations` that stores a customer's address, geocoded coordinates, live-location opt-in state, and last-reported live position.
- **Location Token**: A cryptographically random string stored in `customer_locations.location_token` used to authenticate position reports from a customer's device.
- **Server**: The Node.js HTTP server in `server.js` that handles all API and static-file requests.
- **Store**: The data persistence layer in `db.js` that uses PostgreSQL when available and falls back to `data/store.json`.
- **SSE Feed**: The existing `/api/events` Server-Sent Events endpoint in `server.js` that broadcasts queue updates to connected admin clients.

## Requirements

### Requirement 1: Admin Map Panel

**User Story:** As an Admin, I want a dedicated map view inside the admin panel, so that I can see all customer locations at a glance without leaving the application.

#### Acceptance Criteria

1. THE Map Panel SHALL be rendered as a `view-section` with `id="view-map"` inside admin.html, registered in the `VIEW_TITLES` navigation map so that `switchAdminTab('map')` activates it.
2. WHEN the Admin navigates to the map view, THE Map Panel SHALL initialise a Leaflet map using OpenStreetMap tiles loaded from `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` with no paid API key required.
3. WHILE the map view is active, THE Map Panel SHALL display all Address Pins and Live Pins retrieved from the `/api/locations` endpoint.
4. IF the Leaflet library or tile server is unreachable, THEN THE Map Panel SHALL display an inline error message stating that the map cannot load, without crashing the rest of the admin panel.
5. THE Map Panel SHALL be accessible only to users who have passed the existing admin role check enforced by `initAdminRoute` in `navigation.js`; unauthenticated requests to location API endpoints SHALL receive an HTTP 401 response.

### Requirement 2: Customer Address Management

**User Story:** As an Admin, I want to record and edit a customer's address against their token, so that the system can place an accurate pin for that customer on the map.

#### Acceptance Criteria

1. WHEN the Admin submits a valid address string for a token ID via `POST /api/locations`, THE Server SHALL create or update the Customer Location Record linking that address to the token ID and return HTTP 201 or 200.
2. WHEN the Admin updates an address via `PATCH /api/locations/:id`, THE Server SHALL replace the stored address and clear the previously geocoded coordinates, then return HTTP 200 with the updated record.
3. WHEN a Customer Location Record is saved with a non-empty address, THE Server SHALL call the Nominatim geocoding API to resolve the address to a latitude/longitude pair and store the result in the Customer Location Record within 30 seconds.
4. IF the Nominatim API returns no results for an address, THEN THE Server SHALL store the address without coordinates and set a `geocode_status` field to `"failed"` in the Customer Location Record.
5. IF the Nominatim API request fails with a network error or non-200 HTTP status, THEN THE Server SHALL log the error and set `geocode_status` to `"error"` without discarding the stored address.
6. THE Server SHALL include a `User-Agent` header identifying the application when calling the Nominatim API, in compliance with the Nominatim usage policy.

### Requirement 3: Address Pin Display

**User Story:** As an Admin, I want geocoded customer addresses shown as pins on the map, so that I can see where customers are coming from.

#### Acceptance Criteria

1. WHEN the Map Panel loads, THE Map Panel SHALL fetch `GET /api/locations` and render one Address Pin per Customer Location Record whose `geocode_status` is `"ok"`.
2. WHEN an Admin clicks an Address Pin, THE Map Panel SHALL display a popup containing the token ID, the stored address, and the customer's current queue status.
3. WHILE `geocode_status` is `"failed"` or `"error"`, THE Map Panel SHALL omit the Address Pin for that record and display the record in a sidebar list with a warning indicator so the Admin is aware of the unresolved address.
4. THE Server SHALL expose `GET /api/locations` as a JSON array of Customer Location Records, requiring a valid admin JWT in the `Authorization` header.

### Requirement 4: Opt-In Live Location Sharing

**User Story:** As an Admin, I want to send customers a link that lets them share their live location, so that I can see when they are approaching and prepare their service.

#### Acceptance Criteria

1. WHEN the Admin requests a Location Link for a token ID via `POST /api/locations/:id/live-token`, THE Server SHALL generate a cryptographically random Location Token, store it in the Customer Location Record, and return the full shareable URL in the response body.
2. THE Server SHALL accept `POST /api/locations/live` with a valid `location_token`, a `latitude` value between -90 and 90, and a `longitude` value between -180 and 180, without requiring an admin JWT, and SHALL update the last-reported position and timestamp in the Customer Location Record.
3. WHEN a valid live position report is received, THE Server SHALL broadcast an SSE event of type `location_updated` on `/api/events` containing the token ID, latitude, longitude, and timestamp.
4. WHILE a Customer Location Record has a non-null `location_token`, THE Map Panel SHALL display a Live Pin at the last-reported position and refresh it on each `location_updated` SSE event without a full page reload.
5. IF a `POST /api/locations/live` request provides a `location_token` that does not match any Customer Location Record, THEN THE Server SHALL return HTTP 404 and SHALL NOT update any position data.
6. IF a `POST /api/locations/live` request provides latitude or longitude values outside the valid range, THEN THE Server SHALL return HTTP 422 with an error body describing the invalid field.

### Requirement 5: Live Location Consent Page

**User Story:** As a Customer, I want a simple browser page at my Location Link that asks for my permission before sharing my position, so that I can make an informed choice about sharing my location.

#### Acceptance Criteria

1. THE Server SHALL serve a static HTML page at `/track.html` that accepts a `token` query parameter and presents a consent prompt before activating location sharing.
2. WHEN the Customer grants browser geolocation permission on the consent page, THE consent page SHALL call `POST /api/locations/live` with the Location Token and the browser-reported coordinates at an interval no greater than every 30 seconds while the page is open.
3. WHEN the Customer denies browser geolocation permission, THE consent page SHALL display a message indicating that location sharing was not activated and SHALL NOT attempt further position reports.
4. IF the browser does not support the Geolocation API, THEN THE consent page SHALL display a message indicating that live location sharing is unavailable on this device.

### Requirement 6: Persistent Storage

**User Story:** As an Admin, I want customer location data to persist across server restarts, so that map pins are still present when the server restarts or the admin re-opens the panel.

#### Acceptance Criteria

1. THE Store SHALL persist Customer Location Records in a `customer_locations` PostgreSQL table containing at minimum: `id`, `token_id`, `address`, `lat`, `lng`, `geocode_status`, `location_token`, `live_lat`, `live_lng`, `live_reported_at`, and `created_at` columns.
2. WHILE PostgreSQL is unavailable, THE Store SHALL read and write Customer Location Records as an array under the key `"customer_locations"` in `data/store.json`, using the same field names as the PostgreSQL schema.
3. THE Store SHALL enforce a foreign-key or application-level link from `customer_locations.token_id` to the `tokens` table so that deleting a token cascades to delete its associated Customer Location Record.
4. WHEN the Server starts, THE Server SHALL create the `customer_locations` table if it does not already exist, using the schema defined in `data/schema.sql` and mirrored in `docs/postgresql-schema.sql`.
