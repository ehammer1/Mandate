/**
 * services/identity/passport.js - joining with a passport, through ZKPassport (experimental, not
 * audited).
 *
 * The ZKPassport app reads the passport's chip on the person's phone and proves, with zero-knowledge
 * proofs, only what the community asks: "over 18" (and, if the community says so, a nationality).
 * The name, number, photo and birth date never leave the phone. The proof is made for Promissa's own
 * web address, bound to the person's voter code, and for one scope per community, so each passport
 * gives a unique code there: the same passport can join a community once, and two communities can't
 * link it.
 *
 * Checked here with ZKPassport's open-source library (@zkpassport/sdk, Apache-2.0), on this server
 * (verifierMode "local"; PASSPORT_VERIFIER=api uses ZKPassport's online checker instead, trusting
 * it). The question is rebuilt here from the community's settings, never taken from the browser.
 * Only passports read from their chip are accepted.
 *
 * What a check relies on besides the mathematics (as ZKPassport documents it): ZKPassport's registry
 * on Ethereum of the issuing countries' certificates and of its proof circuits, and its circuit host
 * for the circuits' keys (checked against the registry by the library). Only the chip's data
 * signature is proven ("passive authentication"): a cloned chip isn't ruled out.
 */
'use strict';

const { ICAO_CHIP, scopeFor, bindingFor, settingsOf, buildQuery } = require('../../client/passport');

let sdk = null;
const loadSdk = async () => (sdk ||= require('@zkpassport/sdk')); // its Node build (the browser one doesn't load in Node)

/**
 * Check a passport proof for a voter code. Returns { ok, uniqueId } or { ok: false, status, reason }.
 * `domain`: the app's host name (promissa.org); `verify`: tests may pass their own.
 */
async function checkPassport({ proofs, result, commitment, cfg, domain, verifierMode = 'local', verify = null, log = () => {} }) {
  if (!Array.isArray(proofs) || !proofs.length || proofs.length > 8 || !result || typeof result !== 'object') return { ok: false, status: 400, reason: 'The passport proof is missing.' };
  const slug = cfg?.communitySlug || '';
  const settings = settingsOf(cfg);
  const binding = await bindingFor(slug, commitment);
  // The answer must be the one to this question, for this voter code.
  if (result.bind?.custom_data !== undefined && String(result.bind.custom_data).toLowerCase() !== binding) return { ok: false, status: 400, reason: 'This passport proof was made for another voter code or community.' };
  let r;
  try {
    if (verify) r = await verify({ proofs, result, scope: scopeFor(slug), settings, binding, domain });
    else {
      const { ZKPassport } = await loadSdk();
      const zk = new ZKPassport(domain);
      const { query } = buildQuery(zk.createQuery(), settings, binding);
      r = await zk.verify({ proofs, originalQuery: query, queryResult: result, scope: scopeFor(slug), verifierMode, allowedVerificationMethods: [ICAO_CHIP], validity: 7 * 86400 });
    }
  } catch (e) {
    log(`passport check failed to run: ${e.message}`);
    return { ok: false, status: 502, reason: 'The passport proof could not be checked right now. Please try again later.' };
  }
  if (!r?.verified) {
    const why = Object.values(r?.queryResultErrors || {}).flatMap((s) => Object.values(s || {}).map((e) => e?.message)).filter(Boolean);
    log(`passport proof refused${why.length ? `: ${why.join('; ')}` : ''}`);
    return { ok: false, status: 400, reason: `This passport proof doesn’t check${why.length ? `: ${[...new Set(why)].slice(0, 3).join('; ')}` : '.'}` };
  }
  if (r.verificationMethod !== undefined && r.verificationMethod !== ICAO_CHIP) return { ok: false, status: 400, reason: 'Only a passport or ID card read from its chip is accepted.' };
  if (!r.uniqueIdentifier) return { ok: false, status: 400, reason: 'The passport proof has no unique code for this community.' };
  return { ok: true, uniqueId: String(r.uniqueIdentifier) };
}

module.exports = { ICAO_CHIP, scopeFor, bindingFor, settingsOf, buildQuery, checkPassport };
