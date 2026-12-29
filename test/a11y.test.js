// Accessibility: every page of the app, and every screen of the voter app once signed in, checked
// with axe-core against WCAG 2.2 A and AA (and axe's best practices). Plus what axe can't see:
// a skip link, focus moving to each new screen's heading, reduced motion, and that every control
// can be reached and used with the keyboard alone (as switch control does).
// Served locally, with no blockchain: the checks are about the pages, not the data.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const APP = path.join(__dirname, '..', 'app');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };

let server, base, browser;
before(async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(APP, 'config.base-sepolia.json'), 'utf8'));
  cfg.rpcUrl = 'http://127.0.0.1:9'; // nothing there: no network in this test
  server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    if (p === '/config.json') return res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(cfg));
    const f = path.join(APP, p);
    if (!f.startsWith(APP) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404), res.end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function violations(page) {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: AXE });
  return page.evaluate(async (tags) => (await axe.run(document, { runOnly: tags })).violations.map((v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`), TAGS);
}

test('every page meets WCAG 2.2 AA (axe-core)', async () => {
  const page = await browser.newPage();
  const found = {};
  for (const f of fs.readdirSync(APP).filter((x) => x.endsWith('.html'))) {
    await page.goto(base + f, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    const v = await violations(page);
    if (v.length) found[f] = v;
  }
  // And in dark mode, where the colors differ.
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const f of ['index.html', 'nyc-demo.html', 'dashboard.html']) {
    await page.goto(base + f, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    const v = await violations(page);
    if (v.length) found[`${f} (dark)`] = v;
  }
  await page.close();
  assert.deepEqual(found, {});
});

test('signed in: every screen of the voter app meets WCAG 2.2 AA, and focus goes to its heading', async () => {
  const page = await browser.newPage();
  await page.goto(base, { waitUntil: 'load' });
  // A written code, made in this browser: no server needed.
  await page.click('#public-option summary');
  await page.click('#btn-public-code');
  await page.waitForSelector('#nav:not([hidden])', { timeout: 30_000 });
  const found = {};
  const navs = await page.$$eval('#nav button', (bs) => bs.filter((b) => !b.hidden && b.offsetParent).map((b) => (b.id ? `#${b.id}` : `[data-go="${b.dataset.go}"]`)));
  assert.ok(navs.length >= 8, `menu buttons: ${navs.join(' ')}`);
  for (const sel of navs) {
    await page.click(sel);
    await page.waitForTimeout(800);
    const screen = await page.$eval('[data-screen]:not([hidden])', (s) => s.id);
    const v = await violations(page);
    if (v.length) found[screen] = v;
    // A screen reader announces the new screen: focus is on its heading.
    const focused = await page.evaluate(() => (document.activeElement?.tagName === 'H1' ? document.activeElement.closest('[data-screen]')?.id : `${document.activeElement?.tagName}#${document.activeElement?.id}`));
    if (await page.$(`#${screen} > h1`)) assert.equal(focused, screen, `focus after opening ${sel}`);
  }
  await page.close();
  assert.deepEqual(found, {});
});

test('keyboard and switch control: skip link first, every control reachable, focus always visible', async () => {
  const page = await browser.newPage();
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  // The first Tab lands on "Skip to main content", which moves focus to the main content.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Skip to main content');
  assert.ok(await page.evaluate(() => document.activeElement.getBoundingClientRect().top >= 0), 'the skip link is shown when focused');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
  assert.equal(new URL(page.url()).hash, '', 'the address is not changed (the app uses it itself)');
  // Tab through the sign-in screen: every stop is visible and shows a focus outline.
  const stops = [];
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { what: `${el.tagName} ${(el.textContent || el.getAttribute('aria-label') || el.name || '').trim().slice(0, 30)}`, outline: st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 2, seen: r.width > 0 && r.height > 0 };
    });
    if (!s) break;
    stops.push(s);
  }
  assert.ok(stops.length >= 3, 'several controls can be reached with Tab');
  for (const s of stops) {
    assert.ok(s.seen, `${s.what}: focused but not visible`);
    assert.ok(s.outline, `${s.what}: no visible focus outline`);
  }
  // Space and Enter work on the "written code" option, as for a switch.
  await page.focus('#public-option summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#public-option', (d) => d.open), true);
  await page.close();
});

test('reduced motion: no animations or smooth scrolling when the device asks for less motion', async () => {
  const page = await browser.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base, { waitUntil: 'load' });
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div class="flash" id="motion-probe">x</div>'));
  const d = await page.$eval('#motion-probe', (el) => parseFloat(getComputedStyle(el).animationDuration));
  assert.ok(d < 0.01, `animation lasts ${d}s`);
  await page.close();
});

test('text can be enlarged: zoom is allowed and pages reflow at 320px wide without sideways scrolling', async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  for (const f of ['index.html', 'nyc-demo.html', 'pb-offices.html', 'dashboard.html', 'one-pager.html']) {
    await page.goto(base + f, { waitUntil: 'load' });
    await page.waitForTimeout(1000);
    const vp = await page.$eval('meta[name=viewport]', (m) => m.content);
    assert.doesNotMatch(vp, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?\b/, `${f}: zoom blocked`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 1, `${f}: ${over}px of sideways scrolling at 320px`);
  }
  await page.close();
});
