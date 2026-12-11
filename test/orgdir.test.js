// Joining an organization's community through its signed staff directory (Testimonia's published
// formats, checked with Promissa's own code): the organization's key comes from its own domain,
// the directory must be current and signed with it, and the member signs exactly "join <community>
// with voter code <code>" with a phone or passkey the directory lists. Once per person.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { Identity } = require('@semaphore-protocol/identity');
const { deployAll } = require('../scripts/deploy');
const O = require('../services/identity/orgdir');
const { joinText } = require('../client/orgjoin');

// ------------------------------------------------------------------ the published formats, built here

const keyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return { privateKey, spkiB64: spki.toString('base64'), keyId: crypto.createHash('sha256').update(spki).digest('hex'), jwk: publicKey.export({ format: 'jwk' }) };
};
const signDer = (k, message) => crypto.sign('sha256', Buffer.from(message), { key: k.privateKey, dsaEncoding: 'der' }).toString('base64');
/** A passkey (WebAuthn) signature over the message's SHA-256. */
const signPasskey = (k, message) => {
  const challenge = crypto.createHash('sha256').update(message).digest('base64url');
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'https://testimonia.dev' }));
  const authData = Buffer.concat([crypto.createHash('sha256').update('testimonia.dev').digest(), Buffer.from([0x05, 0, 0, 0, 1])]);
  const signature = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientDataJSON).digest()]), { key: k.privateKey, dsaEncoding: 'der' });
  return { type: 'webauthn', authenticatorData: authData.toString('base64'), clientDataJSON: clientDataJSON.toString('base64'), signature: signature.toString('base64') };
};
const didDoc = (domain, orgKey) => ({
  id: `did:web:${domain}`,
  verificationMethod: [{ id: `did:web:${domain}#directory`, type: 'JsonWebKey2020', controller: `did:web:${domain}`, publicKeyJwk: orgKey.jwk }],
  assertionMethod: [`did:web:${domain}#directory`],
});
function directory(orgKey, domain, people, { issuedAt = Date.now(), days = 90 } = {}) {
  const d = {
    format: 'attest-dir/1',
    org: { name: 'Acme', domain, did: `did:web:${domain}` },
    members: people.map(([name, k, title]) => ({ name, ...(title ? { title } : {}), keyId: k.keyId, publicKey: k.spkiB64, did: 'did:key:z' })),
    version: 1,
    issuedAt,
    expiresAt: issuedAt + days * 86_400_000,
    signer: { keyId: orgKey.keyId, publicKey: orgKey.spkiB64 },
  };
  return { ...d, sig: signDer(orgKey, O.directoryMessage(d)) };
}
function signedMessage(k, text, { name = '', timeMs = Date.now(), passkey = false } = {}) {
  const r = { format: 'attest-msg/1', text: O.normalizeText(text), name, timeMs, signer: { keyId: k.keyId, publicKey: k.spkiB64 } };
  const sig = passkey ? signPasskey(k, O.messageText(r)) : signDer(k, O.messageText(r));
  const { text: t, ...rest } = { ...r, sig };
  return `${t}\n\n-- Signed with Testimonia: TMS1.${Buffer.from(JSON.stringify(rest)).toString('base64url')}.`;
}

const DOMAIN = 'acme.example';
const org = keyPair();
const bob = keyPair();
const bobLaptop = keyPair();
const ana = keyPair();
const stranger = keyPair();
let dir = directory(org, DOMAIN, [['Bob Ruiz', bob, 'CFO'], ['Bob Ruiz', bobLaptop, 'CFO'], ['Ana López', ana]]);
const fetchJson = async (url) => {
  if (url === `https://${DOMAIN}/.well-known/did.json`) return didDoc(DOMAIN, org);
  if (url === `https://${DOMAIN}/.well-known/testimonia-directory.json`) return dir;
  throw new Error(`no ${url}`);
};

