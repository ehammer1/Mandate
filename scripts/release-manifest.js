#!/usr/bin/env node
/**
 * scripts/release-manifest.js - the fingerprint of a published copy of the app: the SHA-256 of
 * every file, and one "root" fingerprint over all of them. Written as release.json next to the
 * files when the site is published (.github/workflows/pages.yml), and kept on the repository's
 * "releases" branch too, so a copy hosted anywhere (another web host, IPFS) can be checked against
 * a record its host can't change. scripts/check-copy.js and the "Is this real?" page check copies.
 *
 *   node scripts/release-manifest.js app <version>    writes app/release.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FORMAT = 'promissa-release/1';
const NAME = 'release.json';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Every file under dir, as forward-slash paths relative to it, sorted; release.json itself left out. */
function listFiles(dir, sub = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile() && rel !== NAME) out.push(rel);
  }
  return out.sort();
}

/** One fingerprint over all files: the SHA-256 of "<hash>  <path>\n" lines, sorted by path. */
function rootOf(files) {
  return sha256(Object.keys(files).sort().map((p) => `${files[p]}  ${p}\n`).join(''));
}

function manifest(dir, version, created = new Date().toISOString()) {
  const files = {};
  for (const rel of listFiles(dir)) files[rel] = sha256(fs.readFileSync(path.join(dir, rel)));
  return { format: FORMAT, version: String(version || ''), created, root: rootOf(files), files };
}

/** Checks a manifest's own consistency (its root matches its file list). */
function wellFormed(m) {
  return !!m && m.format === FORMAT && typeof m.files === 'object' && /^[0-9a-f]{64}$/.test(m.root || '') && rootOf(m.files) === m.root;
}

if (require.main === module) {
  const [dir = 'app', version = process.env.GITHUB_SHA || ''] = process.argv.slice(2);
  const m = manifest(dir, version);
  fs.writeFileSync(path.join(dir, NAME), JSON.stringify(m, null, 1) + '\n');
  console.log(`${Object.keys(m.files).length} files, root ${m.root}`);
}

module.exports = { FORMAT, NAME, sha256, listFiles, rootOf, manifest, wellFormed };
