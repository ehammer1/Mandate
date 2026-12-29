#!/usr/bin/env node
/**
 * scripts/audit-deps.js - known vulnerabilities in the libraries the live app and services use
 * (npm audit, production dependencies). Fails on any high or critical advisory, except those
 * accepted in security/accepted-advisories.json with a reason and a review date (and fails once
 * that date has passed). Run in CI on every change and weekly.
 *
 * Advisories only inside the test-only ganache package (a devDependency that bundles its own
 * libraries, which npm still lists) are reported but don't fail the check.
 */
'use strict';

const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const accepted = JSON.parse(fs.readFileSync(path.join(ROOT, 'security', 'accepted-advisories.json'), 'utf8')).accepted;
const devDeps = Object.keys(require(path.join(ROOT, 'package.json')).devDependencies || {});

let raw;
try {
  raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
} catch (e) {
  raw = e.stdout; // npm audit exits non-zero when it finds anything
}
const report = JSON.parse(raw);
const ghsa = (url) => (String(url || '').match(/GHSA-[\w-]+/) || [])[0];
const today = new Date().toISOString().slice(0, 10);

const failures = [];
const notes = [];
for (const [name, v] of Object.entries(report.vulnerabilities || {})) {
  if (!['high', 'critical'].includes(v.severity)) continue;
  const advisories = v.via.filter((x) => typeof x === 'object');
  if (!advisories.length) continue; // only "via" another package: reported under that one
  const testOnly = v.nodes.every((n) => devDeps.some((d) => n.startsWith(`node_modules/${d}/`)));
  for (const a of advisories) {
    const id = ghsa(a.url);
    const ok = accepted.find((x) => x.advisory === id && x.package === name);
    const line = `${a.severity} ${name} ${id}: ${a.title}`;
    if (testOnly) notes.push(`test-only: ${line}`);
    else if (ok && ok.review_by >= today) notes.push(`accepted until ${ok.review_by}: ${line}`);
    else if (ok) failures.push(`${line} (accepted until ${ok.review_by}: review it)`);
    else failures.push(line);
  }
}
for (const n of [...new Set(notes)]) console.log(n);
if (failures.length) {
  console.error(`\n${failures.length} high or critical advisories in libraries the live app uses:`);
  for (const f of [...new Set(failures)]) console.error(`  ${f}`);
  console.error('Update the library, or accept it with a reason in security/accepted-advisories.json.');
  process.exit(1);
}
console.log('\nNo unaccepted high or critical advisories in the libraries the live app uses.');
