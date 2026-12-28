#!/usr/bin/env node
/**
 * scripts/load-nyc-demo.js - put the NYC participatory budget demo projects
 * (communities/nyc-peoples-money-demo.json) on a TEST network as mandates, so the app's Mandates
 * screen and the public dashboard show them like any other mandate. Test networks only: it
 * refuses any network not marked testnet in scripts/networks.js.
 *
 *   NETWORK=base-sepolia NODE_USE_ENV_PROXY=1 node scripts/load-nyc-demo.js demo
 *
 * Reads the registry and notice board addresses from app/communities/<slug>.json. The signer
 * (DEPLOYER_PRIVATE_KEY) needs GOVERNOR_ROLE on that community's MandateRegistry, and the
 * registry needs at least one verifier. Each project's spec is published on the notice board,
 * labelled "sample" and carrying the demo disclaimer; a project whose spec is already there is
 * skipped, so running it twice adds nothing. The responsible party is a placeholder address that
 * nobody holds (RESPONSIBLE=0x... to use a real test account instead).
 */
'use strict';

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'communities', 'nyc-peoples-money-demo.json');
const abi = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'build', `${n}.json`), 'utf8')).abi;
const DAY = 86_400;
const CATEGORY = ethers.id('budget');
/** Placeholder responsible party: derived from a label, so nobody holds its key. */
const PLACEHOLDER = ethers.getAddress(ethers.dataSlice(ethers.id('promissa nyc-peoples-money-demo responsible placeholder'), 12));

/** The notice-board document for one project: what the app shows as the mandate's goal. */
function specOf(m, data) {
  const amount = m.amountUsd == null ? 'amount not published in the sources reached' : `$${m.amountUsd.toLocaleString('en-US')}${m.amountConfirmed ? '' : ' (unconfirmed)'}`;
  return {
    title: `Demo: ${m.title} (${m.borough})`,
    body: `${m.description || ''} Winning project of The People's Money, cycle ${m.cycle}; ${amount}. Responsible: ${m.responsible}. ${data.disclaimer}`.trim(),
    category: 'budget',
    criteria: m.criteria,
    milestones: m.milestones,
    source: m.source,
    checked: m.checked,
    sample: true,
  };
}

async function load({ signer, cfg, network = 'base-sepolia', responsible = PLACEHOLDER, data: given, now, log = console.log }) {
  const networks = require('./networks');
  if (!networks[network]?.testnet) throw new Error(`${network} is not a test network: this script only loads demo mandates on test networks`);
  const { normalize } = await import('../app/src/tracker.js');
  const data = normalize(given || JSON.parse(fs.readFileSync(DATA, 'utf8')));
  const registry = new ethers.Contract(cfg.registryAddress, abi('MandateRegistry'), signer);
  const notices = new ethers.Contract(cfg.noticeBoardAddress, abi('NoticeBoard'), signer);
  const me = await signer.getAddress();
  if (!(await registry.hasRole(await registry.GOVERNOR_ROLE(), me))) throw new Error(`${me} cannot create mandates here (needs GOVERNOR_ROLE on the registry)`);
  const verifiers = Number(await registry.getRoleMemberCount(await registry.VERIFIER_ROLE()));
  if (!verifiers) throw new Error('the registry has no verifiers yet: add at least one before loading');
  const t = now ?? (await signer.provider.getBlock('latest')).timestamp;
  const created = [];
  for (const m of data.mandates) {
    const text = JSON.stringify(specOf(m, data));
    const id = ethers.keccak256(ethers.toUtf8Bytes(text));
    if (await notices.read(id)) {
      log(`skipped (already loaded): ${m.title}`);
      continue;
    }
    await (await notices.post(text)).wait();
    const wanted = m.deadline ? Math.floor(Date.parse(`${m.deadline}T23:59:59Z`) / 1000) : 0;
    const deadline = Math.max(wanted, Number(t) + 30 * DAY); // a past illustrative date still gives a live demo
    const threshold = Math.min(m.verifiers.threshold, verifiers);
    const tx = await registry.createMandate(responsible, deadline, threshold, CATEGORY, `nb:${id}`);
    await tx.wait();
    created.push({ project: m.id, mandate: Number(await registry.mandateCount()), tx: tx.hash });
    log(`mandate ${created[created.length - 1].mandate}: ${m.title} (${tx.hash})`);
  }
  return created;
}

module.exports = { load, specOf, PLACEHOLDER };

if (require.main === module) {
  const slug = process.argv[2];
  if (!slug) {
    console.error('usage: NETWORK=base-sepolia node scripts/load-nyc-demo.js <community slug>');
    process.exit(1);
  }
  const network = process.env.NETWORK || 'base-sepolia';
  const preset = require('./networks')[network];
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'communities', `${slug}.json`), 'utf8'));
  const provider = new ethers.JsonRpcProvider(preset?.rpcUrl || process.env.RPC_URL, undefined, { staticNetwork: true });
  const signer = new ethers.NonceManager(new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider));
  load({ signer, cfg, network, responsible: process.env.RESPONSIBLE || PLACEHOLDER }).catch((e) => {
    console.error(e.shortMessage || e.message);
    process.exit(1);
  });
}
