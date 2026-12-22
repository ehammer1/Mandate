#!/usr/bin/env node
/**
 * scripts/deploy-contract.js - put one new contract on a live community and point its app at it.
 *
 *   feedback  the Feedback contract (comments, ratings, marks, petitions for a vote). Afterwards
 *             the council gives the new address "Can open polls" (the app's admin screen: Give or
 *             remove a role), so petitions can open their polls by themselves.
 *   refunds   the ballot-refund fund (BallotRefunds), owned by the community's council, so anyone
 *             can deliver ballots and be paid back. Fund it by sending ETH to its address.
 *
 *   NETWORK=base-sepolia DEPLOYER_PRIVATE_KEY=… NODE_USE_ENV_PROXY=1 node scripts/deploy-contract.js feedback [slug]
 *
 * The old address stays on record in deployments (under "replaced"). Publish by pushing; the
 * relayer and sign-up service follow the published config by themselves.
 */
'use strict';

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const networks = require('./networks');
const { deploy } = require('./deploy');

const ROOT = path.join(__dirname, '..');
const GWEI = 10n ** 9n;

/** Refund limits: enough for a ballot on Base at normal prices, with room for busy times. */
const REFUND_LIMITS = { maxGasPrice: GWEI / 2n, maxRefund: ethers.parseEther('0.0005'), extraPerBallot: ethers.parseEther('0.00002'), refundsPerVoter: 3 };

const KINDS = {
  feedback: {
    key: 'feedback',
    cfgKey: 'feedbackAddress',
    make: (signer, a) => deploy(signer, 'Feedback', {}, a.identity, a.vote, a.charter),
    after: (addr) => `Next: the council gives ${addr} the role "Can open polls" (admin screen: Give or remove a role), so petitions open their polls by themselves.`,
  },
  refunds: {
    key: 'refunds',
    cfgKey: 'refundsAddress',
    make: (signer, a) => {
      const L = REFUND_LIMITS;
      return deploy(signer, 'BallotRefunds', {}, a.vote, a.council, L.maxGasPrice, L.maxRefund, L.extraPerBallot, L.refundsPerVoter);
    },
    after: (addr) => `Next: fund it by sending Base ETH to ${addr}; relayers deliver through it and are paid back.`,
  },
};

async function main() {
  const [kindName, slug] = process.argv.slice(2);
  const kind = KINDS[kindName];
  if (!kind) throw new Error(`what to deploy: ${Object.keys(KINDS).join(' or ')}`);
  if (slug && !/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error('the community slug: lowercase letters, digits and dashes');
  const name = process.env.NETWORK || 'base-sepolia';
  const depFile = slug ? path.join(ROOT, 'deployments', 'communities', `${name}-${slug}.json`) : path.join(ROOT, 'deployments', `${name}.json`);
  const cfgFile = slug ? path.join(ROOT, 'app', 'communities', `${slug}.json`) : path.join(ROOT, 'app', `config.${name}.json`);
  const dep = JSON.parse(fs.readFileSync(depFile, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  if (!process.env.DEPLOYER_PRIVATE_KEY) throw new Error('DEPLOYER_PRIVATE_KEY is not set');
  const { PatientProvider } = require('./new-community');
  const provider = new PatientProvider(process.env.RPC_URL || networks[name]?.rpcUrl, networks[name]?.chainId || dep.chainId, { staticNetwork: true });
  const signer = new ethers.NonceManager(new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider));

  const addr = await (await kind.make(signer, dep.addresses)).getAddress();
  const old = dep.addresses[kind.key];
  if (old) (dep.replaced ||= []).push({ [kind.key]: old, at: new Date().toISOString() });
  dep.addresses[kind.key] = addr;
  cfg[kind.cfgKey] = addr;
  fs.writeFileSync(depFile, JSON.stringify(dep, null, 2) + '\n');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`${slug || 'main'}: ${kindName} ${addr}${old ? ` (was ${old})` : ''}`);
  console.log(kind.after(addr));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.shortMessage || e.message);
    process.exit(1);
  });
}

module.exports = { KINDS, REFUND_LIMITS };
