// City pilots (client/pilot.js, services/identity/pilot.js): the checklist's links, anonymous
// "done"/"stuck" counts, the owner's summary behind a key, and the morning email.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { deployAll } = require('../scripts/deploy');
const P = require('../client/pilot');
const { createPilots, parsePilots } = require('../services/identity/pilot');
const { createMemorySender } = require('../services/identity/senders');

test('the links: #demo and #pilot=<code>; notes stay short and link-free', () => {
  assert.deepEqual(P.readPilotHash('#demo'), { mode: 'demo', code: '' });
  assert.deepEqual(P.readPilotHash('#pilot=springfield'), { mode: 'pilot', code: 'springfield' });
  assert.equal(P.readPilotHash('#pilot=Bad Code'), null);
  assert.equal(P.readPilotHash('#sign=abc'), null);
  assert.equal(P.cleanNote('see https://evil.example/x  now\n'), 'see [link] now');
  assert.equal(P.cleanNote('x'.repeat(500)).length, 200);
  assert.deepEqual(P.STEP_IDS, ['poll', 'clerk', 'petition', 'evidence', 'claim', 'watchdog']);
  assert.deepEqual(Object.keys(parsePilots('springfield=clerk@springfield.gov; Bad=x@y.z;metro=not-an-email')), ['springfield']);
});

test('counts and notes per step, a summary only with the key, a morning email when something changed', async () => {
  const sender = createMemorySender();
  let t = 1_000;
  const p = createPilots({ pilots: { springfield: { owner: 'clerk@springfield.gov' } }, pepper: 'p'.repeat(40), sender, publicUrl: 'https://id.example', now: () => t });
  assert.equal(p.event({ code: 'nowhere', step: 'poll', kind: 'done' })[0], 404);
  assert.equal(p.event({ code: 'springfield', step: 'nope', kind: 'done' })[0], 400);
  assert.equal(p.event({ code: 'springfield', step: 'poll', kind: 'maybe' })[0], 400);
  p.event({ code: 'springfield', step: 'poll', kind: 'done' });
  p.event({ code: 'springfield', step: 'clerk', kind: 'stuck', note: 'Could not find the clerk desk' });
  p.event({ code: 'springfield', step: 'clerk', kind: 'stuck' });
  p.event({ code: 'springfield', step: 'poll', kind: 'done', note: 'ignored for done' });

  assert.equal(p.summary('springfield', 'wrong')[0], 403);
  const [st, s] = p.summary('springfield', p.keyFor('springfield'));
  assert.equal(st, 200);
  const step = (id) => s.steps.find((x) => x.id === id);
  assert.deepEqual([step('poll').done, step('poll').notes.length, step('clerk').stuck], [2, 0, 2]);
  assert.deepEqual(step('clerk').notes.map((n) => n.note), ['Could not find the clerk desk']);
  assert.equal(s.stuckMost[0], 'clerk');

  assert.equal(await p.morning(), 1);
  const mail = sender.outbox.at(-1);
  assert.equal(mail.to, 'clerk@springfield.gov');
  assert.match(mail.text, /Enroll someone at a clerk desk: 0 done, 2 stuck/);
  assert.match(mail.text, /"Could not find the clerk desk"/);
  assert.match(mail.text, new RegExp(`key=${p.keyFor('springfield')}`));
  t += 1;
  assert.equal(await p.morning(), 0); // nothing new: no email
  t += 1;
  p.event({ code: 'springfield', step: 'petition', kind: 'done' });
  assert.equal(await p.morning(), 1);
  assert.doesNotMatch(sender.outbox.at(-1).text, /Could not find/); // old notes aren't repeated
});

// ------------------------------------------------------------------ through the sign-up service

let service, serviceUrl, pilots;
const APP = 'https://promissa.example';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => r(port)); }); });
before(async () => {
  const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 2, defaultBalance: 100 }, chain: { hardfork: 'shanghai', allowUnlimitedContractSize: true } }), undefined, { cacheTimeout: -1 });
  const admin = await provider.getSigner(0);
  const { contracts: c } = await deployAll(admin, {});
  const port = await freePort();
  serviceUrl = `http://127.0.0.1:${port}`;
  pilots = createPilots({ pilots: { springfield: { owner: 'clerk@springfield.gov' } }, pepper: 'q'.repeat(64) });
  service = require('../services/identity/server').createIdentityService({
    providers: [],
    publicUrl: serviceUrl,
    pepper: 'q'.repeat(64),
    signer: await provider.getSigner(1),
    identityAddress: await c.identity.getAddress(),
    allowedReturnOrigins: [APP],
    pilots,
    rateLimitPerMin: 1000,
    allowInsecure: true,
    log: () => {},
  });
  await new Promise((r) => service.listen(port, '127.0.0.1', r));
});
after(async () => {
  service.closeAllConnections?.();
  await new Promise((r) => service.close(r));
});

test('the app reports steps; only the app’s own site may; the owner reads the summary with the key', async () => {
  const post = (origin, body) => fetch(`${serviceUrl}/pilot/event`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
  assert.equal((await post(APP, { code: 'springfield', step: 'evidence', kind: 'stuck', note: 'Where is the seal?' })).status, 200);
  assert.equal((await post('https://elsewhere.example', { code: 'springfield', step: 'evidence', kind: 'done' })).status, 403);
  const res = await fetch(`${serviceUrl}/pilot/summary?code=springfield&key=${pilots.keyFor('springfield')}`);
  const s = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([s.steps.find((x) => x.id === 'evidence').stuck, s.steps.find((x) => x.id === 'evidence').done], [1, 0]);
  assert.equal((await fetch(`${serviceUrl}/pilot/summary?code=springfield&key=nope`)).status, 403);
});
