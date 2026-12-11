import { state, loadQueue } from './state.js';
import {
    switchAdminTab,
    closeSidebar,
    toggleSidebar,
    initAdminRoute,
    initSheets,
    openSheet,
    closeSheet,
    openConfirm
} from './navigation.js';
import { enableBrowserNotifications, initLiveNotifications } from './notifications.js';
import {
    initMap,
    loadLocationPins,
    getLocationById,
    handleAddLocationSubmit,
    openEditAddressSheet,
    handleEditAddressSubmit,
    shareLiveLink
} from './map.js';
import {
    callNextToken,
    clearTokenFilters,
    createToken,
    generateWalkIn,
    markServingNoShow,
    handleNoShow,
    markNoShow,
    renderTokens,
    setTokenFilter,
    simulateOnlineBooking,
    updateNextWalkInLabel,
    updateStatus
} from './queue.js';

Object.assign(window, {
    callNextToken,
    clearTokenFilters,
    closeSidebar,
    generateWalkIn,
    markServingNoShow,
    handleNoShow,
    markNoShow,
    setTokenFilter,
    simulateOnlineBooking,
    switchAdminTab,
    toggleSidebar,
    updateStatus
});

document.addEventListener('DOMContentLoaded', async () => {
    initAdminRoute();
    initSheets();

    document.querySelector('#ticket-search')?.addEventListener('input', renderTokens);
    const workCounter = document.querySelector('#work-counter');
    const services = document.querySelector('#counter-services');
    function refreshServices() {
        if (!workCounter || !services) return;
        services.value = state.counters.find(counter => counter.id === workCounter.valueAsNumber)?.services.join(', ') || '';
    }
    workCounter?.addEventListener('change', () => { refreshServices(); renderTokens(); });
    document.querySelector('#counter-settings')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (!workCounter || !services || !workCounter.reportValidity()) return;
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
    });
    await loadQueue();
    refreshServices();
    updateNextWalkInLabel();
    renderTokens();

    initLiveNotifications({
        enabled: location.protocol !== 'file:',
        onQueueUpdated({ tokens, counters, estimates }) {
            state.backendAvailable = true;
            state.tokens = tokens;
            state.counters = counters || state.counters;
            state.estimates = estimates || {};
            updateNextWalkInLabel();
            renderTokens();
        }
    });

    // Sidebar navigation clicks (lazy-init the map on first visit to the map view)
    document.querySelector('.sidebar-menu')?.addEventListener('click', event => {
        const button = event.target.closest('[data-view]');
        if (!button) return;
        switchAdminTab(button.dataset.view);
        if (button.dataset.view === 'map') {
            initMap();
            loadLocationPins();
        }
    });

    // Bottom mobile tab bar clicks
    document.querySelector('.bottom-tab-nav')?.addEventListener('click', event => {
        const button = event.target.closest('[data-view]');
        if (!button) return;
        switchAdminTab(button.dataset.view);
        if (button.dataset.view === 'map') {
            initMap();
            loadLocationPins();
        }
    });

    // Sidebar toggle & close
    document.getElementById('sidebarToggleMain')?.addEventListener('click', event => {
        event.stopPropagation();
        toggleSidebar();
    });
    document.getElementById('sidebarClose')?.addEventListener('click', event => {
        event.stopPropagation();
        closeSidebar();
    });
    document.getElementById('overlay')?.addEventListener('click', closeSidebar);

    // Search, service filter, and segmented status tabs
    document.getElementById('token-search')?.addEventListener('input', event => {
        setTokenFilter({ query: event.target.value });
    });
    document.getElementById('token-service-filter')?.addEventListener('change', event => {
        setTokenFilter({ service: event.target.value });
    });
    document.getElementById('token-filter-clear')?.addEventListener('click', clearTokenFilters);
    document.getElementById('token-status-tabs')?.addEventListener('click', event => {
        const tab = event.target.closest('[data-status]');
        if (!tab) return;
        setTokenFilter({ status: tab.dataset.status });
    });

    // Collapsible Quick Issue strip
    const quickToggle = document.getElementById('quick-issue-toggle');
    const quickPills = document.getElementById('quick-issue-pills');
    const quickLabel = document.getElementById('quick-issue-label');
    quickToggle?.addEventListener('click', () => {
        const open = quickPills?.classList.toggle('hidden') === false;
        quickToggle.setAttribute('aria-expanded', String(open));
        if (quickLabel) quickLabel.textContent = open ? 'Hide' : 'Show';
    });

    quickPills?.addEventListener('click', async event => {
        const btn = event.target.closest('[data-quick-service]');
        if (!btn) return;
        await generateWalkIn(btn.dataset.quickService);
    });

    // Bottom Sheet: Issue New Token
    const openNewTokenSheet = () => openSheet('sheet-add-token');
    document.getElementById('fab-add-token')?.addEventListener('click', openNewTokenSheet);
    document.getElementById('btn-history-new-token')?.addEventListener('click', openNewTokenSheet);

    document.getElementById('form-add-token')?.addEventListener('submit', async event => {
        event.preventDefault();
        const service = document.getElementById('sheet-token-service')?.value || 'General Enquiry';
        const type = document.getElementById('sheet-token-type')?.value || 'walkin';
        const channel = document.getElementById('sheet-token-channel')?.value || 'browser';

        await createToken(type, service, channel);
        closeSheet('sheet-add-token');
    });

    // Patient Map: "Add Location" flow
    const tokenDatalist = document.getElementById('active-token-ids');
    const syncTokenDatalist = () => {
        if (!tokenDatalist) return;
        tokenDatalist.innerHTML = state.tokens
            .map(t => `<option value="${t.id}"></option>`)
            .join('');
    };
    syncTokenDatalist();

    document.getElementById('btn-add-location')?.addEventListener('click', () => {
        syncTokenDatalist();
        openSheet('sheet-add-location');
    });

    document.getElementById('form-add-location')?.addEventListener('submit', handleAddLocationSubmit);

    // Patient Map: address edit flow
    document.getElementById('form-edit-address')?.addEventListener('submit', handleEditAddressSubmit);

    // Patient Map: per-record row actions (Share live link / Edit address)
    document.getElementById('map-locations')?.addEventListener('click', event => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        const { action, id } = button.dataset;
        if (action === 'share') {
            shareLiveLink(id);
        } else if (action === 'edit') {
            const loc = getLocationById(id);
            if (loc) openEditAddressSheet(loc);
        }
    });

    // Patient Map: copy the shareable live link
    document.getElementById('btn-copy-live-link')?.addEventListener('click', async () => {
        const url = document.getElementById('live-link-url')?.textContent || '';
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            const btn = document.getElementById('btn-copy-live-link');
            const original = btn.textContent;
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = original; }, 2000);
        } catch {
            window.prompt('Copy this link:', url);
        }
    });

    // Token List Row Actions (Serve, Complete, No-Show)
    document.getElementById('token-list')?.addEventListener('click', event => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        const { action, tokenId } = button.dataset;
        if (action === 'check-in') {
            fetch(`/api/tokens/${encodeURIComponent(tokenId)}/check-in`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionStorage.getItem('digitoken_admin_token')}` }
            }).then(response => {
                if (!response.ok) throw new Error('Check-in failed. Verify staff sign-in and ticket status.');
                return loadQueue();
            }).then(renderTokens).catch(error => alert(error.message));
        } else if (action === 'serve') {
            updateStatus(tokenId, 'serving');
        } else if (action === 'complete') {
            updateStatus(tokenId, 'completed');
        } else if (action === 'noshow') {
            openConfirm({
                title: `Mark ${tokenId} as no-show?`,
                text: `Token ${tokenId} will be removed from the active queue.`,
                cta: 'Mark no-show',
                onOk: () => updateStatus(tokenId, 'no-show')
            });
        }
    });

    // Settings: Counter Configuration
    const counterInput = document.getElementById('setting-counter-name');
    const avgInput = document.getElementById('setting-avg-minutes');
    if (counterInput) {
        counterInput.value = localStorage.getItem('setting_counter_name') || 'Counter 01';
    }
    if (avgInput) {
        avgInput.value = localStorage.getItem('setting_avg_minutes') || '5';
    }
    document.getElementById('counter-settings-form')?.addEventListener('submit', event => {
        event.preventDefault();
        const counterVal = counterInput?.value?.trim() || 'Counter 01';
        const avgVal = Math.max(1, Number(avgInput?.value) || 5);
        localStorage.setItem('setting_counter_name', counterVal);
        localStorage.setItem('setting_avg_minutes', String(avgVal));
        renderTokens();
    });

    // Settings: Notifications & Switches
    document.getElementById('enable-browser-notifications')?.addEventListener('click', enableBrowserNotifications);

    const emailToggle = document.getElementById('toggle-email-system');
    const whatsappToggle = document.getElementById('toggle-whatsapp-system');
    if (emailToggle) {
        const savedEmail = localStorage.getItem('setting_email_system');
        if (savedEmail !== null) emailToggle.checked = savedEmail === 'true';
        emailToggle.addEventListener('change', () => {
            localStorage.setItem('setting_email_system', emailToggle.checked);
        });
    }
    if (whatsappToggle) {
        const savedWa = localStorage.getItem('setting_whatsapp_system');
        if (savedWa !== null) whatsappToggle.checked = savedWa === 'true';
        whatsappToggle.addEventListener('change', () => {
            localStorage.setItem('setting_whatsapp_system', whatsappToggle.checked);
        });
    }

    // Settings: Logout Confirmation Sheet
    document.getElementById('btn-admin-logout')?.addEventListener('click', () => {
        openConfirm({
            title: 'Log out of Admin Panel?',
            text: 'Your current admin session will end and you will return to the home screen.',
            cta: 'Log out',
            onOk: () => {
                sessionStorage.removeItem('digitoken_admin_token');
                window.location.href = 'index.html';
            }
        });
    });
});
