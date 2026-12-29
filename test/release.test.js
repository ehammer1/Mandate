// Checkable copies of the app: release.json fingerprints every published file; a copy hosted
// anywhere is checked against it and against the record on the "releases" branch, from the
// command line (scripts/check-copy.js) and in the browser (Is this real? page).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { manifest, wellFormed, rootOf, NAME } = require('../scripts/release-manifest');
const { checkCopy } = require('../scripts/check-copy');

const APP = path.join(__dirname, '..', 'app');
let dir, server, base;

function serve(root, extra = {}) {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (extra[p]) return res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }), res.end(extra[p]());
    const f = path.join(root, p.endsWith('/') ? `${p}index.html` : p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404), res.end();
    const t = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' }[path.extname(f)];
    res.writeHead(200, t ? { 'content-type': t } : {});
    fs.createReadStream(f).pipe(res);
  });
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  fs.mkdirSync(path.join(dir, 'dist', 'chunks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>x</title>');
  fs.writeFileSync(path.join(dir, 'config.json'), '{"voteAddress":"0x1"}');
  fs.writeFileSync(path.join(dir, 'dist', 'chunks', 'a b.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, NAME), JSON.stringify(manifest(dir, 'abc123')));
  server = serve(dir);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
after(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('release.json fingerprints every file (but not itself), with one root over them all', () => {
  const m = JSON.parse(fs.readFileSync(path.join(dir, NAME), 'utf8'));
  assert.deepEqual(Object.keys(m.files), ['config.json', 'dist/chunks/a b.js', 'index.html']);
  assert.equal(m.version, 'abc123');
  assert.ok(wellFormed(m));
  assert.equal(m.root, rootOf(m.files));
  assert.equal(wellFormed({ ...m, files: { ...m.files, 'index.html': '0'.repeat(64) } }), false, 'a changed list no longer matches its root');
});

test('a copy is checked file by file, and against the reference record', async () => {
  const ref = `${base}${NAME}`; // the same release, standing in for the GitHub record
  const out = path.join(dir, '..', `mirror-${process.pid}`);
  let r = await checkCopy(base, { reference: ref, save: out });
  assert.equal(r.ok, true);
  assert.equal(r.reference, 'same');
  assert.equal(r.files, 3);
  assert.equal(fs.readFileSync(path.join(out, 'dist', 'chunks', 'a b.js'), 'utf8'), 'console.log(1)', '--save keeps a ready-to-host mirror');
  fs.rmSync(out, { recursive: true, force: true });

  // A changed file is caught.
  fs.writeFileSync(path.join(dir, 'config.json'), '{"voteAddress":"0xEVIL"}');
  r = await checkCopy(base, { reference: ref });
  assert.equal(r.ok, false);
  assert.deepEqual(r.changed, ['config.json']);

  // A copy whose own record was rewritten to match its changes: the reference record disagrees.
  const real = fs.readFileSync(path.join(dir, NAME), 'utf8');
  const realHost = serve(dir, { '/ref.json': () => real });
  await new Promise((res) => realHost.listen(0, '127.0.0.1', res));
  fs.writeFileSync(path.join(dir, NAME), JSON.stringify(manifest(dir, 'abc123')));
  r = await checkCopy(base, { reference: `http://127.0.0.1:${realHost.address().port}/ref.json` });
  assert.equal(r.ok, false);
  assert.equal(r.reference, 'different');
  assert.deepEqual(r.changed, []);
  realHost.close();
  // Without a reachable reference, only the files are checked, and that is said.
  r = await checkCopy(base, { reference: 'http://127.0.0.1:9/none.json' });
  assert.equal(r.reference, 'unavailable');
  assert.equal(r.ok, true);
});

test('in the browser: "Check this copy" on the Is this real? page', async () => {
  // The built app, with a release.json as the publish workflow writes it.
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  fs.cpSync(APP, app, { recursive: true, filter: (s) => !s.includes(`${path.sep}src`) && !s.endsWith('.map') });
  fs.copyFileSync(path.join(APP, 'config.base-sepolia.json'), path.join(app, 'config.json'));
  const cfg = JSON.parse(fs.readFileSync(path.join(app, 'config.json'), 'utf8'));
  cfg.rpcUrl = 'http://127.0.0.1:9';
  fs.writeFileSync(path.join(app, 'config.json'), JSON.stringify(cfg));
  const m = manifest(app, 'test');
  fs.writeFileSync(path.join(app, NAME), JSON.stringify(m));
  const host = serve(app);
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${host.address().port}/`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  let reference = JSON.stringify(m);
  await page.route('https://raw.githubusercontent.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: reference }));
  try {
    await page.goto(`${url}verify.html`);
    await page.click('#btn-copy-check');
    await page.waitForSelector('#copy-check-status.ok', { timeout: 120_000 });
    assert.match(await page.textContent('#copy-check-status'), /published release, unchanged: all \d+ files match\. It matches the release recorded on GitHub/);
    // A changed file on the host.
    fs.appendFileSync(path.join(app, 'style.css'), '\n/* changed */');
    await page.reload();
    await page.click('#btn-copy-check');
    await page.waitForSelector('#copy-check-status.error', { timeout: 120_000 });
    assert.match(await page.textContent('#copy-check-status'), /not the published release.*style\.css/);
    // The GitHub record names another release.
    reference = JSON.stringify(manifest(dir, 'other'));
    fs.writeFileSync(path.join(app, NAME), JSON.stringify(manifest(app, 'test')));
    await page.reload();
    await page.click('#btn-copy-check');
    await page.waitForSelector('#copy-check-status.error', { timeout: 120_000 });
    assert.match(await page.textContent('#copy-check-status'), /does NOT match the release recorded on GitHub/);
  } finally {
    await browser.close();
    host.close();
    fs.rmSync(app, { recursive: true, force: true });
  }
});
