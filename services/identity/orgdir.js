/**
 * services/identity/orgdir.js - joining a community as a member of an organization, through the
 * organization's signed staff directory (Testimonia's published format attest-dir/1, checked
 * here with Promissa's own code).
 *
 * The organization publishes its key at its own web address, as a did:web document
 * (https://<domain>/.well-known/did.json), and signs the list of its people and the phone or
 * passkey keys they sign with. A member signs, in Testimonia, a short message naming this
 * community and their voter code (a Testimonia signed message, attest-msg/1) and pastes it into
 * Promissa. The sign-up service checks, in order:
 *   1. the organization's key, from its own domain (not a key anyone sent);
 *   2. the directory: signed with that key, not expired, each member key matching its ID;
 *   3. the message: signed by a key the directory lists, unchanged, recent, and saying exactly
 *      "join <community> with voter code <code>";
 * then enrolls the voter code, once per person in that organization (a person may be listed once
 * per device; the same name counts once).
 */
'use strict';

const crypto = require('crypto');

const DIR_FORMAT = 'attest-dir/1';
const MSG_FORMAT = 'attest-msg/1';
const MSG_LINE = '-- Signed with Testimonia:';
const DIRECTORY_SERVICE = 'TestimoniaDirectory';
const MAX_AGE_MS = 60 * 60 * 1000; // a join message is good for an hour
const MAX_FETCH = 512 * 1024;

/** JSON with keys in sorted order, as the signatures cover it. */
function canonicalJSON(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',')}}`;
}

const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** A P-256 signature over `message`: a phone key's DER signature, or a passkey's WebAuthn assertion. */
function verifySig(spkiB64, message, sig) {
  let key;
  try {
    key = crypto.createPublicKey({ key: Buffer.from(spkiB64, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return false;
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
  const msg = Buffer.from(message, 'utf8');
  try {
    if (sig && typeof sig === 'object') {
      if (sig.type !== 'webauthn') return false;
      const authData = Buffer.from(sig.authenticatorData, 'base64');
      const clientDataJSON = Buffer.from(sig.clientDataJSON, 'base64');
      const client = JSON.parse(clientDataJSON.toString('utf8'));
      if (client.type !== 'webauthn.get' || client.challenge !== b64url(sha256(msg))) return false;
      if (authData.length < 37 || !(authData[32] & 0x01)) return false; // user present
      return crypto.verify('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), { key, dsaEncoding: 'der' }, Buffer.from(sig.signature, 'base64'));
    }
    return crypto.verify('sha256', msg, { key, dsaEncoding: 'der' }, Buffer.from(String(sig), 'base64'));
  } catch {
    return false;
  }
}

/** The signer key matches its ID (SHA-256 of the key) and signed `message`. */
function signedBy(r, message) {
  const spki = String(r?.signer?.publicKey || '');
  let raw;
  try {
    raw = Buffer.from(spki, 'base64');
  } catch {
    return 'the signer key is malformed';
  }
  if (!raw.length || sha256(raw).toString('hex') !== r.signer?.keyId) return 'the signer key does not match its ID';
  return verifySig(spki, message, r.sig) ? null : 'the signature is not valid: it was changed or forged';
}

// ------------------------------------------------------------------ the organization's key (did:web)

const cleanDomain = (d) => String(d || '').toLowerCase().replace(/[^a-z0-9.-]/g, '');
const didWebUrl = (domain) => `https://${cleanDomain(domain)}/.well-known/did.json`;
const wellKnownDirectoryUrl = (domain) => `https://${cleanDomain(domain)}/.well-known/testimonia-directory.json`;

/** The keys (base64 SPKI) the organization's did:web document lets sign for it. */
function keysFromDidDocument(doc, domain) {
  if (doc?.id !== `did:web:${cleanDomain(domain)}`) throw new Error(`that document isn’t ${domain}’s`);
  const allowed = new Set((doc.assertionMethod || []).map((x) => (typeof x === 'string' ? x : x?.id)));
  const out = [];
  for (const m of doc.verificationMethod || []) {
    if (!allowed.has(m.id) || !m.publicKeyJwk) continue;
    try {
      const k = crypto.createPublicKey({ key: m.publicKeyJwk, format: 'jwk' });
      if (k.asymmetricKeyDetails?.namedCurve === 'prime256v1') out.push(k.export({ type: 'spki', format: 'der' }).toString('base64'));
    } catch {
      /* not a usable key */
    }
  }
  return out;
}

/** Where the directory is: the https address the did:web document names on the same domain, else the well-known one. */
function directoryUrl(doc, domain) {
  const host = cleanDomain(domain);
  const svc = (doc?.service || []).find((s) => s?.type === DIRECTORY_SERVICE && typeof s.serviceEndpoint === 'string');
  if (svc) {
    try {
      const u = new URL(svc.serviceEndpoint);
      if (u.protocol === 'https:' && (u.hostname === host || u.hostname.endsWith(`.${host}`))) return u.toString();
    } catch {
      /* the well-known address */
    }
  }
  return wellKnownDirectoryUrl(domain);
}

// ------------------------------------------------------------------ the directory

const directoryMessage = (d) => `${DIR_FORMAT}|${canonicalJSON({ org: d.org, members: d.members, version: d.version, issuedAt: d.issuedAt, expiresAt: d.expiresAt, keyId: d.signer?.keyId })}`;

