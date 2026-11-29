'use strict';
// Shared scroll reveals do not block the initial render or keyboard access.
(() => {
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.dataset.themeMotion === 'reduced';
  const init = () => {
    if (reduced() || !('IntersectionObserver' in window)) return;
    const selectors = [
      '.company-section-heading', '.company-panel', '.company-callout',
      '.company-hero-copy', '.company-stamp', '.section-head', '.feature-card',
      '.step', '.policy-card', '.product-card', '.release-preview',
      '.studio-detail .card', '.studio-detail .doc'
    ];
    const elements = [...document.querySelectorAll(selectors.join(','))]
      .filter(el => !el.closest('[data-reveal]') && !el.hasAttribute('data-reveal'));
    if (!elements.length) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('studio-motion-visible');
        observer.unobserve(entry.target);
      }
    }, { threshold: .08, rootMargin: '0px 0px -24px 0px' });
    elements.forEach((el, index) => {
      el.classList.add('studio-motion-reveal');
      el.style.setProperty('--studio-motion-delay', `${(index % 3) * 65}ms`);
      observer.observe(el);
    });
    document.body.classList.add('studio-motion-ready');
    const showAll = () => {
      if (!reduced()) return;
      elements.forEach(el => el.classList.add('studio-motion-visible'));
      observer.disconnect();
      document.body.classList.remove('studio-motion-ready');
    };
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', showAll);
    new MutationObserver(showAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-motion'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
