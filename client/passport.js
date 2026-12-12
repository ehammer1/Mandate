/**
 * client/passport.js - the passport question (ZKPassport), shared by the app (which asks it) and the
 * sign-up service (which rebuilds it to check the answer: services/identity/passport.js).
 */
'use strict';

/** Passports and chip ID cards signed by their issuing country (ZKPassport's verification method 100). */
const ICAO_CHIP = 100;

/** The scope per community: drives the unique code, so it is stable within a community and differs across them. */
const scopeFor = (slug) => `promissa-${slug || 'main'}`;

/** What the proof is bound to: this community and this voter code (lowercase hex SHA-256). */
async function bindingFor(slug, commitment) {
  const bytes = new TextEncoder().encode(`promissa-passport|${slug || 'main'}|${commitment}`);
  return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The community's passport settings: { minAge (16 to 25, default 18), nationalities (ISO 3166 alpha-3, optional) }. */
function settingsOf(cfg) {
  const p = cfg?.passport || {};
  const minAge = Number.isInteger(p.minAge) && p.minAge >= 16 && p.minAge <= 25 ? p.minAge : 18;
  const nationalities = Array.isArray(p.nationalities) ? p.nationalities.filter((c) => /^[A-Z]{3}$/.test(c)) : [];
  return { minAge, nationalities };
}

/** The question, built with ZKPassport's query builder: over the minimum age, optionally of these nationalities, bound. */
function buildQuery(builder, { minAge, nationalities }, binding) {
  let b = builder.gte('age', minAge);
  if (nationalities.length) b = b.in('nationality', nationalities);
  return b.bind('custom_data', binding).done();
}

module.exports = { ICAO_CHIP, scopeFor, bindingFor, settingsOf, buildQuery };
