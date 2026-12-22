// The ballot-refund fund (contracts/BallotRefunds.sol): anyone can deliver a ballot and is paid
// back from the community's fund; a refused ballot is never paid for; an empty fund or a limit
// skips only the refund, never the ballot.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { Identity } = require('@semaphore-protocol/identity');
const { deployAll } = require('../scripts/deploy');
const { buildBallot } = require('../client/ballot');

process.env.SEMAPHORE_ARTIFACTS_DIR = path.dirname(require.resolve('@zk-kit/semaphore-artifacts/package.json'));
const art = (n) => require(`../build/${n}.json`);
const GWEI = 10n ** 9n;
let c, provider, admin, volunteer, other, pool, pollId;
const people = Array.from({ length: 4 }, (_, i) => new Identity(`refund-voter-${i}`));
const send = async (p, label = '') => { try { return await (await p).wait(); } catch (e) { throw new Error(`${label}: ${e.shortMessage || e.message}`.slice(0, 300)); } };
const ballot = (who, option) => buildBallot({ provider, vote: c.vote, pollId, identity: who, option });
const events = (rc) => rc.logs.map((l) => { try { return pool.interface.parseLog(l); } catch { return null; } }).filter(Boolean);

before(async () => {
  provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, chain: { hardfork: 'shanghai', allowUnlimitedContractSize: true } }), undefined, { cacheTimeout: -1 });
  [admin, volunteer, other] = await Promise.all([0, 1, 2].map((i) => provider.getSigner(i)));
  ({ contracts: c } = await deployAll(admin, { rules: { MIN_POLL_MINUTES: 10, BINDING_QUORUM_PCT: 0 } }));
  await send(c.identity.setIssuer(admin.address, 1, true, 'Clerk'));
  const longAgo = (await provider.getBlock('latest')).timestamp - 3 * 365 * 86_400;
  for (const [i, p] of people.entries()) await send(c.identity.enroll(p.commitment, 1, ethers.id(`refund-doc-${i}`), longAgo));
  await send(c.vote.createPoll(await c.identity.groupId(2), 86_400, 1, 2, 0, '0x', 'Plant trees on Main Street?', 0));
  pollId = await c.vote.pollCount();
  // Limits: up to 5 gwei per gas, at most 0.01 ETH per ballot, 2 ballots per voter per poll.
  const f = new ethers.ContractFactory(art('BallotRefunds').abi, art('BallotRefunds').bytecode, admin);
  pool = await f.deploy(await c.vote.getAddress(), admin.address, 5n * GWEI, ethers.parseEther('0.01'), 0n, 2);
  await pool.waitForDeployment();
});
after(async () => {
  if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
});

test('a volunteer delivers a ballot and is paid back; the ballot counts as cast', async () => {
  await send(other.sendTransaction({ to: await pool.getAddress(), value: ethers.parseEther('1') })); // anyone funds it
  const before = await provider.getBalance(volunteer.address);
  const rc = await send(pool.connect(volunteer).cast(pollId, await ballot(people[0], 0), { gasPrice: 2n * GWEI, gasLimit: 2_000_000 }));
  const after = await provider.getBalance(volunteer.address);
  const spent = rc.gasUsed * 2n * GWEI;
  const paid = events(rc).find((e) => e.name === 'Refunded').args.amount;
  assert.ok(paid >= spent, `repaid at least the fee spent: paid ${paid / (2n * GWEI)} gas, spent ${rc.gasUsed}`);
  assert.ok(after - before + spent === paid && paid - spent < 50_000n * 2n * GWEI, 'repaid about the fee, not much more');
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [1, 0]);
});

test('the gas price repaid is capped', async () => {
  const rc = await send(pool.connect(volunteer).cast(pollId, await ballot(people[1], 1), { gasPrice: 50n * GWEI, gasLimit: 2_000_000 }));
  const paid = events(rc).find((e) => e.name === 'Refunded').args.amount;
  assert.ok(paid < rc.gasUsed * 10n * GWEI, 'repaid at 5 gwei, not 50');
});

test('a refused ballot is not paid for; a limit or an empty fund skips only the refund', async () => {
  // The same choice again is refused by the voting contract: the whole delivery fails.
  await assert.rejects(pool.connect(volunteer).cast.staticCall(pollId, await ballot(people[0], 0)));
  // Changing a vote is repaid (2nd ballot of this voter) ...
  let rc = await send(pool.connect(volunteer).cast(pollId, await ballot(people[0], 1), { gasLimit: 2_000_000 }), 'change');
  assert.ok(events(rc).some((e) => e.name === 'Refunded'));
  // ... but a 3rd is over the limit: the ballot is delivered, the refund skipped.
  rc = await send(pool.connect(volunteer).cast(pollId, await ballot(people[0], 0), { gasLimit: 2_000_000 }), 'third');
  assert.equal(Number(events(rc).find((e) => e.name === 'RefundSkipped').args.reason), 1);
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [1, 1]);

  // The owner empties the fund: ballots still go through.
  await send(pool.withdraw(admin.address, await provider.getBalance(await pool.getAddress())), 'withdraw');
  rc = await send(pool.connect(volunteer).cast(pollId, await ballot(people[2], 0), { gasLimit: 2_000_000 }), 'empty');
  assert.equal(Number(events(rc).find((e) => e.name === 'RefundSkipped').args.reason), 2);
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [2, 1]);
});

test('a relayer set up with the fund delivers through it and is paid back', async () => {
  const { createRelayer } = require('../broker/relayer');
  await send(other.sendTransaction({ to: await pool.getAddress(), value: ethers.parseEther('0.5') }));
  const relay = createRelayer({ provider, signer: volunteer, voteAddress: await c.vote.getAddress(), refundsAddress: await pool.getAddress(), log: () => {} });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  try {
    const b = await ballot(people[3], 1);
    const res = await fetch(`http://127.0.0.1:${relay.address().port}/ballot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pollId: String(pollId), ballot: b }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) });
    const out = await res.json();
    assert.equal(res.status, 200, JSON.stringify(out));
    const rc = await provider.getTransactionReceipt(out.txHash);
    assert.equal(rc.to.toLowerCase(), (await pool.getAddress()).toLowerCase());
    assert.ok(events(rc).some((e) => e.name === 'Refunded'));
    assert.deepEqual((await c.vote.tally(pollId)).map(Number), [2, 2]);
  } finally {
    relay.closeAllConnections?.();
    await new Promise((r) => relay.close(r));
  }
});

test('only the owner sets limits, withdraws or hands it over', async () => {
  const name = async (p) => p.then(() => 'no revert', (e) => pool.interface.parseError(e.data)?.name);
  assert.equal(await name(pool.connect(other).setLimits.staticCall(1n, 1n, 0n, 1)), 'NotOwner');
  assert.equal(await name(pool.connect(other).withdraw.staticCall(other.address, 0n)), 'NotOwner');
  assert.equal(await name(pool.connect(other).setOwner.staticCall(other.address)), 'NotOwner');
  await send(pool.setOwner(other.address));
  assert.equal(await pool.owner(), other.address);
});
