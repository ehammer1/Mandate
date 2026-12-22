/**
 * app/src/deploy.js - "Put a new contract on the chain" (Admin): an admin or council member adds or
 * replaces one of the community's contracts with their own wallet, so no key is ever stored
 * anywhere else. The contract's code is the one published with this app (dist/contracts/), built
 * from the open-source repository. Afterwards: the council approves what the new contract needs,
 * and the app is switched to its address.
 */
import { ethers } from 'ethers';
import { DEPLOYABLES, addressesFromConfig } from '../../client/deployables.js';

const ROLE_PROPOSER = ethers.id('PROPOSER_ROLE');

/**
 * @param {HTMLElement} box
 * @param {object} ctx { state, esc, status, activeSigner, viaCouncil, propose(el, target, data, why), sendAdminTx(el, label, build) }
 */
export function renderDeploy(box, ctx) {
  const { state, esc } = ctx;
  if (!box) return;
  const a = addressesFromConfig(state.config);
  const kinds = Object.entries(DEPLOYABLES).filter(([, d]) => d.args(a).every((x) => typeof x === 'bigint' || typeof x === 'number' || ethers.isAddress(x || '')));
  if (!kinds.length) return void (box.hidden = true);
  box.innerHTML = `<h3>Put a new contract on the chain</h3>
    <p class="note">With your own wallet: no key is stored anywhere else. The code is the one published with this app, from the open-source repository. You pay a small network fee.</p>
    <label for="deploy-kind">Contract</label>
    <select id="deploy-kind" style="min-height:48px;font:inherit;border-radius:10px;padding:8px">${kinds.map(([k, d]) => `<option value="${k}">${esc(d.title)}${state.config[d.cfgKey] ? ' (replaces the current one)' : ''}</option>`).join('')}</select>
    <button class="primary" id="btn-deploy">Deploy with my wallet</button>
    <div id="deploy-result" class="stack"></div>
    <p class="status" id="deploy-status" role="status"></p>`;
  const el = box.querySelector('#deploy-status');
  box.querySelector('#btn-deploy').onclick = async () => {
    const kind = box.querySelector('#deploy-kind').value;
    const d = DEPLOYABLES[kind];
    ctx.status(el, 'Loading the contract’s code…');
    let art;
    try {
      art = await (await fetch(new URL(`dist/contracts/${d.artifact}.json`, location.href), { cache: 'no-store' })).json();
    } catch {
      return ctx.status(el, 'The contract’s code isn’t published with this app yet.', 'error');
    }
    ctx.status(el, 'Confirm in your wallet…');
    let addr;
    try {
      const c = await new ethers.ContractFactory(art.abi, art.bytecode, ctx.activeSigner()).deploy(...d.args(a));
      ctx.status(el, 'Waiting for the network…');
      await c.waitForDeployment();
      addr = await c.getAddress();
    } catch (e) {
      return ctx.status(el, `Not deployed: ${e.shortMessage || e.message}`, 'error');
    }
    ctx.status(el, 'Deployed.', 'ok');
    const res = box.querySelector('#deploy-result');
    res.innerHTML = `<p><strong>New ${esc(d.title.split(' (')[0])} contract:</strong></p><p class="code">${esc(addr)}</p>
      <p class="note">${esc(d.next)} Send this address to whoever maintains the app’s settings.</p>
      ${d.needsPollRole ? `<button id="btn-deploy-role">${ctx.viaCouncil() ? 'Propose to the council: let it open polls' : 'Let it open polls'}</button><p class="status" id="deploy-role-status" role="status"></p>` : ''}`;
    const roleBtn = res.querySelector('#btn-deploy-role');
    if (roleBtn) {
      roleBtn.onclick = async () => {
        const st = res.querySelector('#deploy-role-status');
        const vote = new ethers.Contract(state.config.voteAddress, ['function grantRole(bytes32,address)'], state.provider);
        const data = vote.interface.encodeFunctionData('grantRole', [ROLE_PROPOSER, addr]);
        if (ctx.viaCouncil()) await ctx.propose(st, state.config.voteAddress, data, `New ${d.title.split(' (')[0]} contract ${addr}: let it open polls (petitions open their polls by themselves)`);
        else await ctx.sendAdminTx(st, 'Let it open polls', (s) => vote.connect(s).grantRole(ROLE_PROPOSER, addr));
      };
    }
  };
}
