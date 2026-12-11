import { state, loadQueue } from './state.js';

export const AVG_SERVICE_MINUTES = 5;

export const filterState = {
    query: '',
    service: 'all',
    status: 'all'
};

export function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getConfiguredAvgMinutes() {
    if (typeof localStorage === 'undefined') return AVG_SERVICE_MINUTES;
    const val = Number(localStorage.getItem('setting_avg_minutes'));
    return Number.isFinite(val) && val > 0 ? val : AVG_SERVICE_MINUTES;
}

function getConfiguredCounter() {
    if (typeof localStorage === 'undefined') return 'Counter 01';
    return localStorage.getItem('setting_counter_name')?.trim() || 'Counter 01';
}

export function setTokenFilter(partial) {
    Object.assign(filterState, partial);
    renderTokens();
}

export function clearTokenFilters() {
    filterState.query = '';
    filterState.service = 'all';
    filterState.status = 'all';

    const searchInput = document.getElementById('token-search');
    const serviceSelect = document.getElementById('token-service-filter');
    if (searchInput) searchInput.value = '';
    if (serviceSelect) serviceSelect.value = 'all';

    renderTokens();
}

export function tokenMarkup(token) {
    const isOnline = token.type === 'online';
    const badgeClass = isOnline ? 'badge-online' : 'badge-walkin';
    const typeLabel = isOnline ? 'Pre-Booked' : 'Walk-In';

    const safeId = escapeHtml(token.id);
    const safeService = escapeHtml(token.service);
    const safeTime = escapeHtml(token.time || 'Today');
    const safeAppointment = escapeHtml(token.appointment?.replace('T', ' ') || '');
    const safeStatus = token.status
        ? escapeHtml(token.checkedInAt && token.status === 'scheduled'
            ? 'Arrived'
            : token.status.charAt(0).toUpperCase() + token.status.slice(1))
        : '';

    const isServing = token.status === 'serving';
    const isDone = token.status === 'completed';
    const canServe = token.status === 'waiting' && acceptsService(token);
    const canComplete = isServing && (token.counter || 1) === workingCounter();
    const checkInAction = token.status === 'scheduled' && !token.checkedInAt
        ? `<button type="button" data-action="check-in" data-token-id="${safeId}" class="btn btn-tonal" style="width: auto; min-height: 36px; padding: 4px 16px; font-size: 0.8rem;">Check in</button>`
        : '';

    const circleBtn = canComplete
        ? `<button type="button" data-action="complete" data-token-id="${safeId}" class="row-circle-check is-active" aria-label="Mark ${safeId} completed" title="Complete token">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
           </button>`
        : canServe
            ? `<button type="button" data-action="serve" data-token-id="${safeId}" class="row-circle-check" aria-label="Call ${safeId} to counter" title="Call to counter"></button>`
            : '';

    const primaryAction = checkInAction || (canServe
        ? `<button type="button" data-action="serve" data-token-id="${safeId}" class="btn btn-tonal" style="width: auto; min-height: 36px; padding: 4px 16px; font-size: 0.8rem;">Serve</button>`
        : canComplete
            ? `<button type="button" data-action="complete" data-token-id="${safeId}" class="btn btn-primary" style="width: auto; min-height: 36px; padding: 4px 16px; font-size: 0.8rem;">Done</button>`
            : '');

    const noshowBtn = token.status === 'serving' && canComplete
        ? `<button type="button" data-action="noshow" data-token-id="${safeId}" class="row-icon-btn danger" aria-label="Mark ${safeId} no-show" title="No-Show">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18"></path>
                    <path d="M6 6l12 12"></path>
                </svg>
           </button>`
        : '';

    const statusBadgeClass = isServing
        ? 'badge-status-serving'
        : isDone
            ? 'badge-status-completed'
            : token.status === 'scheduled'
                ? 'badge-status-scheduled'
                : 'badge-status-waiting';

    return `<li class="token-list-item ${isDone ? 'is-completed' : ''}">
        ${circleBtn}
        <div class="row-body">
            <div class="row-head">
                <span class="row-id">${safeId}</span>
                <span class="badge ${badgeClass}">${typeLabel}</span>
                <span class="badge ${statusBadgeClass}">${safeStatus}</span>
            </div>
            <p class="row-meta" style="margin-bottom: 0;">${safeService} · ${safeAppointment || safeTime}</p>
        </div>
        <div class="row-actions">
            ${primaryAction}
            ${noshowBtn}
        </div>
    </li>`;
}

