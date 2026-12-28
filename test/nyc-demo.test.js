// The NYC participatory budget demo tracker: its data file is honest about what it is, the
// tracker logic runs the evidence flow, the one-step loader takes the official list, and the
// demo projects load as mandates on a local chain (test networks only).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { deployAll } = require('../scripts/deploy');
const { load, PLACEHOLDER } = require('../scripts/load-nyc-demo');
const { fromCsv, parseCsv } = require('../scripts/nyc-demo-data');

const ROOT = path.join(__dirname, '..');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'communities', 'nyc-peoples-money-demo.json'), 'utf8'));
const tracker = () => import('../app/src/tracker.js');

test('the data file carries the demo disclaimer and a public source for every project', async () => {
  const { normalize, statusOf } = await tracker();
  const d = normalize(DATA);
  assert.match(d.disclaimer, /^Independent demo, not affiliated with or endorsed by the City of New York or the Civic Engagement Commission\. Project data from public sources as of .+; statuses are illustrative until the responsible agencies submit evidence\.$/);
  assert.ok(d.mandates.length > 0 && d.mandates.length + d.notLoaded === d.program.winningProjects);
  for (const m of d.mandates) {
    assert.match(m.source, /^https:\/\/www\.(nyc\.gov|participate\.nyc\.gov)\//, m.id);
    assert.match(m.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island'].includes(m.borough));
    assert.ok(m.amountUsd === null || m.amountNote, `${m.id}: an amount needs a note on where it came from`);
    assert.equal(m.status, undefined, 'imported data never carries a status');
    assert.equal(statusOf(undefined), 'not-submitted');
  }
});

test('cycle 4: all 20 official winners, official titles, amounts that add up to the $4M', () => {
  assert.equal(DATA.mandates.length, 20);
  assert.equal(DATA.notLoaded, 0);
  assert.ok(DATA.mandates.every((m) => m.titleExact && m.amountConfirmed && m.implementer === null));
  assert.equal(DATA.mandates.reduce((a, m) => a + m.amountUsd, 0), DATA.program.totalBudgetUsd);
  const per = (b) => DATA.mandates.filter((m) => m.borough === b).length;
  assert.deepEqual(['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island'].map(per), [5, 5, 4, 5, 1]);
  assert.equal(Object.values(DATA.program.votersByBorough).reduce((a, n) => a + n, 0), DATA.program.voters);
});

test('the tracker page and its data avoid over-claiming words', () => {
  // Official titles and descriptions are quoted verbatim from the CEC (one says "certifications"); only our own words are checked.
  const ours = { ...DATA, mandates: DATA.mandates.map(({ title, description, ...m }) => m) };
  const text = [fs.readFileSync(path.join(ROOT, 'app', 'nyc-demo.html'), 'utf8'), fs.readFileSync(path.join(ROOT, 'app', 'src', 'nyc-demo.js'), 'utf8'), JSON.stringify(ours), fs.readFileSync(path.join(ROOT, 'docs', 'nyc-peoples-money-demo.md'), 'utf8')].join('\n');
  for (const w of [/guarantee/i, /tamper-proof/i, /legally binding/i, /certif/i]) assert.doesNotMatch(text, w);
  const html = fs.readFileSync(path.join(ROOT, 'app', 'nyc-demo.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="https?:/, 'no third-party scripts');
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'app', 'src', 'nyc-demo.js'), 'utf8'), /analytics|fetch\(/, 'no tracking, no requests');
});

test('simulation: evidence, 2 of 3 verifiers, rejection resets the round, overdue', async () => {
  const { normalize, simulate, statusOf, filterMandates, byBorough } = await tracker();
  const d = normalize(DATA);
  const m = d.mandates[0];
  let s = simulate(undefined, m, 'approve').sim; // no evidence yet: nothing to check
  assert.equal(statusOf(s), 'not-submitted');
  s = simulate(s, m, 'submit').sim;
  assert.equal(statusOf(s), 'submitted');
  s = simulate(s, m, 'reject').sim;
  s = simulate(s, m, 'reject').sim;
  assert.equal(statusOf(s), 'submitted', 'two rejections send it back for new evidence');
  assert.equal(s.rejections.length, 0);
  s = simulate(s, m, 'deadline').sim;
  assert.equal(statusOf(s), 'overdue');
  s = simulate(s, m, 'submit').sim;
  s = simulate(s, m, 'approve').sim;
  s = simulate(s, m, 'approve').sim;
  assert.equal(statusOf(s), 'delivered');
  assert.match(s.evidence.at(-1).text, /2 of 3 verifiers agreed/);

  const sims = { [m.id]: s };
  assert.deepEqual(filterMandates(d.mandates, { status: 'delivered' }, sims).map((x) => x.id), [m.id]);
  assert.ok(filterMandates(d.mandates, { borough: 'Queens' }).every((x) => x.borough === 'Queens'));
  assert.equal(filterMandates(d.mandates, { q: 'FOOD recovery' }).length, 1);
  assert.deepEqual(byBorough(d.mandates).map((g) => g.borough), ['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island']);
  assert.throws(() => normalize({ ...DATA, mandates: [DATA.mandates[0], DATA.mandates[0]] }), /duplicate/);
});

test('one step replaces the projects with the official list', async () => {
  const csv = 'borough,title,description,amount_usd,agency,implementer,deadline,source\r\n' +
    'Bronx,"Project ""A"", with comma",Desc,"$200,000",CEC,,2027-06-30,https://www.nyc.gov/x\r\n' +
    'Queens,Project B,,,CEC,Org B,,https://www.participate.nyc.gov/y\r\n';
  assert.equal(parseCsv(csv)[1][1], 'Project "A", with comma');
  const out = fromCsv(csv, DATA, { checked: '2027-01-15' });
  assert.equal(out.mandates.length, 2);
  assert.equal(out.mandates[0].amountUsd, 200000);
  assert.equal(out.mandates[0].amountConfirmed, true);
  assert.equal(out.mandates[1].amountUsd, null);
  assert.equal(out.notLoaded, DATA.program.winningProjects - 2);
  assert.match(out.disclaimer, /as of 15 Jan 2027;/);
  const { normalize } = await tracker();
  assert.equal(normalize(out).mandates[1].responsible, 'CEC; carried out by Org B');
  assert.throws(() => fromCsv('borough,title\nBronx,X\n', DATA, { checked: '2027-01-15' }), /source/);
});

test('the demo projects load as mandates on a local chain, once, and never on a main network', async () => {
  const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 4, defaultBalance: 100 }, chain: { hardfork: 'shanghai', allowUnlimitedContractSize: true } }), undefined, { cacheTimeout: -1 });
  const admin = await provider.getSigner(0);
  const { contracts: c, addresses } = await deployAll(admin);
  const cfg = { registryAddress: addresses.registry, noticeBoardAddress: addresses.notices };
  const log = () => {};
  await assert.rejects(load({ signer: admin, cfg, network: 'base', log }), /not a test network/);
  await assert.rejects(load({ signer: admin, cfg, network: 'base-sepolia', log }), /GOVERNOR_ROLE/);
  await (await c.registry.grantRole(await c.registry.GOVERNOR_ROLE(), admin.address)).wait();
  await assert.rejects(load({ signer: admin, cfg, network: 'base-sepolia', log }), /no verifiers/);
  for (const i of [1, 2]) await (await c.registry.grantRole(await c.registry.VERIFIER_ROLE(), (await provider.getSigner(i)).address)).wait();

  const made = await load({ signer: admin, cfg, network: 'base-sepolia', log });
  assert.equal(made.length, DATA.mandates.length);
  assert.equal(await c.registry.mandateCount(), BigInt(DATA.mandates.length));
  const m = await c.registry.getMandate(1);
  assert.equal(m.responsible, PLACEHOLDER);
  assert.equal(Number(m.threshold), 2);
  assert.equal(m.category, ethers.id('budget'));
  const spec = JSON.parse(await c.notices.read(m.specCID.slice(3)));
  assert.equal(spec.sample, true);
  assert.match(spec.title, /^Demo: /);
  assert.ok(spec.body.includes(DATA.disclaimer));

  assert.equal((await load({ signer: admin, cfg, network: 'base-sepolia', log })).length, 0, 'running twice adds nothing');
});
