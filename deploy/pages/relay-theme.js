/* Standalone theme controller for Cellar Relay (completely independent from Cellar Studio). */
(() => {
  'use strict';
  const STORAGE_KEY = 'cellar-relay-theme';
  const root = document.documentElement;

  const getPreferred = () => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch { /* ignore */ }
    return 'dark';
  };

  const apply = (theme) => {
    root.setAttribute('data-relay-theme', theme);
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f7fa' : '#090d16');
    const btn = document.getElementById('relay-theme-toggle');
    if (btn) {
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
      btn.textContent = theme === 'dark' ? 'Light' : 'Dark';
    }
  };

  apply(getPreferred());

  const init = () => {
    const btn = document.getElementById('relay-theme-toggle');
    if (btn) {
      apply(root.getAttribute('data-relay-theme') || getPreferred());
      btn.addEventListener('click', () => {
        const next = (root.getAttribute('data-relay-theme') || 'dark') === 'dark' ? 'light' : 'dark';
        try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* ignore */ }
        apply(next);
      });
    }
    const menuBtn = document.getElementById('relay-menu-toggle');
    const nav = document.getElementById('relay-nav');
    if (menuBtn && nav) {
      menuBtn.addEventListener('click', () => {
        const open = nav.classList.toggle('is-open');
        menuBtn.setAttribute('aria-expanded', String(open));
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