function emptyCardMarkup({ title, text, ctaLabel, ctaAction }) {
    const btn = ctaLabel
        ? `<div class="empty-actions"><button type="button" class="btn btn-primary" onclick="${ctaAction}">${escapeHtml(ctaLabel)}</button></div>`
        : '';
    return `<div class="empty-card">
        <div class="empty-icon-circle" aria-hidden="true">
            <img src="assets/img/logo.png" alt="" style="width: 40px; height: 40px; object-fit: contain;">
        </div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(text)}</p>
        ${btn}
    </div>`;
}

function workingCounter() {
    if (typeof document === 'undefined') return 1;
    return document.querySelector('#work-counter')?.valueAsNumber || 1;
}

function acceptsService(ticket) {
    const services = state.counters.find(counter => counter.id === workingCounter())?.services || [];
    return services.includes('*') || services.includes(ticket.service);
}

export function renderTokens() {
    const listEl = document.getElementById('token-list');
    const countEl = document.getElementById('queue-count');

    const activeTokens = state.tokens.filter(
        token => !['completed', 'cancelled', 'no-show'].includes(token.status)
    );
    const waitingAll = activeTokens.filter(t => t.status === 'waiting');
    const servingAll = activeTokens.filter(t => t.status === 'serving');

    if (countEl) countEl.innerText = waitingAll.length;

    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };
    setText('tab-count-all', activeTokens.length);
    setText('tab-count-waiting', waitingAll.length);
    setText('tab-count-serving', servingAll.length);

    document.querySelectorAll('#token-status-tabs .seg-tab').forEach(tab => {
        const isSel = tab.dataset.status === filterState.status;
        tab.classList.toggle('active', isSel);
        tab.setAttribute('aria-selected', isSel ? 'true' : 'false');
    });

    const searchValue = filterState.query || document.getElementById('ticket-search')?.value || '';
    const isFiltered = Boolean(searchValue.trim()) || filterState.service !== 'all';
    const clearBtn = document.getElementById('token-filter-clear');
    if (clearBtn) {
        clearBtn.classList.toggle('hidden', !isFiltered && filterState.status === 'all');
    }

    if (listEl) {
        const q = searchValue.trim().toLowerCase();
        const visible = activeTokens.filter(t => {
            const matchesStatus = filterState.status === 'all' || t.status === filterState.status;
            const matchesService = filterState.service === 'all' || t.service === filterState.service;
            const matchesQuery = !q ||
                (t.id && t.id.toLowerCase().includes(q)) ||
                (t.service && t.service.toLowerCase().includes(q)) ||
                (t.appointment && t.appointment.toLowerCase().includes(q));
            return matchesStatus && matchesService && matchesQuery;
        });

        const servingVisible = visible.filter(t => t.status === 'serving');
        const waitingVisible = visible.filter(t => t.status === 'waiting');
        const scheduledVisible = visible.filter(t => t.status === 'scheduled');

        if (activeTokens.length === 0) {
            listEl.innerHTML = emptyCardMarkup({
                title: 'No active tokens',
                text: 'Issue a walk-in token or wait for an online booking to appear here.',
                ctaLabel: 'Issue walk-in token',
                ctaAction: 'generateWalkIn()'
            });
        } else if (visible.length === 0) {
            listEl.innerHTML = isFiltered
                ? emptyCardMarkup({
                    title: 'No matches',
                    text: 'Nothing fits your search or service filter.',
                    ctaLabel: 'Clear filters',
                    ctaAction: 'clearTokenFilters()'
                })
                : emptyCardMarkup({
                    title: filterState.status === 'serving' ? 'No token at counter' : 'Queue is clear',
                    text: filterState.status === 'serving'
                        ? 'Call the next waiting customer to begin serving.'
                        : 'All waiting customers are already being served.',
                    ctaLabel: 'Show all active',
                    ctaAction: "setTokenFilter({ status: 'all' })"
                });
        } else {
            let html = '';
            if (filterState.status !== 'waiting' && servingVisible.length > 0) {
                html += `<section>
                    <h2 class="token-section-title">Now Serving <span class="token-section-count">(${servingVisible.length})</span></h2>
                    <ul class="token-row-list">${servingVisible.map(tokenMarkup).join('')}</ul>
                </section>`;
            }
            if (filterState.status !== 'serving' && waitingVisible.length > 0) {
                html += `<section>
                    <h2 class="token-section-title">Waiting Queue <span class="token-section-count">(${waitingVisible.length})</span></h2>
                    <ul class="token-row-list">${waitingVisible.map(tokenMarkup).join('')}</ul>
                </section>`;
            }
            if (scheduledVisible.length > 0) {
                html += `<section>
                    <h2 class="token-section-title">Scheduled Appointments <span class="token-section-count">(${scheduledVisible.length})</span></h2>
                    <ul class="token-row-list">${scheduledVisible.map(tokenMarkup).join('')}</ul>
                </section>`;
            }
            listEl.innerHTML = html;
        }
    }

    updateDashboardSummary();
    updateQueuePreview();
    updateAnalytics();
    updateHistoryList();
    updateDashboardNowServing();
}

