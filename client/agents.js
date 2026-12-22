/**
 * client/agents.js - AI agents working on a mandate: what the responsible party states about them.
 *
 * The party responsible for a mandate can say, in a progress update, that an AI agent works on it:
 * its name, who runs it, what it may and may not do for this mandate, and a link to the agent's
 * own signed records (for example on Testimonia, where anyone can check them). Later updates can
 * report work the agent did, or say the agent has stopped.
 *
 * This is the responsible party's statement, shown as such. Promissa only shows it and links out:
 * it doesn't check, score or block agents. An agent never votes, signs petitions or counts as a
 * resident, and its work is never a resident's sign-off. Residents who object use the usual
 * powers: a petition and a poll to revise the mandate or remove a power; the responsible party
 * then acts on the result.
 */
'use strict';

const FORMAT = 'promissa-mandate-agent/1';
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Check and tidy a declaration typed by the responsible party; throws with a plain message. */
function agentDeclaration({ name, operator, may, mayNot = '', records = '' }) {
  const out = { format: FORMAT, name: clip(name, 80), operator: clip(operator, 120), may: clip(may, 600), mayNot: clip(mayNot, 600), records: clip(records, 2000) };
  if (!out.name) throw new Error('Name the AI agent.');
  if (!out.operator) throw new Error('Say who runs the agent (a company or person).');
  if (!out.may) throw new Error('Say what the agent may do for this mandate.');
  if (out.records) {
    let u;
    try {
      u = new URL(out.records);
    } catch {
      throw new Error('The link to the agent’s records must be a web address (https://…).');
    }
    if (u.protocol !== 'https:') throw new Error('The link to the agent’s records must start with https://');
  }
  return out;
}

/** A link that opens the agent's signed records (JSON) on Testimonia's checker. */
function proofLink(testimoniaBase, recordJson) {
  const text = typeof recordJson === 'string' ? recordJson : JSON.stringify(recordJson);
  const raw = typeof Buffer !== 'undefined' ? Buffer.from(text, 'utf8').toString('base64') : btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const b64 = raw.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${String(testimoniaBase).replace(/#.*$/, '').replace(/\/*$/, '/')}#proof=${b64}`;
}

/**
 * The agent the mandate's updates currently declare, or null: the latest declaration wins, and
 * an update marked `agentStopped` ends it. `docs` are the updates' documents, oldest first.
 */
function currentAgent(docs) {
  let agent = null;
  for (const d of docs || []) {
    if (d?.agentStopped) agent = null;
    else if (d?.agent?.format === FORMAT) {
      try {
        agent = agentDeclaration(d.agent);
      } catch {
        /* a malformed declaration is ignored */
      }
    }
  }
  return agent;
}

/** Whether a records link opens on the given Testimonia site (to label it "Check on Testimonia"). */
function isTestimoniaLink(url, testimoniaBase) {
  try {
    const a = new URL(url).hostname.replace(/^www\./, '');
    const b = new URL(testimoniaBase).hostname.replace(/^www\./, '');
    return a === b;
  } catch {
    return false;
  }
}

module.exports = { FORMAT, agentDeclaration, proofLink, currentAgent, isTestimoniaLink };
