// AI agents on mandates (client/agents.js): the responsible party's declaration, the latest one
// counting, stopping it, and links out to the agent's own records.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../client/agents');

test('a declaration needs a name, who runs it and what it may do; records only over https', () => {
  const d = A.agentDeclaration({ name: '  SignalBot ', operator: 'Acme Civic AI', may: 'schedule crews', records: 'https://testimonia.dev/#proof=abc' });
  assert.deepEqual(d, { format: A.FORMAT, name: 'SignalBot', operator: 'Acme Civic AI', may: 'schedule crews', mayNot: '', records: 'https://testimonia.dev/#proof=abc' });
  assert.throws(() => A.agentDeclaration({ operator: 'x', may: 'y' }), /Name the AI agent/);
  assert.throws(() => A.agentDeclaration({ name: 'x', may: 'y' }), /who runs the agent/);
  assert.throws(() => A.agentDeclaration({ name: 'x', operator: 'y' }), /may do/);
  assert.throws(() => A.agentDeclaration({ name: 'x', operator: 'y', may: 'z', records: 'javascript:alert(1)' }), /https/);
  assert.throws(() => A.agentDeclaration({ name: 'x', operator: 'y', may: 'z', records: 'not a link' }), /web address/);
  assert.equal(A.agentDeclaration({ name: 'x'.repeat(200), operator: 'y', may: 'z' }).name.length, 80);
});

test('the latest declaration counts; "stopped" ends it; malformed ones are ignored', () => {
  const one = { agent: { format: A.FORMAT, name: 'One', operator: 'A', may: 'a' } };
  const two = { agent: { format: A.FORMAT, name: 'Two', operator: 'B', may: 'b' } };
  assert.equal(A.currentAgent([]), null);
  assert.equal(A.currentAgent([{ body: 'plain update' }, one]).name, 'One');
  assert.equal(A.currentAgent([one, { body: 'x' }, two]).name, 'Two');
  assert.equal(A.currentAgent([one, { agentStopped: true }]), null);
  assert.equal(A.currentAgent([one, { agent: { format: A.FORMAT, name: '' } }]).name, 'One');
  assert.equal(A.currentAgent([{ agent: { format: 'other/1', name: 'X', operator: 'Y', may: 'Z' } }]), null);
});

test('links out to the agent’s records: a #proof= link on Testimonia, labelled only when it is Testimonia', () => {
  const rec = { kind: 'instance-certificate', agent: 'SignalBot' };
  const link = A.proofLink('https://testimonia.dev/#old', rec);
  assert.match(link, /^https:\/\/testimonia\.dev\/#proof=[A-Za-z0-9_-]+$/);
  const back = JSON.parse(Buffer.from(link.split('#proof=')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  assert.deepEqual(back, rec);
  assert.equal(A.isTestimoniaLink(link, 'https://www.testimonia.dev/'), true);
  assert.equal(A.isTestimoniaLink('https://records.example/x.json', 'https://testimonia.dev/'), false);
});