export async function generateWalkIn(serviceName = 'General Enquiry') {
    const token = await createToken('walkin', serviceName, 'browser');
    return token;
}

export async function simulateOnlineBooking() {
    await createToken('online', 'Banking', 'browser');
}

export async function updateStatus(id, newStatus) {
    if (!id) {
        const serving = state.tokens.find(item => item.status === 'serving');
        if (!serving) return;
        id = serving.id;
    }

    if (!state.backendAvailable && location.protocol !== 'file:') {
        alert('The queue is unavailable. Please try again.');
        return;
    }
    if (state.backendAvailable) {
        const tokenHeader = sessionStorage.getItem('digitoken_admin_token');
        const response = await fetch(`/api/tokens/${encodeURIComponent(id)}/status`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                ...(tokenHeader ? { Authorization: `Bearer ${tokenHeader}` } : {})
            },
            body: JSON.stringify({ status: newStatus, counter: workingCounter(), channel: 'browser' })
        });
        if (!response.ok) {
            const err = await response.json().catch(() => ({}));
            alert(err.error || 'Unable to update this token.');
            return;
        }
        await loadQueue();
        renderTokens();
        return;
    }

    const token = state.tokens.find(item => item.id === id);
    if (!token) return;
    if (newStatus === 'serving') {
        state.tokens.forEach(item => {
            if (item.status === 'serving') item.status = 'completed';
        });
        token.counter = getConfiguredCounter();
    }
    token.status = newStatus;
    renderTokens();
}

export function markServingNoShow() {
    const serving = state.tokens.find(token => token.status === 'serving');
    if (serving) {
        return updateStatus(serving.id, 'no-show');
    }
    alert('No token is currently serving.');
}

export const handleNoShow = markServingNoShow;
export const markNoShow = markServingNoShow;

export async function callNextToken() {
    if (state.backendAvailable && location.protocol !== 'file:') {
        try {
            const response = await fetch('/api/counters/' + workingCounter() + '/next', {
                method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('digitoken_admin_token') }
            });
            if (!response.ok) throw new Error((await response.json()).error);
            await loadQueue();
            renderTokens();
        } catch (error) { alert(error.message); }
        return;
    }
    const nextToken = state.tokens.find(token => token.status === 'waiting');
    if (nextToken) return updateStatus(nextToken.id, 'serving');
    alert('No tokens waiting in queue.');
}

export function updateNextWalkInLabel() {
    const waitingWalkIns = state.tokens.filter(t => t.id?.startsWith('W-'));
    let maxNum = state.nextWalkIn - 1;
    waitingWalkIns.forEach(t => {
        const parsed = parseInt(String(t.id).replace('W-', ''), 10);
        if (Number.isFinite(parsed) && parsed > maxNum) maxNum = parsed;
    });
    state.nextWalkIn = Math.max(state.nextWalkIn, maxNum + 1);

    const element = document.getElementById('next-walkin');
    if (element) element.innerText = `W-${String(state.nextWalkIn).padStart(3, '0')}`;
}

