import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve('build/vercel');

test('Relay pages, PWA assets, SDK modules, and Products integration are built cleanly', async () => {
  const requiredFiles = [
    'relay.html',
    'relay-app.html',
    'relay-offline.html',
    'relay.css',
    'relay-theme.js',
    'relay-privacy.js',
    'relay-icon.svg',
    'relay-manifest.webmanifest',
    'relay-sw.js',
    'relay-landing.js',
    'relay-app.js',
    'relay/relay-client.js',
    'relay/relay-client.d.ts',
    'relay/relay-state-machine.js',
    'relay/sensitive-fields.js',
    'relay/idempotency-manager.js',
    'relay/retry-engine.js',
    'relay/indexeddb-adapter.js',
    'relay/draft-manager.js',
    'relay/network-monitor.js',
    'relay/queue-manager.js',
    'relay/recovery-manager.js',
    'relay/network-simulator.js',
  ];
  for (const rel of requiredFiles) {
    await access(resolve(root, rel));
  }

  for (const page of ['relay.html', 'relay-app.html', 'relay-offline.html']) {
    const html = await readFile(resolve(root, page), 'utf8');
    // CSP: no inline executable <script> tags
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${page} must not contain inline scripts`);
    // Independent Relay shell (own footer + theme toggle; no Cellar Studio page shell)
    assert.match(html, /relay-standalone/, `${page} missing relay-standalone class`);
    assert.match(html, /relay-theme\.js/, `${page} missing relay-theme.js`);
    assert.match(html, /r-footer/, `${page} missing standalone Relay footer`);
    assert.doesNotMatch(html, /company-pages\.(css|js)/, `${page} must not depend on Cellar Studio page CSS/JS`);
    // Every img has alt
    for (const img of html.matchAll(/<img\b[^>]*>/gi)) {
      assert.match(img[0], /\balt\s*=/i, `${page} image missing alt`);
    }
    // Every local href/src resolves inside build/vercel
    for (const match of html.matchAll(/(?:href|src)="\.\/([^"#?]+)(?:[?#][^"]*)?"/g)) {
      await access(resolve(root, match[1]));
    }
  }

  const products = await readFile(resolve(root, 'products.html'), 'utf8');
  assert.match(products, /id="guard"/);
  assert.match(products, /id="relay"/);
  assert.match(products, /id="coming-soon"/);
  assert.match(products, /href="\.\/relay-app\.html"/);
  assert.match(products, /href="\.\/relay\.html"/);
  assert.match(products, /More products coming soon/);

  const vercelConfig = JSON.parse(await readFile(resolve('vercel.json'), 'utf8'));
  const csp = vercelConfig.headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /manifest-src 'self'/);

  const manifest = JSON.parse(await readFile(resolve(root, 'relay-manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Cellar Relay');
  assert.equal(manifest.start_url, './relay-app.html');
});
