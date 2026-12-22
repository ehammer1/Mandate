// Joining with a passport through ZKPassport (services/identity/passport.js; experimental): the
// proof is bound to this voter code and this community, made for the app's own address, and each
// passport joins a community once.
//
// What's real and what stands in:
//   - The library's own check runs on a REAL proof recorded by ZKPassport (test/fixtures/zkpassport,
//     Apache-2.0), made for ZKPassport's test site: Promissa must refuse it. ZKPassport's circuit host
//     and an Ethereum node are stood in for by a fetch stub where the library reads them; its
//     proof checker downloads a public setup file from Aztec once (cached in ~/.bb-crs).
//   - A real proof bound to a Promissa voter code needs a passport, a phone and the ZKPassport app,
//     so the service's own logic (binding, one join per passport, approval) uses a stand-in check.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { Identity } = require('@semaphore-protocol/identity');
const { deployAll } = require('../scripts/deploy');
const P = require('../client/passport');
const { checkPassport } = require('../services/identity/passport');

test('the question: over the minimum age, optionally of listed nationalities, bound to this voter code and community', async () => {
  assert.deepEqual(P.settingsOf({ passport: {} }), { minAge: 18, nationalities: [] });
  assert.deepEqual(P.settingsOf({ passport: { minAge: 21, nationalities: ['USA', 'usa', 'CAN'] } }), { minAge: 21, nationalities: ['USA', 'CAN'] });
  assert.equal(P.settingsOf({ passport: { minAge: 12 } }).minAge, 18);
  assert.equal(P.scopeFor('acme'), 'promissa-acme');
  assert.equal(P.scopeFor(''), 'promissa-main');
  const a = await P.bindingFor('acme', '123');
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, await P.bindingFor('acme', '124'));
  assert.notEqual(a, await P.bindingFor('other', '123'));
  const { ZKPassport } = require('@zkpassport/sdk');
  const { query } = P.buildQuery(new ZKPassport('promissa.org').createQuery(), { minAge: 18, nationalities: ['USA'] }, a);
  assert.deepEqual(query.age, { gte: 18 });
  assert.deepEqual(query.nationality, { in: ['USA'] });
  assert.equal(query.bind.custom_data, a);
});

test("ZKPassport's own check, on a real recorded proof made for its test site: refused", async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'zkpassport', 'outer_count_5_age.json'), 'utf8'));
  const field = (f) => f.replace(/^0x/, '').padStart(64, '0');
  const proof = { name: fx.circuit, version: fx.circuitVersion, vkeyHash: fx.vkeyHashPoseidon2, proof: [...fx.publicInputs, ...fx.proof].map(field).join(''), index: 0, total: 1, committedInputs: { compare_age: { minAge: 18, maxAge: 0 } } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (url.includes('crs.aztec')) return realFetch(input, init); // the proof checker's public setup file
    if (url.includes('/by-version/')) return Response.json({ version: fx.circuitVersion, root: fx.circuitRegistryRoot, circuits: { [fx.circuit]: { hash: fx.vkeyHashPoseidon2 } } });
    if (url.includes('/by-hash/')) return Response.json({ name: fx.circuit, hash: fx.vkeyHashPoseidon2, noir_version: '1.0.0', bb_version: '6.0.0', vkey: Buffer.from(fx.vkeyFields.map(field).join(''), 'hex').toString('base64') });
    const { id } = JSON.parse(init?.body || '{}');
    return Response.json({ jsonrpc: '2.0', id, result: `0x${'1'.padStart(64, '0')}` });
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const commitment = '123456789';
    const r = await checkPassport({ proofs: [proof], result: { age: { gte: { expected: 18, result: true } }, bind: { custom_data: await P.bindingFor('acme', commitment) } }, commitment, cfg: { communitySlug: 'acme', passport: {} }, domain: 'promissa.org' });
    assert.equal(r.ok, false);
    assert.match(r.reason, /doesn’t check/);
  } finally {
    globalThis.fetch = realFetch;
    console.warn = warn;
  }
});

// ------------------------------------------------------------------ through the sign-up service

