/* 
   DigiToken - Main Script
   Handles Global Logic (Theme, Navigation Helpers)
*/

document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initContrast();
    initSplash();
    initBackButtons();
});

function initBackButtons() {
    document.querySelectorAll('[data-back]').forEach(button => {
        button.addEventListener('click', event => {
            event.preventDefault();
            if (window.history.length > 1) {
                window.history.back();
                return;
            }
            window.location.href = button.getAttribute('href') || 'dashboard.html';
        });
    });
}

/* A persistent, keyboard-accessible contrast control on shared app headers. */
function initContrast() {
    const themeToggle = document.getElementById('theme-toggle');
    if (!themeToggle) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'contrast-toggle';
    button.textContent = 'HC';
    const controls = document.createElement('div');
    controls.className = 'accessibility-controls';
    themeToggle.before(controls);
    controls.append(button, themeToggle);

    const setContrast = enabled => {
        document.documentElement.toggleAttribute('data-high-contrast', enabled);
        button.setAttribute('aria-pressed', String(enabled));
        button.setAttribute('aria-label', enabled ? 'Turn high contrast off' : 'Turn high contrast on');
        button.title = enabled ? 'Turn high contrast off' : 'Turn high contrast on';
    };

    setContrast(localStorage.getItem('highContrast') === 'on');
    button.addEventListener('click', () => {
        const enabled = !document.documentElement.hasAttribute('data-high-contrast');
        setContrast(enabled);
        localStorage.setItem('highContrast', enabled ? 'on' : 'off');
    });
}

/* Theme Management */
function initTheme() {
    const themeToggleBtn = document.getElementById('theme-toggle');
    const storedTheme = localStorage.getItem('theme');
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const initialTheme = storedTheme || (systemDark ? 'dark' : 'light');

    document.documentElement.setAttribute('data-theme', initialTheme);
    updateToggleState(initialTheme);

    // Toggle Listener
    if (themeToggleBtn) {
        themeToggleBtn.addEventListener('click', () => {
            const currentTheme = document.documentElement.getAttribute('data-theme');
            const newTheme = currentTheme === 'dark' ? 'light' : 'dark';

            document.documentElement.setAttribute('data-theme', newTheme);
            localStorage.setItem('theme', newTheme);
            updateToggleState(newTheme);
        });
    }
}

function updateToggleState(theme) {
    const btn = document.getElementById('theme-toggle');
    if (!btn) return;

    // Inject a visually-hidden icon that indicates the CURRENT theme state.
    // The toggle pill itself (via CSS ::after) moves to show the state.
    const moonSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="position:absolute;right:6px;opacity:0.7;pointer-events:none;"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
    const sunSvg  = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="position:absolute;left:6px;opacity:0.7;pointer-events:none;"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`;
    btn.innerHTML = theme === 'dark' ? sunSvg : moonSvg;
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-checked', theme === 'dark' ? 'true' : 'false');
    btn.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
    btn.setAttribute('title', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
}

/* Splash Screen Logic */
function initSplash() {
    const splash = document.getElementById('splash-screen');
    if (splash) {
        setTimeout(() => {
            splash.style.opacity = '0';
            setTimeout(() => {
                splash.style.display = 'none';
            }, 500); // Wait for fade out
        }, 2000); // Display time
    }
}
