/**
 * client/deployables.js - contracts a community can add or replace on its own, from the Admin
 * screen (with the admin's own wallet) or with scripts/deploy-contract.js. Each one: what it is,
 * its constructor's arguments from the community's config, and what to do next.
 */
'use strict';

const GWEI = 10n ** 9n;
const ETHER = 10n ** 18n;

/** Ballot-refund limits: enough for a ballot on Base at normal prices, with room for busy times. */
const REFUND_LIMITS = { maxGasPrice: GWEI / 2n, maxRefund: (5n * ETHER) / 10_000n, extraPerBallot: (2n * ETHER) / 100_000n, refundsPerVoter: 3 };

const DEPLOYABLES = {
  feedback: {
    artifact: 'Feedback',
    title: 'Feedback (comments, ratings, petitions for a vote)',
    cfgKey: 'feedbackAddress',
    depKey: 'feedback',
    needsPollRole: true, // petitions open their own polls
    args: (a) => [a.identity, a.vote, a.charter],
    next: 'The council gives the new address “Can open polls”, so petitions open their polls by themselves. Then the app is switched to it.',
  },
  refunds: {
    artifact: 'BallotRefunds',
    title: 'Ballot refund fund (pays relayers back)',
    cfgKey: 'refundsAddress',
    depKey: 'refunds',
    needsPollRole: false,
    args: (a) => [a.vote, a.council, REFUND_LIMITS.maxGasPrice, REFUND_LIMITS.maxRefund, REFUND_LIMITS.extraPerBallot, REFUND_LIMITS.refundsPerVoter],
    next: 'Send Base ETH to the new address to fund it. Then the app is switched to it, and relayers deliver through it.',
  },
};

/** The addresses a constructor needs, from an app config (…Address keys). */
function addressesFromConfig(cfg) {
  return { identity: cfg.identityAddress, vote: cfg.voteAddress, charter: cfg.charterAddress, council: cfg.councilAddress };
}

module.exports = { DEPLOYABLES, REFUND_LIMITS, addressesFromConfig };
