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
    // Lightweight scroll-reveal (respects prefers-reduced-motion & Bad-Network Mode)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const bnm = root.getAttribute('data-relay-bad-network') === 'true';
    if (!reduce && !bnm && 'IntersectionObserver' in window) {
      const targets = document.querySelectorAll('.r-section .relay-card, .r-section .relay-step');
      const io = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            entry.target.classList.add('r-reveal-in');
            entry.target.classList.remove('r-reveal-pending');
            io.unobserve(entry.target);
          }
        });
      }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });
      targets.forEach(el => {
        const rect = el.getBoundingClientRect();
        if (rect.top > window.innerHeight * 0.95) {
          el.classList.add('r-reveal', 'r-reveal-pending');
          io.observe(el);
        }
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
