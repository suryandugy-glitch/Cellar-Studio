import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { siteOrigin, workspaceOrigin } from './vercel-origins.mjs';

const root = new URL('../', import.meta.url);
const output = new URL('build/vercel/', root);
const site = 'deploy/pages';
const web = 'src/main/resources/web';
// Keep the company homepage at the public root. Authentication is offered only
// on the clearly branded /signin.html route, never as an unexpected gate.

function restrictConnections(html, origin = '') {
  const policy = origin ? "connect-src 'self' " + origin : "connect-src 'self'";
  const page = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' +
    '  <meta http-equiv="Content-Security-Policy" content="' + policy + '">');
  if (page.includes('data-account-page="signin"')) return page;
  return page.replace(/<\/head>/i, '  <link rel="stylesheet" href="./account-menu.css">\n' +
    '  <script type="module" src="./account-menu.js"></script>\n</head>');
}

let landing = await readFile(new URL(site + '/index.html', root), 'utf8');
let studio = await readFile(new URL(site + '/studio.html', root), 'utf8');
const canonicalOrigin = siteOrigin || 'https://cellar-csv.vercel.app';
const studioPath = '/';
studio = studio.replace(/  <link rel="canonical" href="[^"]*">\r?\n/,
  '  <link rel="canonical" href="' + canonicalOrigin + studioPath + '">\n');
landing = landing.replace(/  <link rel="canonical" href="[^"]*">\r?\n/,
  '  <link rel="canonical" href="' + canonicalOrigin + '/guard.html">\n' +
  '  <meta property="og:url" content="' + canonicalOrigin + '/guard.html">\n');
if (workspaceOrigin) {
  // A connected Java backend provides the live workspace entry. Public static
  // deployments instead offer the downloadable Java release.
  landing = landing.replace(
    '<a class="button button-primary" href="https://github.com/suryandugy-glitch/Cellar-Studio/releases/download/guard-v3.2.0/Cellar-Guard-Windows-x64.exe">Download for Windows</a>',
    '<a class="button button-primary" href="./workspace.html">Open workspace</a>');
}

const demo = (await readFile(new URL(web + '/index.html', root), 'utf8'))
  .replace('</head>', '  <link rel="stylesheet" href="./neo-bento.css">\n</head>')
  .replace('<body>', '<body class="cellar-workspace-demo">');
await rm(output, { recursive: true, force: true });
await mkdir(new URL('samples/', output), { recursive: true });
await mkdir(new URL('relay/', output), { recursive: true });
await mkdir(new URL('downloads/', output), { recursive: true });
await writeFile(new URL('index.html', output), restrictConnections(studio));
await writeFile(new URL('studio.html', output), restrictConnections(studio));
await writeFile(new URL('guard.html', output), restrictConnections(landing));
await writeFile(new URL('demo.html', output), restrictConnections(demo.replace('<html ', '<html data-preview ')));
if (workspaceOrigin) {
  const workspace = demo.replace('<html ', '<html data-api-origin="' + workspaceOrigin + '" ')
    .replace('<title>', '<meta name="robots" content="noindex">\n  <title>');
  await writeFile(new URL('workspace.html', output), restrictConnections(workspace, workspaceOrigin));
}
for (const page of ['walkthrough.html', 'guide.html', 'manual.html', 'workplace.html', 'handbook.html', 'products.html', 'agents.html', 'about.html', 'team.html', 'product-status.html', 'security.html', 'contribute.html', 'licenses.html', 'certifications.html', 'privacy.html', 'terms.html', 'policies.html', 'cookie-policy.html', 'refund-policy.html', 'business.html', 'contact.html', 'guard-app.html', 'themes.html', 'signin.html', 'account.html', 'relay.html', 'relay-app.html', 'relay-offline.html']) {
  const html = await readFile(new URL(site + '/' + page, root), 'utf8');
  await writeFile(new URL(page, output), restrictConnections(html));
  if (page === 'guide.html' && !workspaceOrigin) {
    const setup = html.replace(/<title>[^<]+<\/title>/, '<title>Cellar | Workspace setup</title>')
      .replace('Use Cellar with your exports.', 'Workspace setup')
      .replace('Start the Java workspace, define your contracts, and run the same checks before every release.',
        'This deployment has no connected Java workspace. Run Cellar locally or follow the shared workspace deployment guide below.');
    await writeFile(new URL('workspace.html', output), restrictConnections(setup));
  }
}

