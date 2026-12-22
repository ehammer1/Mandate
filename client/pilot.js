/**
 * client/pilot.js - the guided city pilot: the steps a clerk's office team tries, in order, and
 * the small helpers the app and the sign-up service share.
 *
 *   promissa.org/#demo              anyone: the checklist, on the demo community
 *   promissa.org/#pilot=<code>      a city team: the same checklist; "done" and "I'm stuck" are
 *                                   counted (anonymously) for the pilot's owner, who gets a
 *                                   morning summary of where people got stuck
 */
'use strict';

/** nav: the app's menu button that shows the step; link: a page to open instead. */
const STEPS = [
  { id: 'poll', title: 'Run a poll', how: 'Open a poll on a real question (Admin → Open a poll), then vote in it from another phone. Anyone can watch the count.', nav: 'nav-polls' },
  { id: 'clerk', title: 'Enroll someone at a clerk desk', how: 'At the Clerk desk, scan a resident’s voter code and check their ID in person. Only a scrambled fingerprint of the document is kept.', nav: 'nav-clerk' },
  { id: 'petition', title: 'Sign a petition', how: 'Open Petitions, start or sign one. Signatures are anonymous but verified: one per resident.', nav: 'nav-petitions' },
  { id: 'evidence', title: 'File sealed evidence', how: 'On a mandate, add a progress update with a photo or document. A Testimonia seal proves when it was taken and that it wasn’t changed.', nav: 'nav-mandates' },
  { id: 'claim', title: 'Check a viral claim', how: 'Got a screenshot or a forwarded message? Check its seal or its source on Testimonia before sharing it.', link: 'testimonia' },
  { id: 'watchdog', title: 'Read the watchdog feed', how: 'The public dashboard shows the watchdog’s alerts: anything unusual on the public record, in plain words.', link: 'dashboard.html' },
];
const STEP_IDS = STEPS.map((s) => s.id);

/** A pilot code: lowercase letters, digits and dashes, 3 to 40. */
const PILOT_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Read #demo or #pilot=<code> from a URL hash: { mode: 'demo' | 'pilot', code } or null. */
function readPilotHash(hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (h === 'demo') return { mode: 'demo', code: '' };
  const m = /^pilot=([a-z0-9-]+)$/.exec(h);
  return m && PILOT_RE.test(m[1]) ? { mode: 'pilot', code: m[1] } : null;
}

/** "Stuck" notes are short and plain: no links, at most 200 characters. */
function cleanNote(note) {
  return String(note || '')
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .trim()
    .slice(0, 200);
}

module.exports = { STEPS, STEP_IDS, PILOT_RE, readPilotHash, cleanNote };
