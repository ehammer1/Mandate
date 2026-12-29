#!/usr/bin/env node
/**
 * scripts/check-copy.js - is a copy of the Promissa app, wherever it's hosted, the published
 * release, unchanged? Fetches the copy's release.json and every file it lists, hashes them here,
 * and compares with the record on the repository's "releases" branch (or another reference).
 * With --save <dir>, also saves the checked files there, ready to host as a mirror.
 *
 *   node scripts/check-copy.js https://promissa.org/
 *   node scripts/check-copy.js https://mirror.example/promissa/ --save ./mirror
 *   node scripts/check-copy.js <copy> --reference <url of a release.json>
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { sha256, wellFormed, NAME } = require('./release-manifest');

const REFERENCE = 'https://raw.githubusercontent.com/ehammer1/Mandate/releases/release.json';

async function get(url, as = 'buffer') {
  const r = await fetch(url, { cache: 'no-store', redirect: 'follow' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return as === 'json' ? r.json() : Buffer.from(await r.arrayBuffer());
}

/**
 * @returns {{ok, release, version, files, changed: string[], missing: string[], reference: 'same'|'different'|'unavailable'}}
 */
async function checkCopy(base, { reference = REFERENCE, save = null, fetchFn = get } = {}) {
  if (!base.endsWith('/')) base += '/';
  const m = await fetchFn(new URL(NAME, base).href, 'json');
  if (!wellFormed(m)) throw new Error('this copy has no valid release.json');
  let ref = 'unavailable';
  if (reference) {
    try {
      const r = await fetchFn(reference, 'json');
      ref = wellFormed(r) && r.root === m.root ? 'same' : 'different';
    } catch {
      /* the reference can't be reached: say so */
    }
  }
  const changed = [];
  const missing = [];
  for (const [rel, want] of Object.entries(m.files)) {
    let buf;
    try {
      buf = await fetchFn(new URL(rel.split('/').map(encodeURIComponent).join('/'), base).href);
    } catch {
      missing.push(rel);
      continue;
    }
    if (sha256(buf) !== want) changed.push(rel);
    else if (save) {
      const out = path.join(save, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, buf);
    }
  }
  if (save) fs.writeFileSync(path.join(save, NAME), JSON.stringify(m, null, 1) + '\n');
  const ok = !changed.length && !missing.length && ref !== 'different';
  return { ok, release: m.root, version: m.version, files: Object.keys(m.files).length, changed, missing, reference: ref };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv.splice(i, 2)[1] : undefined;
  };
  const save = opt('--save') || null;
  const reference = opt('--reference') ?? REFERENCE;
  const [base] = argv;
  if (!base) {
    console.error('usage: node scripts/check-copy.js <address of the copy> [--save dir] [--reference url]');
    process.exit(2);
  }
  checkCopy(base, { reference, save })
    .then((r) => {
      console.log(`Release ${r.release.slice(0, 16)}… (version ${r.version || 'unknown'}), ${r.files} files.`);
      console.log(r.reference === 'same' ? 'Matches the release recorded on GitHub.' : r.reference === 'different' ? 'DIFFERENT from the release recorded on GitHub.' : 'The GitHub record could not be reached: only the files were checked.');
      for (const f of r.changed) console.log(`changed: ${f}`);
      for (const f of r.missing) console.log(`missing: ${f}`);
      console.log(r.ok ? 'This copy is the published release, unchanged.' : 'This copy is NOT the published release.');
      process.exit(r.ok ? 0 : 1);
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}

module.exports = { checkCopy, REFERENCE };
