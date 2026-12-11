/**
 * Unit tests for the pure helpers of the Patient Map UI flows.
 * Run with `node --test` (files under assets/js/admin are ES modules).
 *
 * Validates: Requirements 2.1, 2.2, 4.1
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    MAX_ADDRESS_LENGTH,
    validateLocationInput,
    buildLocationPayload,
    buildAddressPatchPayload,
    resolveShareUrl,
    buildPopup,
    renderUnresolved
} from './map.js';
import { ENDPOINTS } from './constants.js';

// ---------------------------------------------------------------------------
// Requirement 2.1 — Add Location form input validation & payload
// ---------------------------------------------------------------------------

test('validateLocationInput accepts a well-formed location', () => {
    assert.equal(
        validateLocationInput({ tokenId: 'W-001', address: '12 Jalan Bukit, 43000 Kajang' }),
        null
    );
});

test('validateLocationInput trims whitespace before validating', () => {
    assert.equal(
        validateLocationInput({ tokenId: '  W-001  ', address: '  Some address ' }),
        null
    );
    assert.equal(validateLocationInput({ tokenId: '   ', address: 'Some address' }), 'Token ID is required.');
});

test('validateLocationInput rejects a missing token ID', () => {
    assert.equal(
        validateLocationInput({ tokenId: '', address: 'Some address' }),
        'Token ID is required.'
    );
});

test('validateLocationInput rejects an empty address', () => {
    assert.equal(
        validateLocationInput({ tokenId: 'W-001', address: '' }),
        'Address is required.'
    );
});

test('validateLocationInput rejects addresses longer than 500 characters', () => {
    const tooLong = 'a'.repeat(MAX_ADDRESS_LENGTH + 1);
    assert.equal(
        validateLocationInput({ tokenId: 'W-001', address: tooLong }),
        'Address must be 500 characters or fewer.'
    );
    // exactly 500 is allowed
    assert.equal(
        validateLocationInput({ tokenId: 'W-001', address: 'a'.repeat(MAX_ADDRESS_LENGTH) }),
        null
    );
});

test('buildLocationPayload produces the POST /api/locations body', () => {
    assert.deepEqual(
        buildLocationPayload('  W-001 ', ' 12 Jalan Bukit '),
        { tokenId: 'W-001', address: '12 Jalan Bukit' }
    );
});

test('ENDPOINTS carries the locations API paths', () => {
    assert.equal(ENDPOINTS.locations, '/api/locations');
    assert.equal(ENDPOINTS.locationLive, '/api/locations/live');
    assert.equal(ENDPOINTS.locationById('abc/123'), '/api/locations/abc%2F123');
    assert.equal(ENDPOINTS.locationLiveToken('abc/123'), '/api/locations/abc%2F123/live-token');
});

// ---------------------------------------------------------------------------
// Requirement 2.2 — address edit payload clears previous geocode
// ---------------------------------------------------------------------------

test('buildAddressPatchPayload sends only the trimmed address', () => {
    assert.deepEqual(buildAddressPatchPayload('  New address 1 '), { address: 'New address 1' });
});

// ---------------------------------------------------------------------------
// Requirement 4.1 — shareable URL resolution from the live-token response
// ---------------------------------------------------------------------------

test('resolveShareUrl prefers the server-provided url', () => {
    assert.equal(
        resolveShareUrl({ url: 'https://example.com/track.html?token=deadbeef' }, 'https://other.example'),
        'https://example.com/track.html?token=deadbeef'
    );
});

test('resolveShareUrl builds the track URL from a bare location token', () => {
    assert.equal(
        resolveShareUrl({ location_token: 'deadbeef' }, 'https://example.com'),
        'https://example.com/track.html?token=deadbeef'
    );
    assert.equal(
        resolveShareUrl({ token: 'cafe' }, 'https://example.com/'),
        'https://example.com/track.html?token=cafe'
    );
});

test('resolveShareUrl URL-encodes the token', () => {
    assert.equal(
        resolveShareUrl({ token: 'a b/c' }, 'https://example.com'),
        'https://example.com/track.html?token=a%20b%2Fc'
    );
});

test('resolveShareUrl returns null when nothing usable is present', () => {
    assert.equal(resolveShareUrl(null, 'https://example.com'), null);
    assert.equal(resolveShareUrl({}, 'https://example.com'), null);
    assert.equal(resolveShareUrl({ url: '' }, 'https://example.com'), null);
});

// ---------------------------------------------------------------------------
// Requirement 3.2 — popup field completeness (address / token / status)
// ---------------------------------------------------------------------------

test('buildPopup contains the token ID, address, and queue status', () => {
    const html = buildPopup({ tokenId: 'W-007', address: '1 Medan Putra', queueStatus: 'waiting' });
    assert.ok(html.includes('W-007'));
    assert.ok(html.includes('1 Medan Putra'));
    assert.ok(html.includes('Status: waiting'));
});

test('buildPopup escapes HTML in fields', () => {
    const html = buildPopup({ tokenId: '<b>W-1</b>', address: '<script>x</script>', queueStatus: null });
    assert.ok(!html.includes('<b>W-1</b>'));
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('Status: —'));
});

// ---------------------------------------------------------------------------
// Requirement 3.3 — unresolved records appear in the sidebar list
// ---------------------------------------------------------------------------

test('renderUnresolved reports failed and error records only', () => {
    const locations = [
        { id: '1', tokenId: 'W-001', address: 'ok addr', geocodeStatus: 'ok' },
        { id: '2', tokenId: 'W-002', address: 'bad addr', geocodeStatus: 'failed' },
        { id: '3', tokenId: 'W-003', address: 'worse addr', geocodeStatus: 'error' },
        { id: '4', tokenId: 'W-004', address: 'pending addr', geocodeStatus: 'pending' }
    ];

    // Minimal DOM stub: renderUnresolved writes innerHTML of #map-unresolved.
    const container = { innerHTML: '' };
    const realGetElementById = globalThis.document?.getElementById;
    Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: { getElementById: (id) => (id === 'map-unresolved' ? container : null) }
    });

    try {
        renderUnresolved(locations);
        assert.ok(container.innerHTML.includes('W-002'));
        assert.ok(container.innerHTML.includes('W-003'));
        assert.ok(!container.innerHTML.includes('W-001'));
        assert.ok(!container.innerHTML.includes('W-004'));
        assert.ok(container.innerHTML.includes('failed'));
        assert.ok(container.innerHTML.includes('error'));

        // No unresolved records → the list is cleared
        renderUnresolved([locations[0]]);
        assert.equal(container.innerHTML, '');
    } finally {
        if (realGetElementById !== undefined || true) {
            delete globalThis.document;
        }
    }
});