const assets = [
  { source: 'cellar.json', name: 'samples/contract.json' },
  ...['guard-demo-video.mp4', 'guard-demo-poster.webp', 'guard-demo-captions.vtt'].map(name => ({ source: site + '/' + name, name })),
  ...['account.css', 'account.js', 'account-client.js', 'account-menu.css', 'account-menu.js'].map(name => ({ source: site + '/' + name, name })),
  ...['assistant-agents.js', 'assistant-insights.js'].map(name => ({ source: site + '/' + name, name })),
  ...['studio-motion.css'].map(name => ({ source: site + '/' + name, name })),
  ...['site-assistant.css', 'site-assistant.js', 'assistant-search.js', 'studio-maximal.css', 'guard-demo.css', 'guard-demo.js', 'guard-app.css', 'guard-app.js', 'guard-worker.js', 'guard-engine.js', 'guard-contract-review.js', 'guard-breakage-lab.js', 'theme-system.css', 'theme-system.js', 'theme-studio.css', 'theme-studio.js', 'studio-footer.css', 'cookie-consent.css', 'cookie-consent.js', 'landing.css', 'product-theme.css', 'product-shell.js', 'product-status.js', 'detail-shell.css', 'detail-shell.js', 'explore-base.css', 'minimal-brutal.css', 'neo-bento.css', 'studio-vision.css', 'company-pages.css', 'company-pages.js', 'manual.css', 'enquiry-form.js', 'verification-schematic.svg', 'walkthrough.js', 'guide.js', 'trace-grid.svg', 'studio.css', 'studio-brutalist.css', 'studio.js'].map(name => ({ source: site + '/' + name, name })),
  ...['app.css', 'app.js', 'logo.svg'].map(name => ({ source: web + '/' + name, name })),
  ...['relay.css', 'relay-theme.js', 'relay-privacy.js', 'relay-icon.svg', 'relay-icon-192.png', 'relay-icon-512.png', 'relay-icon-maskable-512.png', 'relay-manifest.webmanifest', 'relay-sw.js', 'relay-landing.js', 'relay-app.js'].map(name => ({ source: site + '/' + name, name })),
  ...['relay-client.js', 'relay-client.d.ts', 'background-manager.js', 'transfer-capsule.js', 'qr-svg.js', 'relay-state-machine.js', 'sensitive-fields.js', 'idempotency-manager.js', 'retry-engine.js', 'indexeddb-adapter.js', 'draft-manager.js', 'network-monitor.js', 'queue-manager.js', 'recovery-manager.js', 'network-simulator.js', 'crypto-vault.js', 'relay-ai.js', 'csv-import.js'].map(name => ({ source: site + '/relay/' + name, name: 'relay/' + name })),
  ...['Cellar-Relay-Setup.exe', 'cellar-relay-pc-bundle.zip', 'cellar-relay-android-twa-kit.zip', 'cellar-relay-android.sh', 'release-manifest.json'].map(name => ({ source: site + '/downloads/' + name, name: 'downloads/' + name })),
  ...['passing.csv', 'passing.json', 'breaking.csv', 'breaking.json', 'fixed.csv', 'fixed.json']
    .map(file => ({ source: site + '/samples/' + file, name: 'samples/' + file }))
];
await Promise.all(assets.map(({ source, name }) => copyFile(new URL(source, root), new URL(name, output))));
const { execFileSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');
execFileSync(process.execPath, [fileURLToPath(new URL('deploy/theme-inject.mjs', root)), fileURLToPath(output)]);

// Rewrite shared navigation after footer and theme injection.
const publicOrigin = 'https://cellar-csv.vercel.app';
for (const entry of await readdir(output, { withFileTypes: true })) {
  if (!entry.isFile() || !/\.html$/.test(entry.name)) continue;
  const file = new URL(entry.name, output);
  const original = await readFile(file, 'utf8');
  let html = original
    .replace(/https:\/\/cellar-studio-hq\.vercel\.app/g, publicOrigin)
    .replaceAll('href="./studio.html#possibilities"', 'href="./#possibilities"');
  if (html !== original) await writeFile(file, html);
}
console.log('Built Cellar Studio with Cellar Guard and Cellar Relay in build/vercel.');