export async function createToken(type, service, channel = 'browser') {
    if (!state.backendAvailable && location.protocol !== 'file:') {
        alert('The queue is unavailable. Please try again.');
        return;
    }
    if (state.backendAvailable) {
        const response = await fetch('/api/tokens', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, service, channel })
        });
        if (!response.ok) return null;
        const token = await response.json();
        if (!state.tokens.some(t => t.id === token.id)) {
            state.tokens.push(token);
        }
        if (type === 'walkin') state.nextWalkIn++;
        if (type === 'online') state.nextOnline++;
        updateNextWalkInLabel();
        renderTokens();
        return token;
    }

    const sequence = type === 'walkin' ? state.nextWalkIn++ : state.nextOnline++;
    const token = {
        id: `${type === 'walkin' ? 'W' : 'A'}-${String(sequence).padStart(3, '0')}`,
        type,
        status: 'waiting',
        service,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    state.tokens.push(token);
    updateNextWalkInLabel();
    renderTokens();
    return token;
}

function updateDashboardSummary() {
    const total = state.tokens.length;
    const completed = state.tokens.filter(t => t.status === 'completed').length;
    const waitingList = state.tokens.filter(t => t.status === 'waiting');
    const serving = state.tokens.find(t => t.status === 'serving');
    const servingCount = serving ? 1 : 0;
    const pct = total ? Math.round((completed / total) * 100) : 0;
    const avgMin = getConfiguredAvgMinutes();
    const counter = getConfiguredCounter();

    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };

    setVal('dash-total', total);
    setVal('dash-completed', completed);
    setVal('dash-waiting', waitingList.length);
    setVal('dash-serving', servingCount);

    setVal('dash-pct', `${pct}% completed`);
    setVal('dash-progress-text', `${completed} of ${total} tokens served, ${waitingList.length} waiting.`);
    const bar = document.getElementById('dash-progress-bar');
    const progressEl = document.getElementById('dash-progressbar');
    if (bar) bar.style.width = `${pct}%`;
    if (progressEl) progressEl.setAttribute('aria-valuenow', String(pct));

    setVal('now-serving-token', serving ? serving.id : '--');
    setVal('now-serving-counter-label', (serving && serving.counter) ? serving.counter : counter);
    setVal('dash-next-token', waitingList[0] ? waitingList[0].id : '--');
    setVal('dash-est-wait', `${waitingList.length * avgMin} min`);
    setVal('headerCounterLabel', `${counter} • Live Queue`);
}

function updateQueuePreview() {
    const previewEl = document.getElementById('queue-preview-list');
    if (!previewEl) return;

    const avgMin = getConfiguredAvgMinutes();
    const waiting = state.tokens.filter(t => t.status === 'waiting' && acceptsService(t));
    if (waiting.length === 0) {
        previewEl.innerHTML = `<p style="font-size: 0.875rem; color: var(--text-muted); margin: 0;">No tokens waiting in queue.</p>`;
        return;
    }

    previewEl.innerHTML = waiting.slice(0, 3).map((token, idx) => `
        <li class="token-list-item">
            <div class="row-body">
                <div class="row-head">
                    <span class="row-id">${escapeHtml(token.id)}</span>
                    <span class="badge ${token.type === 'online' ? 'badge-online' : 'badge-walkin'}">${token.type === 'online' ? 'Pre-Booked' : 'Walk-In'}</span>
                </div>
                <p class="row-meta" style="margin-bottom: 0;">${escapeHtml(token.service)}</p>
            </div>
            <span style="color: var(--primary-color); font-weight: 600; font-size: 0.85rem;">${formatEstimate(state.estimates[token.id], idx, avgMin)}</span>
        </li>`).join('');
}

