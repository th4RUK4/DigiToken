import { state, loadQueue } from './state.js';
import { switchAdminTab } from './navigation.js';
import { enableBrowserNotifications, initLiveNotifications } from './notifications.js';
import {
    callNextToken,
    generateWalkIn,
    renderTokens,
    simulateOnlineBooking,
    updateNextWalkInLabel,
    updateStatus
} from './queue.js';

Object.assign(window, {
    callNextToken,
    generateWalkIn,
    simulateOnlineBooking,
    switchAdminTab,
    updateStatus
});

document.addEventListener('DOMContentLoaded', async () => {
    document.querySelector('#ticket-search').oninput = renderTokens;
    await loadQueue();
    updateNextWalkInLabel();
    renderTokens();
    initLiveNotifications({
        enabled: location.protocol !== 'file:',
        onQueueUpdated(tokens) {
            state.backendAvailable = true;
            state.tokens = tokens;
            renderTokens();
        }
    });
    document.getElementById('enable-browser-notifications')?.addEventListener('click', enableBrowserNotifications);
    document.querySelector('.bottom-nav')?.addEventListener('click', event => {
        const button = event.target.closest('[data-view]');
        if (!button) return;
        switchAdminTab(button.dataset.view, button);
    });
    document.getElementById('token-list')?.addEventListener('click', async event => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        if (button.dataset.action === 'check-in') {
            try {
                const response = await fetch('/api/tokens/' + button.dataset.tokenId + '/check-in', {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + sessionStorage.getItem('digitoken_admin_token') }
                });
                if (!response.ok) alert('Check-in failed. Verify staff sign-in and ticket status.');
            } catch { alert('Check-in unavailable. Try again.'); }
            return;
        }
        updateStatus(button.dataset.tokenId, button.dataset.action === 'serve' ? 'serving' : 'completed');
    });
});
