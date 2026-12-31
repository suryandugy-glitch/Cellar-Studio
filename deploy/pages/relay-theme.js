/* Standalone theme controller for Cellar Relay (completely independent from Cellar Studio). */
(() => {
  'use strict';
  const STORAGE_KEY = 'cellar-relay-theme';
  const THEMES = ['dark', 'midnight', 'light', 'minimal'];
  const LABELS = { dark: 'Dark', midnight: 'Midnight', light: 'Light', minimal: 'Minimal' };
  const META_COLORS = { dark: '#090d16', midnight: '#060c1a', light: '#f4f7fa', minimal: '#fafafa' };
  const root = document.documentElement;

  const getPreferred = () => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (THEMES.includes(saved)) return saved;
    } catch { /* ignore */ }
    if (window.matchMedia?.('(prefers-color-scheme: light)').matches) return 'light';
    return 'dark';
  };

  const apply = (theme) => {
    const safe = THEMES.includes(theme) ? theme : 'dark';
    root.setAttribute('data-relay-theme', safe);
    root.style.colorScheme = (safe === 'light' || safe === 'minimal') ? 'light' : 'dark';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', META_COLORS[safe]);
    const btn = document.getElementById('relay-theme-toggle');
    if (btn) {
      const next = THEMES[(THEMES.indexOf(safe) + 1) % THEMES.length];
      btn.setAttribute('aria-label', `Theme: ${LABELS[safe]}. Click to switch to ${LABELS[next]}`);
      btn.title = `Theme: ${LABELS[safe]} (click for ${LABELS[next]})`;
      btn.textContent = LABELS[safe];
    }
  };

  apply(getPreferred());

  const init = () => {
    const btn = document.getElementById('relay-theme-toggle');
    if (btn) {
      apply(root.getAttribute('data-relay-theme') || getPreferred());
      btn.addEventListener('click', () => {
        const current = root.getAttribute('data-relay-theme') || 'dark';
        const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
        try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* ignore */ }
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const bnm = root.getAttribute('data-relay-bad-network') === 'true';
        if (!reduce && !bnm && typeof document.startViewTransition === 'function') {
          document.startViewTransition(() => apply(next));
        } else {
          apply(next);
        }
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
