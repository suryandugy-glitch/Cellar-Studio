/**
 * Live same-origin status & release manifest hydrator for product-status.html.
 * Respects strict CSP (`connect-src 'self'`, zero inline scripts).
 */
(async () => {
  const apiStatus = document.getElementById('ps-relay-live');
  const apiMeta = document.getElementById('ps-relay-meta');
  const manifestBox = document.getElementById('ps-relay-assets');

  if (apiStatus || apiMeta) {
    try {
      const res = await fetch('/api/relay/stats', { cache: 'no-store' });
      if (res.ok) {
        const stats = await res.json();
        const aiOn = Object.entries(stats.aiProvidersConfigured || {})
          .filter(([, enabled]) => Boolean(enabled))
          .map(([name]) => name);
        const endpointCount = Array.isArray(stats.endpoints) ? stats.endpoints.length : 0;
        if (apiStatus) {
          apiStatus.textContent = `Live: Cellar Relay v${stats.version} · ${stats.persistence}${stats.durable ? ' (durable)' : ' (ephemeral)'}`;
        }
        if (apiMeta) {
          const countLabel = stats.recordCount !== null && stats.recordCount !== undefined ? stats.recordCount : '—';
          const upLabel = typeof stats.uptimeSec === 'number' ? `${stats.uptimeSec}s` : '—';
          apiMeta.textContent = `${endpointCount} REST APIs · Stored receipts: ${countLabel} · Uptime: ${upLabel} · Supabase: ${stats.supabaseConfigured ? 'configured' : 'unset'} · Cloud AI: ${aiOn.length ? aiOn.join(', ') : 'local-fallback'}`;
        }
      } else if (apiStatus) {
        apiStatus.textContent = `Live API returned HTTP ${res.status}.`;
      }
    } catch {
      if (apiStatus) apiStatus.textContent = 'Live API probe unavailable in static/offline preview.';
    }
  }

  if (manifestBox) {
    try {
      const res = await fetch('./downloads/release-manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const manifest = await res.json();
        const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
        if (assets.length) {
          manifestBox.innerHTML = '';
          for (const asset of assets) {
            const p = document.createElement('p');
            const strong = document.createElement('strong');
            strong.textContent = `${asset.name} (${(Number(asset.bytes || 0) / 1024).toFixed(1)} KiB)`;
            const span = document.createElement('span');
            span.textContent = `${asset.platform} · SHA-256 ${String(asset.sha256 || '').slice(0, 16)}…`;
            p.appendChild(strong);
            p.appendChild(span);
            manifestBox.appendChild(p);
          }
        }
      }
    } catch {
      /* keep build-time copy */
    }
  }
})();