test('the checks: the domain’s key, a current directory, a listed phone or passkey, exactly the words', async () => {
  const code = '1234567890123456789';
  const words = joinText('acme', code);
  const ok = await O.checkJoin({ pasted: signedMessage(bob, words, { name: 'Bob' }), slug: 'acme', commitment: code, domain: DOMAIN, fetchJson });
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual([ok.member.name, ok.member.title, ok.org.name, ok.personKey], ['Bob Ruiz', 'CFO', 'Acme', 'org:acme.example:bob ruiz']);
  assert.equal((await O.checkJoin({ pasted: signedMessage(ana, words, { passkey: true }), slug: 'acme', commitment: code, domain: DOMAIN, fetchJson })).ok, true); // a passkey
  const no = async (pasted, extra = {}) => (await O.checkJoin({ pasted, slug: 'acme', commitment: code, domain: DOMAIN, fetchJson, ...extra })).reason;
  assert.match(await no(signedMessage(stranger, words)), /isn’t in Acme’s directory/);
  assert.match(await no(signedMessage(bob, joinText('acme', '999'))), /exactly the ones shown/); // someone else's voter code
  assert.match(await no(signedMessage(bob, joinText('other', code))), /exactly the ones shown/); // another community
  assert.match(await no(signedMessage(bob, words, { timeMs: Date.now() - 2 * 3600_000 })), /too old/);
  assert.match(await no(signedMessage(bob, words).replace('Join the', 'Join a')), /exactly the ones shown/);
  // Its details changed after signing (here, the name the signer gave): the signature no longer checks.
  const forged = signedMessage(bob, words, { name: 'Bob' }).replace(/TMS1\.([A-Za-z0-9_-]+)\./, (_, b) => `TMS1.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, 'base64url')), name: 'The CEO' })).toString('base64url')}.`);
  assert.match(await no(forged), /changed or forged/);
  assert.match(await no('just some text'), /whole signed message/);
  // A directory signed with another key, edited, or expired.
  const other = keyPair();
  assert.match(await no(signedMessage(bob, words), { fetchJson: async (u) => (u.endsWith('did.json') ? didDoc(DOMAIN, other) : dir) }), /isn’t signed with the key acme.example publishes/);
  const edited = { ...dir, members: [...dir.members, { name: 'Eve', keyId: stranger.keyId, publicKey: stranger.spkiB64 }] };
  assert.match(await no(signedMessage(stranger, words), { fetchJson: async (u) => (u.endsWith('did.json') ? didDoc(DOMAIN, org) : edited) }), /changed or forged/);
  const old = directory(org, DOMAIN, [['Bob Ruiz', bob]], { issuedAt: Date.now() - 100 * 86_400_000 });
  assert.match(await no(signedMessage(bob, words), { fetchJson: async (u) => (u.endsWith('did.json') ? didDoc(DOMAIN, org) : old) }), /expired/);
  assert.match(await no(signedMessage(bob, words), { fetchJson: async () => { throw new Error('down'); } }), /Could not read acme.example’s published key/);
});

test('the directory address: the one the domain names on its own domain, else the well-known one', () => {
  const doc = { ...didDoc(DOMAIN, org), service: [{ type: 'TestimoniaDirectory', serviceEndpoint: `https://staff.${DOMAIN}/dir.json` }] };
  assert.equal(O.directoryUrl(doc, DOMAIN), `https://staff.${DOMAIN}/dir.json`);
  assert.equal(O.directoryUrl({ ...doc, service: [{ type: 'TestimoniaDirectory', serviceEndpoint: 'https://evil.example/dir.json' }] }, DOMAIN), `https://${DOMAIN}/.well-known/testimonia-directory.json`);
  assert.throws(() => O.keysFromDidDocument(didDoc('other.example', org), DOMAIN), /isn’t acme.example’s/);
});

// ------------------------------------------------------------------ through the sign-up service

let provider, c, service, serviceUrl;
const APP = 'https://promissa.example';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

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
    pepper: 'p'.repeat(64),
    signer: issuer,
    identityAddress: await c.identity.getAddress(),
    allowedReturnOrigins: [APP],
    appConfig: () => ({ communitySlug: 'acme', orgDirectory: { domain: DOMAIN, name: 'Acme' } }),
    fetchJson,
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

test('members join once each, as verified members; a second device of the same person is refused', async () => {
  const { ownershipProof } = require('../client/enrol');
  const join = async (identity, key, opts = {}) => {
    const res = await fetch(`${serviceUrl}/org/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP }, body: JSON.stringify({ ...ownershipProof({ serviceUrl, identity }), signed: signedMessage(key, joinText('acme', String(opts.code ?? identity.commitment))) }) });
    return { status: res.status, ...(await res.json()) };
  };
  const bobId = new Identity('org-bob');
  const r = await join(bobId, bob);
  assert.deepEqual([r.status, r.enrolled, r.member.name, r.member.org], [200, 'verified', 'Bob Ruiz', 'Acme']);
  const m = await c.identity.members(bobId.commitment);
  assert.deepEqual([m.active, Number(m.tier)], [true, 1]);
  assert.match((await join(new Identity('org-bob-2'), bobLaptop)).error, /Bob Ruiz has already joined/); // his laptop: the same person
  assert.match((await join(new Identity('org-eve'), stranger)).error, /isn’t in Acme’s directory/);
  assert.match((await join(new Identity('org-ana'), ana, { code: bobId.commitment })).error, /exactly the ones shown/); // words for someone else's code
  // The service only takes it from the app's own page.
  const res = await fetch(`${serviceUrl}/org/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
  assert.equal(res.status, 403);
});