/** Check a directory against the organization's keys. { ok, org, members, expiresAt } or { ok: false, reason }. */
function verifyDirectory(d, { orgKeys, domain, now = Date.now() }) {
  if (d?.format !== DIR_FORMAT) return { ok: false, reason: 'not an organization directory' };
  if (cleanDomain(d.org?.domain) !== cleanDomain(domain)) return { ok: false, reason: `the directory is for ${d.org?.domain}, not ${domain}` };
  if (!orgKeys.includes(d.signer?.publicKey)) return { ok: false, reason: `it isn’t signed with the key ${domain} publishes` };
  const problem = signedBy(d, directoryMessage(d));
  if (problem) return { ok: false, reason: `the directory: ${problem}` };
  if (!(now <= Number(d.expiresAt))) return { ok: false, reason: 'the organization’s directory has expired: it needs to publish a current one' };
  if (!Array.isArray(d.members)) return { ok: false, reason: 'the directory lists no one' };
  for (const m of d.members) if (sha256(Buffer.from(String(m.publicKey || ''), 'base64')).toString('hex') !== m.keyId) return { ok: false, reason: `a member’s key doesn’t match its ID (${m.name})` };
  return { ok: true, org: d.org, version: d.version, members: d.members, expiresAt: Number(d.expiresAt) };
}

// ------------------------------------------------------------------ the signed join message

const normalizeText = (t) =>
  String(t)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+$/, ''))
    .join('\n')
    .trim();
const messageText = (r) => `${MSG_FORMAT}|${canonicalJSON({ text: normalizeText(r.text), name: r.name, timeMs: r.timeMs, keyId: r.signer?.keyId, ...(r.notBefore ? { notBefore: r.notBefore } : {}) })}`;

/** A pasted Testimonia signed message: the record (with its text) or null. */
function parseSignedBlock(pasted) {
  const s = String(pasted || '');
  const at = s.indexOf(MSG_LINE);
  const m = s.replace(/\s+/g, '').match(/TMS1\.([A-Za-z0-9_-]+)\./);
  if (at < 0 || !m) return null;
  try {
    return { ...JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')), text: normalizeText(s.slice(0, at)) };
  } catch {
    return null;
  }
}

const { joinText } = require('../../client/orgjoin');

const nameKey = (n) => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Check a pasted join message against the organization's current directory.
 * Returns { ok, member: { name, title, keyId }, org, personKey } or { ok: false, status, reason }.
 * `fetchJson(url)`: fetch a JSON document (https only, small).
 */
async function checkJoin({ pasted, slug, commitment, domain, fetchJson, now = Date.now() }) {
  const r = parseSignedBlock(pasted);
  if (!r || r.format !== MSG_FORMAT) return { ok: false, status: 400, reason: 'Paste the whole signed message from Testimonia, including its last line ("-- Signed with Testimonia: …").' };
  if (r.text !== normalizeText(joinText(slug, commitment))) return { ok: false, status: 400, reason: 'The signed words must be exactly the ones shown here, with your own voter code.' };
  const t = Number(r.timeMs);
  if (!(t <= now + 5 * 60_000 && now - t <= MAX_AGE_MS)) return { ok: false, status: 400, reason: 'That signed message is too old: sign a new one (it is good for an hour).' };
  const problem = signedBy(r, messageText(r));
  if (problem) return { ok: false, status: 400, reason: `The signed message: ${problem}.` };
  let doc;
  let dir;
  try {
    doc = await fetchJson(didWebUrl(domain));
  } catch {
    return { ok: false, status: 502, reason: `Could not read ${domain}’s published key right now. Please try again later.` };
  }
  let orgKeys;
  try {
    orgKeys = keysFromDidDocument(doc, domain);
  } catch (e) {
    return { ok: false, status: 502, reason: e.message };
  }
  try {
    dir = await fetchJson(directoryUrl(doc, domain));
  } catch {
    return { ok: false, status: 502, reason: `Could not read ${domain}’s staff directory right now. Please try again later.` };
  }
  const v = verifyDirectory(dir, { orgKeys, domain, now });
  if (!v.ok) return { ok: false, status: 403, reason: v.reason };
  const m = v.members.find((x) => x.keyId === r.signer.keyId);
  if (!m) return { ok: false, status: 403, reason: `This phone or passkey isn’t in ${v.org?.name || domain}’s directory. Ask the organization to add it.` };
  return { ok: true, member: { name: m.name, title: m.title || '', keyId: m.keyId }, org: v.org, personKey: `org:${cleanDomain(domain)}:${nameKey(m.name)}` };
}

/** Fetch a small JSON document over https (for did:web documents and directories). */
async function fetchJsonHttps(url, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  if (!/^https:\/\//.test(url)) throw new Error('https only');
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json, application/did+json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_FETCH) throw new Error('too large');
  return JSON.parse(text);
}

module.exports = { canonicalJSON, verifySig, keysFromDidDocument, directoryUrl, didWebUrl, wellKnownDirectoryUrl, directoryMessage, verifyDirectory, parseSignedBlock, messageText, joinText, checkJoin, fetchJsonHttps, normalizeText };
