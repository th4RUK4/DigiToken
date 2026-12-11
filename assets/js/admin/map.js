/**
 * Admin map module — Leaflet/OpenStreetMap patient location tracker.
 * Provides initMap, loadLocationPins, renderPins, renderUnresolved,
 * buildPopup, handleLocationUpdatedEvent, and the "Add Location" / address
 * edit / share-live-link UI flows.
 */
import { ENDPOINTS, STORAGE_KEYS } from './constants.js';

let leafletMap = null;
const addressMarkers = new Map();   // locationId → L.Marker
const liveMarkers    = new Map();   // tokenId   → L.Marker
let locationRecords   = [];          // last-fetched Customer Location Records

/**
 * Returns the cached Customer Location Record with the given id, or null.
 * @param {string} id
 */
export function getLocationById(id) {
    return locationRecords.find(l => l.id === id) ?? null;
}

// ---------------------------------------------------------------------------
// Map initialisation
// ---------------------------------------------------------------------------

export function initMap() {
    if (leafletMap) return; // already initialised

    const container   = document.getElementById('map');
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
    try {
        const res = await fetch(ENDPOINTS.locations, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) return;
        const locations = await res.json();
        locationRecords = Array.isArray(locations) ? locations : [];
        renderPins(locationRecords);
        renderUnresolved(locationRecords);
        renderLocationList(locationRecords);
    } catch (err) {
        console.error('[map] loadLocationPins error', err);
    }
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

export function renderPins(locations) {
    if (!leafletMap) return;
    for (const loc of locations) {
        if (loc.geocodeStatus === 'ok' && loc.lat != null && loc.lng != null) {
            if (addressMarkers.has(loc.id)) {
                addressMarkers.get(loc.id).setLatLng([loc.lat, loc.lng]);
            } else {
                const marker = L.marker([loc.lat, loc.lng])
                    .bindPopup(buildPopup(loc))
                    .addTo(leafletMap);
                addressMarkers.set(loc.id, marker);
            }
        }
        if (loc.locationToken && loc.liveLat != null && loc.liveLng != null) {
            if (liveMarkers.has(loc.tokenId)) {
                liveMarkers.get(loc.tokenId).setLatLng([loc.liveLat, loc.liveLng]);
            } else {
                const liveIcon = L.divIcon({ className: 'live-pin', html: '📍' });
                const marker = L.marker([loc.liveLat, loc.liveLng], { icon: liveIcon })
                    .addTo(leafletMap);
                liveMarkers.set(loc.tokenId, marker);
            }
        }
    }
}

export function buildPopup(loc) {
    return `<strong>${escapeHtml(loc.tokenId)}</strong><br>${escapeHtml(loc.address)}<br>Status: ${escapeHtml(loc.queueStatus ?? '—')}`;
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
            `<div class="map-warn-item" data-id="${escapeHtml(l.id)}">
               <span>${escapeHtml(l.tokenId)}</span> — <span>${escapeHtml(l.address || '(no address)')}</span>
               <span class="badge badge-warn">${escapeHtml(l.geocodeStatus)}</span>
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

/**
 * Renders the per-record list below the map: each row shows the token ID,
 * address and geocode status, with "Share live link" and "Edit address"
 * buttons that carry data-action / data-id attributes handled by app.js.
 * @param {Array} locations - Customer Location Records.
 */
export function renderLocationList(locations) {
    const container = document.getElementById('map-locations');
    if (!container) return;
    if (!locations.length) {
        container.innerHTML = '<p style="margin:0;font-size:0.875rem;color:var(--md-sys-color-on-surface-variant);">No customer locations recorded yet. Use “+ Add Location” to create one.</p>';
        return;
    }
    container.innerHTML = locations.map(loc => {
        const id    = escapeHtml(loc.id);
        const label = escapeHtml(loc.tokenId);
        const addr  = escapeHtml(loc.address || '(no address)');
        const status = escapeHtml(loc.geocodeStatus ?? 'pending');
        return `<div class="card" style="display:flex;align-items:center;gap:10px;padding:10px 14px;" data-id="${id}">
            <div style="flex:1;min-width:0;">
                <strong>${label}</strong>
                <div style="font-size:0.8125rem;color:var(--md-sys-color-on-surface-variant);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${addr}</div>
            </div>
            <span class="badge badge-warn">${status}</span>
            <button type="button" class="btn btn-tonal" style="width:auto;min-height:34px;padding:4px 12px;font-size:0.8rem;"
                data-action="share" data-id="${id}" aria-label="Share live link for ${label}">Share live link</button>
            <button type="button" class="btn btn-outline" style="width:auto;min-height:34px;padding:4px 12px;font-size:0.8rem;"
                data-action="edit" data-id="${id}" aria-label="Edit address for ${label}">Edit address</button>
        </div>`;
    }).join('');
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// Pure helpers (no browser APIs — unit-testable under `node --test`)
// ---------------------------------------------------------------------------

export const MAX_ADDRESS_LENGTH = 500;

/**
 * Validates the "Add Location" form input.
 * @param {{ tokenId: string, address: string }} input
 * @returns {string|null} Error message, or null when valid.
 */
export function validateLocationInput({ tokenId, address }) {
    const id = typeof tokenId === 'string' ? tokenId.trim() : '';
    const addr = typeof address === 'string' ? address.trim() : '';
    if (!id) return 'Token ID is required.';
    if (!addr) return 'Address is required.';
    if (addr.length > MAX_ADDRESS_LENGTH) return 'Address must be 500 characters or fewer.';
    return null;
}

/**
 * Builds the JSON body for POST /api/locations.
 * @param {string} tokenId
 * @param {string} address
 */
export function buildLocationPayload(tokenId, address) {
    return { tokenId: tokenId.trim(), address: address.trim() };
}

/**
 * Builds the JSON body for PATCH /api/locations/:id.
 * @param {string} address
 */
export function buildAddressPatchPayload(address) {
    return { address: address.trim() };
}

/**
 * Resolves the shareable live-location URL from the live-token response.
 * The server returns `{ url }`; when only the raw token is present, the URL
 * is constructed from the provided base URL.
 * @param {{ url?: string, location_token?: string, token?: string }} json - Parsed response body.
 * @param {string} baseUrl - e.g. `window.location.origin`
 * @returns {string|null} The shareable URL, or null when it cannot be resolved.
 */
export function resolveShareUrl(json, baseUrl) {
    if (!json) return null;
    if (typeof json.url === 'string' && json.url.length > 0) return json.url;
    const token = json.location_token ?? json.token;
    if (typeof token === 'string' && token.length > 0 && baseUrl) {
        return `${baseUrl.replace(/\/+$/, '')}/track.html?token=${encodeURIComponent(token)}`;
    }
    return null;
}

// ---------------------------------------------------------------------------
// "Add Location" form flow  — POST /api/locations
// ---------------------------------------------------------------------------

/**
 * Handles submission of the "Add Location" bottom-sheet form.
 * Posts { tokenId, address } to POST /api/locations and refreshes the map.
 * @param {Event} event - The form submit event.
 */
export async function handleAddLocationSubmit(event) {
    event.preventDefault();
    const form    = event.currentTarget;
    const tokenId = form.querySelector('[name="tokenId"]')?.value ?? '';
    const address = form.querySelector('[name="address"]')?.value ?? '';
    const errorEl = form.querySelector('.form-error');

    const validationError = validateLocationInput({ tokenId, address });
    if (validationError) {
        if (errorEl) errorEl.textContent = validationError;
        return;
    }
    if (errorEl) errorEl.textContent = '';

    const adminToken = sessionStorage.getItem(STORAGE_KEYS.adminToken);
    try {
        const res = await fetch(ENDPOINTS.locations, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify(buildLocationPayload(tokenId, address))
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            if (errorEl) errorEl.textContent = err.error || `Server error (${res.status}).`;
            return;
        }
        form.reset();
        // close the sheet if one is open
        document.getElementById('sheet-add-location')?.classList.remove('open');
        // reload pins
        await loadLocationPins();
    } catch (err) {
        console.error('[map] handleAddLocationSubmit error', err);
        if (errorEl) errorEl.textContent = 'Network error. Please try again.';
    }
}

// ---------------------------------------------------------------------------
// Address edit flow  — PATCH /api/locations/:id
// ---------------------------------------------------------------------------

/**
 * Opens the "Edit Address" sheet and pre-fills it for the given location record.
 * @param {{ id: string, tokenId: string, address: string }} loc
 */
export function openEditAddressSheet(loc) {
    const sheet     = document.getElementById('sheet-edit-address');
    const idInput   = sheet?.querySelector('[name="locationId"]');
    const addrInput = sheet?.querySelector('[name="address"]');
    const errorEl   = sheet?.querySelector('.form-error');
    if (!sheet) return;
    if (idInput)   idInput.value   = loc.id;
    if (addrInput) addrInput.value = loc.address;
    if (errorEl)   errorEl.textContent = '';
    sheet.classList.add('open');
}

/**
 * Handles submission of the "Edit Address" bottom-sheet form.
 * Calls PATCH /api/locations/:id and refreshes the map.
 * @param {Event} event - The form submit event.
 */
export async function handleEditAddressSubmit(event) {
    event.preventDefault();
    const form       = event.currentTarget;
    const locationId = form.querySelector('[name="locationId"]')?.value?.trim();
    const address    = typeof form.querySelector('[name="address"]')?.value === 'string'
        ? form.querySelector('[name="address"]').value
        : '';
    const errorEl    = form.querySelector('.form-error');

    if (!locationId) {
        if (errorEl) errorEl.textContent = 'Missing location reference.';
        return;
    }
    const addressTrimmed = address.trim();
    if (!addressTrimmed) {
        if (errorEl) errorEl.textContent = 'Address is required.';
        return;
    }
    if (addressTrimmed.length > MAX_ADDRESS_LENGTH) {
        if (errorEl) errorEl.textContent = 'Address must be 500 characters or fewer.';
        return;
    }
    if (errorEl) errorEl.textContent = '';

    const adminToken = sessionStorage.getItem(STORAGE_KEYS.adminToken);
    try {
        const res = await fetch(ENDPOINTS.locationById(locationId), {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify(buildAddressPatchPayload(address))
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            if (errorEl) errorEl.textContent = err.error || `Server error (${res.status}).`;
            return;
        }
        form.reset();
        document.getElementById('sheet-edit-address')?.classList.remove('open');
        // Remove stale address marker so it gets recreated at the new geocoded position
        if (addressMarkers.has(locationId)) {
            addressMarkers.get(locationId).remove();
            addressMarkers.delete(locationId);
        }
        await loadLocationPins();
    } catch (err) {
        console.error('[map] handleEditAddressSubmit error', err);
        if (errorEl) errorEl.textContent = 'Network error. Please try again.';
    }
}

// ---------------------------------------------------------------------------
// "Share live link" button flow  — POST /api/locations/:id/live-token
// ---------------------------------------------------------------------------

/**
 * Requests a fresh live-location token for the given location record and
 * displays the returned shareable URL in the in-panel result area.
 * @param {string} locationId - The id of the Customer Location Record.
 */
export async function shareLiveLink(locationId) {
    const adminToken = sessionStorage.getItem(STORAGE_KEYS.adminToken);
    const resultEl   = document.getElementById('live-link-result');
    const urlEl      = document.getElementById('live-link-url');

    if (resultEl) resultEl.hidden = true;

    try {
        const res = await fetch(ENDPOINTS.locationLiveToken(locationId), {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            alert(err.error || `Could not generate share link (${res.status}).`);
            return;
        }
        const json = await res.json();
        const url  = resolveShareUrl(json, typeof window !== 'undefined' ? window.location.origin : '');
        if (!url) {
            alert('The server did not return a shareable URL.');
            return;
        }
        if (urlEl)    urlEl.textContent = url;
        if (resultEl) {
            resultEl.hidden = false;
            resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    } catch (err) {
        console.error('[map] shareLiveLink error', err);
        alert('Network error. Please try again.');
    }
}