function updateAnalytics() {
    const counts = { total: state.tokens.length, serving: 0, waiting: 0, completed: 0, 'no-show': 0, cancelled: 0 };
    state.tokens.forEach(t => {
        if (counts[t.status] !== undefined) counts[t.status]++;
    });

    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };

    setVal('analytics-total', counts.total);
    setVal('analytics-serving', counts.serving);
    setVal('analytics-waiting', counts.waiting);
    setVal('analytics-completed', counts.completed);

    const chartEl = document.getElementById('analytics-chart');
    if (!chartEl) return;

    const labels = [
        { name: 'Serving', count: counts.serving, color: 'var(--md-sys-color-primary)' },
        { name: 'Waiting', count: counts.waiting, color: 'var(--md-sys-color-tertiary)' },
        { name: 'Completed', count: counts.completed, color: 'var(--md-sys-color-secondary)' },
        { name: 'No-Show', count: counts['no-show'] + counts.cancelled, color: 'var(--md-sys-color-error)' }
    ];

    const maxCount = Math.max(...labels.map(l => l.count), 1);

    chartEl.innerHTML = labels.map(item => {
        const heightPct = Math.max(Math.round((item.count / maxCount) * 100), 10);
        return `<div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; gap: 6px;">
            <span style="font-size: 0.8rem; font-weight: 700; color: var(--text-main);">${item.count}</span>
            <div style="height: ${heightPct}%; width: 100%; max-width: 40px; background: ${item.color}; border-radius: 8px 8px 0 0; transition: height 0.35s ease;"></div>
            <span style="font-size: 0.75rem; color: var(--text-muted);">${item.name}</span>
        </div>`;
    }).join('');
}

function updateDashboardNowServing() {
    const waiting = state.tokens.filter(ticket => ticket.status === 'waiting' && acceptsService(ticket));
    const preview = document.querySelector('#queue-preview');
    if (preview) {
        preview.textContent = waiting.length ? '' : 'No tickets waiting';
        for (const ticket of waiting.slice(0, 3)) {
            const row = document.createElement('div');
            row.className = 'token-list-item';
            row.textContent = ticket.id + ' · ' + ticket.service;
            preview.append(row);
        }
    }
    const counterLabel = document.querySelector('#counter-label');
    if (counterLabel) counterLabel.textContent = 'Counter ' + workingCounter();
    const serving = state.tokens.find(token => token.status === 'serving' && (token.counter || 1) === workingCounter());
    const element = document.getElementById('now-serving-token');
    const button = document.querySelector('#no-show');
    if (button) {
        button.disabled = !serving;
        button.textContent = serving ? 'Mark ' + serving.id + ' as no-show' : 'No show';
        button.onclick = serving ? () => updateStatus(serving.id, 'no-show') : null;
    }
    if (element) element.innerText = serving ? serving.id : '--';
}

function formatEstimate(estimate, index, avgMin) {
    if (Array.isArray(estimate) && estimate.length === 2) {
        return `~${estimate[0]}-${estimate[1]}m`;
    }
    return `~${(index + 1) * avgMin}m`;
}

function updateHistoryList() {
    const historyEl = document.getElementById('history-list');
    if (!historyEl) return;

    const closed = state.tokens
        .filter(t => t.status === 'completed' || t.status === 'no-show' || t.status === 'cancelled')
        .slice()
        .reverse();

    if (closed.length === 0) {
        historyEl.innerHTML = emptyCardMarkup({
            title: 'No completed tokens yet',
            text: 'Served, cancelled, and no-show tokens will appear here as your queue progresses.'
        });
        return;
    }

    historyEl.innerHTML = closed.slice(0, 15).map(t => {
        const badgeCls = t.status === 'completed' ? 'badge-status-completed' : 'badge-status-noshow';
        const statusText = t.status.charAt(0).toUpperCase() + t.status.slice(1);
        return `<div class="card">
            <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;">
                <div>
                    <p style="font-weight: 700; margin: 0;">${escapeHtml(t.id)} · ${escapeHtml(t.service)}</p>
                    <p style="font-size: 0.85rem; color: var(--text-muted); margin: 2px 0 0;">${t.type === 'online' ? 'Pre-Booked' : 'Walk-In'} · ${escapeHtml(t.time || 'Today')}</p>
                </div>
                <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>
            </div>
        </div>`;
    }).join('');
}

Object.assign(globalThis, {
    clearTokenFilters,
    setTokenFilter
});
