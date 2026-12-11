// Centralized API endpoint and storage key constants
export const API_BASE = '';
export const ENDPOINTS = {
    queue:  '/api/queue',
    tokens: '/api/tokens',
    tokenStatus: (id) => `/api/tokens/${id}/status`,
    events: '/api/events',
    locations: '/api/locations',
    locationById: (id) => `/api/locations/${encodeURIComponent(id)}`,
    locationLive: '/api/locations/live',
    locationLiveToken: (id) => `/api/locations/${encodeURIComponent(id)}/live-token`,
};
export const STORAGE_KEYS = {
    adminToken: 'digitoken_admin_token',
    emailSystem: 'setting_email_system',
    whatsappSystem: 'setting_whatsapp_system',
    theme: 'theme',
};
