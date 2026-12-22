#!/usr/bin/env node
/**
 * scripts/deploy-contract.js - put one new contract on a live community and point its app at it
 * (the same contracts the Admin screen's "Put a new contract on the chain" deploys with a wallet;
 * client/deployables.js lists them).
 *
 *   feedback  the Feedback contract (comments, ratings, marks, petitions for a vote). Afterwards
 *             the council gives the new address "Can open polls".
 *   refunds   the ballot-refund fund (BallotRefunds), owned by the community's council. Fund it by
 *             sending ETH to its address.
 *
 *   NETWORK=base-sepolia DEPLOYER_PRIVATE_KEY=… NODE_USE_ENV_PROXY=1 node scripts/deploy-contract.js feedback [slug]
 *   node scripts/deploy-contract.js feedback [slug] --use 0x…   (already deployed, e.g. from the Admin
 *                                                              screen: only switch the app to it)
 *
 * The old address stays on record in deployments (under "replaced"). Publish by pushing.
 */
'use strict';

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const networks = require('./networks');
const { deploy } = require('./deploy');
const { DEPLOYABLES, REFUND_LIMITS } = require('../client/deployables');

const ROOT = path.join(__dirname, '..');

async function main() {
  const argv = process.argv.slice(2);
  const useAt = argv.indexOf('--use');
  const use = useAt >= 0 ? argv.splice(useAt, 2)[1] : '';
  const [kindName, slug] = argv;
  const kind = DEPLOYABLES[kindName];
  if (!kind) throw new Error(`what to deploy: ${Object.keys(DEPLOYABLES).join(' or ')}`);
  if (slug && !/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error('the community slug: lowercase letters, digits and dashes');
  if (useAt >= 0 && !ethers.isAddress(use || '')) throw new Error('--use needs the contract’s address (0x…)');
  const name = process.env.NETWORK || 'base-sepolia';
  const depFile = slug ? path.join(ROOT, 'deployments', 'communities', `${name}-${slug}.json`) : path.join(ROOT, 'deployments', `${name}.json`);
  const cfgFile = slug ? path.join(ROOT, 'app', 'communities', `${slug}.json`) : path.join(ROOT, 'app', `config.${name}.json`);
  const dep = JSON.parse(fs.readFileSync(depFile, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));

  let addr;
  if (use) {
    addr = ethers.getAddress(use);
  } else {
    if (!process.env.DEPLOYER_PRIVATE_KEY) throw new Error('DEPLOYER_PRIVATE_KEY is not set');
    const { PatientProvider } = require('./new-community');
    const provider = new PatientProvider(process.env.RPC_URL || networks[name]?.rpcUrl, networks[name]?.chainId || dep.chainId, { staticNetwork: true });
    const signer = new ethers.NonceManager(new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider));
    const from = await signer.getAddress();
    const balance = await provider.getBalance(from);
    console.log(`Paying the fee from ${from} (${ethers.formatEther(balance)} test ETH)`);
    if (balance === 0n) throw new Error(`${from} has no Base Sepolia ETH for the fee: send it some from a faucet (e.g. https://portal.cdp.coinbase.com/products/faucet), then run this again`);
    addr = await (await deploy(signer, kind.artifact, {}, ...kind.args(dep.addresses))).getAddress();
  }
  const old = dep.addresses[kind.depKey];
  if (old && old !== addr) (dep.replaced ||= []).push({ [kind.depKey]: old, at: new Date().toISOString() });
  dep.addresses[kind.depKey] = addr;
  cfg[kind.cfgKey] = addr;
  fs.writeFileSync(depFile, JSON.stringify(dep, null, 2) + '\n');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`${slug || 'main'}: ${kindName} ${addr}${old && old !== addr ? ` (was ${old})` : ''}`);
  console.log(`Next: ${kind.next}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.shortMessage || e.message);
    process.exit(1);
  });
}

module.exports = { DEPLOYABLES, REFUND_LIMITS };
