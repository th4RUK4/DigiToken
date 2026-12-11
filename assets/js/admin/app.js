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
    const workCounter = document.querySelector('#work-counter');
    const services = document.querySelector('#counter-services');
    function refreshServices() {
        services.value = state.counters.find(counter => counter.id === workCounter.valueAsNumber)?.services.join(', ') || '';
    }
    workCounter.onchange = () => { refreshServices(); renderTokens(); };
    document.querySelector('#counter-settings').onsubmit = async event => {
        event.preventDefault();
        if (!workCounter.reportValidity()) return;
        try {
            const response = await fetch('/api/counters/' + workCounter.value + '/services', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('digitoken_admin_token') },
                body: JSON.stringify({ services: services.value.split(',').map(value => value.trim()).filter(Boolean) })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            state.counters = data.counters;
            refreshServices();
            renderTokens();
            alert('Counter services saved.');
        } catch (error) { alert(error.message); }
    };
    await loadQueue();
    refreshServices();
    updateNextWalkInLabel();
    renderTokens();
    initLiveNotifications({
        enabled: location.protocol !== 'file:',
        onQueueUpdated({ tokens, counters }) {
            state.backendAvailable = true;
            state.tokens = tokens;
            state.counters = counters;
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
