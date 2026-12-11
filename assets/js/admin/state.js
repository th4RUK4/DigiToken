import { ENDPOINTS } from './constants.js';

export const state = {
    tokens: [],
    counters: [{ id: 1, services: ['*'] }],
    estimates: {},
    nextWalkIn: 1,
    nextOnline: 1,
    backendAvailable: false,
    isLoading: false
};

export async function loadQueue() {
    if (state.isLoading) return;
    state.isLoading = true;

    try {
        const res = await fetch(ENDPOINTS.queue);
        if (!res.ok) throw new Error(`Queue fetch failed: ${res.status}`);
        const data = await res.json();
        state.tokens = Array.isArray(data) ? data : (data.tokens || []);
        state.counters = data.counters || [{ id: 1, services: ['*'] }];
        state.estimates = data.estimates || {};
        state.backendAvailable = true;
    } catch (err) {
        console.warn('[state] loadQueue error:', err.message);
        if (location.protocol !== 'file:') state.tokens = [];
        state.backendAvailable = false;
    } finally {
        state.isLoading = false;
    }
}
