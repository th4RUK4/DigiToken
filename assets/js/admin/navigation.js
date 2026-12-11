const VIEW_TITLES = {
    dashboard: 'Dashboard',
    tokens: 'Active queue',
    analytics: 'History & stats',
    settings: 'Settings',
    map: 'Patient Map'
};

export function toggleSidebar() {
    const isMobile = window.innerWidth <= 767;
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('overlay');
    const shell = document.querySelector('.app-shell');

    if (isMobile) {
        const isOpen = sidebar?.classList.contains('open');
        sidebar?.classList.toggle('open', !isOpen);
        overlay?.classList.toggle('open', !isOpen);
    } else {
        shell?.classList.toggle('sidebar-collapsed');
    }
}

export function closeSidebar() {
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('overlay')?.classList.remove('open');
}

export function switchAdminTab(viewId) {
    const validView = VIEW_TITLES[viewId] ? viewId : 'dashboard';

    document.querySelectorAll('.nav-item, .tab-item').forEach(item => {
        const isActive = item.dataset.view === validView;
        item.classList.toggle('active', isActive);
        if (isActive) {
            item.setAttribute('aria-current', 'page');
        } else {
            item.removeAttribute('aria-current');
        }
    });

    document.querySelectorAll('.view-section').forEach(section => {
        section.classList.toggle('active', section.id === `view-${validView}`);
    });

    const titleEl = document.getElementById('pageTitle');
    if (titleEl) {
        titleEl.textContent = VIEW_TITLES[validView];
    }

    if (window.location.hash !== `#${validView}`) {
        history.replaceState(null, '', `#${validView}`);
    }

    closeSidebar();
}

export function initAdminRoute() {
    const initial = window.location.hash.replace('#', '').trim();
    switchAdminTab(VIEW_TITLES[initial] ? initial : 'dashboard');
}

let confirmCallback = null;

export function openSheet(sheetId) {
    const el = document.getElementById(sheetId);
    if (el) el.classList.add('open');
}

export function closeSheet(sheetId) {
    const el = document.getElementById(sheetId);
    if (el) el.classList.remove('open');
}

export function openConfirm({ title, text, cta = 'Confirm', onOk }) {
    const titleEl = document.getElementById('sheet-confirm-title');
    const textEl = document.getElementById('sheet-confirm-text');
    const okBtn = document.getElementById('sheet-confirm-ok');

    if (titleEl) titleEl.textContent = title;
    if (textEl) textEl.textContent = text;
    if (okBtn) okBtn.textContent = cta;
    confirmCallback = typeof onOk === 'function' ? onOk : null;

    openSheet('sheet-confirm');
}

export function initSheets() {
    document.querySelectorAll('[data-sheet-close]').forEach(btn => {
        btn.addEventListener('click', () => closeSheet(btn.dataset.sheetClose));
    });

    document.querySelectorAll('.sheet-backdrop').forEach(backdrop => {
        backdrop.addEventListener('mousedown', event => {
            if (event.target === backdrop) closeSheet(backdrop.id);
        });
    });

    document.getElementById('sheet-confirm-ok')?.addEventListener('click', () => {
        const fn = confirmCallback;
        confirmCallback = null;
        closeSheet('sheet-confirm');
        if (fn) fn();
    });

    window.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            document.querySelectorAll('.sheet-backdrop.open').forEach(s => s.classList.remove('open'));
        }
    });
}