let provider, c, service, serviceUrl;
let appCfg = { communitySlug: 'acme', passport: { minAge: 18 } };
const APP = 'https://promissa.example';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
// A stand-in for the library's check: a "passport" is named in the proof; its unique code depends on the scope, as ZKPassport's does.
const asked = [];
const standIn = async ({ proofs, scope, binding, domain, settings }) => {
  asked.push({ scope, binding, domain, settings });
  const p = proofs[0];
  return p.valid ? { verified: true, verificationMethod: p.camera ? 2 : 100, uniqueIdentifier: `${p.passport}@${scope}` } : { verified: false, queryResultErrors: { age: { gte: { message: 'Age is below the minimum' } } } };
};

before(async () => {
  provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 2, defaultBalance: 100 }, chain: { hardfork: 'shanghai', allowUnlimitedContractSize: true } }), undefined, { cacheTimeout: -1 });
  const admin = await provider.getSigner(0);
  const issuer = await provider.getSigner(1);
  ({ contracts: c } = await deployAll(admin, {}));
  await (await c.identity.setIssuer(issuer.address, 1, true, 'Sign-up service')).wait();
  const port = await freePort();
  serviceUrl = `http://127.0.0.1:${port}`;
  service = require('../services/identity/server').createIdentityService({
    providers: [],
    publicUrl: serviceUrl,
    pepper: 'q'.repeat(64),
    signer: issuer,
    identityAddress: await c.identity.getAddress(),
    allowedReturnOrigins: [APP],
    appConfig: () => appCfg,
    passportForAll: true,
    passportVerify: standIn,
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

test('one join per passport in a community; bound to the voter code; chips only; listed as an option', async () => {
  const { ownershipProof } = require('../client/enrol');
  const join = async (identity, proof, { boundTo = identity.commitment } = {}) => {
    const res = await fetch(`${serviceUrl}/passport/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP }, body: JSON.stringify({ ...ownershipProof({ serviceUrl, identity }), proofs: [proof], result: { bind: { custom_data: await P.bindingFor('acme', String(boundTo)) } } }) });
    return { status: res.status, ...(await res.json()) };
  };
  const providers = await (await fetch(`${serviceUrl}/providers`)).json();
  assert.ok(providers.some((p) => p.kind === 'passport' && p.tier === 1));
  const ana = new Identity('passport-ana');
  const r = await join(ana, { valid: true, passport: 'P-ANA' });
  assert.deepEqual([r.status, r.enrolled], [200, 'verified']);
  assert.deepEqual(asked.at(-1), { scope: 'promissa-acme', binding: await P.bindingFor('acme', String(ana.commitment)), domain: 'promissa.example', settings: { minAge: 18, nationalities: [] } });
  const m = await c.identity.members(ana.commitment);
  assert.deepEqual([m.active, Number(m.tier)], [true, 1]);
  assert.match((await join(new Identity('passport-ana-2'), { valid: true, passport: 'P-ANA' })).error, /already been used to join this community/);
  assert.match((await join(new Identity('passport-bo'), { valid: true, passport: 'P-BO' }, { boundTo: ana.commitment })).error, /made for another voter code/);
  assert.match((await join(new Identity('passport-cy'), { valid: false })).error, /doesn’t check: Age is below the minimum/);
  assert.match((await join(new Identity('passport-di'), { valid: true, passport: 'P-DI', camera: true })).error, /read from its chip/);
});

test('offered in every community unless it turns passports off', async () => {
  const offered = async () => (await (await fetch(`${serviceUrl}/providers`)).json()).some((p) => p.kind === 'passport');
  try {
    appCfg = { communitySlug: 'acme' }; // no passport settings: the defaults (over 18, any nationality)
    assert.equal(await offered(), true);
    appCfg = { communitySlug: 'acme', passport: false };
    assert.equal(await offered(), false);
    const res = await fetch(`${serviceUrl}/passport/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP }, body: '{}' });
    assert.equal(res.status, 404);
  } finally {
    appCfg = { communitySlug: 'acme', passport: { minAge: 18 } };
  }
});
