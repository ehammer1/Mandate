#!/usr/bin/env node
/**
 * scripts/nyc-demo-data.js - replace the projects in communities/nyc-peoples-money-demo.json with
 * the official list of winners, in one step:
 *
 *   node scripts/nyc-demo-data.js winners.csv [--checked 2027-01-15] [--cycle 4]
 *
 * winners.csv has a header row with these columns (any order; amount_usd, agency, implementer
 * and deadline may be empty, meaning not published; amount_note is optional):
 *
 *   borough,title,description,amount_usd,amount_note,agency,implementer,deadline,source
 *
 * Copy each value as the official source gives it. Imported amounts are marked confirmed;
 * statuses are never imported: every project starts "Not started (demo)". Then rebuild the
 * page with `node scripts/build-app.js`.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'communities', 'nyc-peoples-money-demo.json');
const NEEDED = ['borough', 'title', 'source'];

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field), rows.push(row), (row = []), (field = '');
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((x) => x.trim()));
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function fromCsv(text, data, { checked, cycle } = {}) {
  const [head, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  const cols = head.map((h) => h.trim().toLowerCase());
  for (const n of NEEDED) if (!cols.includes(n)) throw new Error(`winners file needs a "${n}" column`);
  const used = new Set();
  const mandates = rows.map((r, i) => {
    const v = Object.fromEntries(cols.map((c, j) => [c, (r[j] || '').trim()]));
    for (const n of NEEDED) if (!v[n]) throw new Error(`row ${i + 2}: ${n} is empty`);
    const amount = v.amount_usd ? Number(v.amount_usd.replace(/[$,\s]/g, '')) : null;
    if (amount !== null && !(Number.isFinite(amount) && amount >= 0)) throw new Error(`row ${i + 2}: amount_usd "${v.amount_usd}" is not a number`);
    if (v.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(v.deadline)) throw new Error(`row ${i + 2}: deadline must be YYYY-MM-DD`);
    let id = slugify(`${v.borough}-${v.title}`);
    for (let k = 2; used.has(id); k++) id = `${slugify(`${v.borough}-${v.title}`)}-${k}`;
    used.add(id);
    return {
      id,
      borough: v.borough,
      title: v.title,
      titleExact: true,
      description: v.description || '',
      amountUsd: amount,
      amountConfirmed: amount !== null,
      amountNote: v.amount_note || (amount === null ? 'Amount not published in the source.' : 'Amount as published in the source.'),
      agency: v.agency || data.mandates[0]?.agency || 'NYC Civic Engagement Commission (funder)',
      implementer: v.implementer || null,
      ...(v.deadline ? { deadline: v.deadline, deadlineNote: 'From the official source.' } : {}),
      cycle: cycle ?? data.program.cycle,
      source: v.source,
      checked,
    };
  });
  const total = data.program.winningProjects || mandates.length;
  const missing = Math.max(0, total - mandates.length);
  return {
    ...data,
    disclaimer: data.disclaimer.replace(/as of [^;]+;/, `as of ${new Date(`${checked}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })};`),
    program: { ...data.program, checked, ...(cycle ? { cycle } : {}), dataQuality: `Loaded from the official list on ${checked} (scripts/nyc-demo-data.js).` },
    mandates,
    notLoaded: missing,
    notLoadedNote: missing ? `The CEC announced ${total} winners; ${mandates.length} are listed above.` : `All ${total} winning projects are listed.`,
  };
}

module.exports = { parseCsv, fromCsv };

if (require.main === module) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && !/^\d/.test(a));
  if (!file) {
    console.error('usage: node scripts/nyc-demo-data.js winners.csv [--checked YYYY-MM-DD] [--cycle N]');
    process.exit(1);
  }
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const checked = opt('--checked') || new Date().toISOString().slice(0, 10);
  const cycle = opt('--cycle') ? Number(opt('--cycle')) : undefined;
  const out = fromCsv(fs.readFileSync(file, 'utf8'), JSON.parse(fs.readFileSync(FILE, 'utf8')), { checked, cycle });
  fs.writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${out.mandates.length} projects written to communities/nyc-peoples-money-demo.json; now run node scripts/build-app.js`);
}
