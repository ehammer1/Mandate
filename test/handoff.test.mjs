// Evidence from Testimonia, tab to tab: only messages from Testimonia's own address are taken, in
// the expected shape, within limits; words to paste come in the link (#evidence=).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptMessage, decodeEvidence, testimoniaOrigins, receivedFiles } from '../app/src/handoff.js';

const origins = testimoniaOrigins({});
const msg = (origin, data) => ({ origin, data });
const file = (name, type, n = 4) => ({ name, type, bytes: new Uint8Array(n).fill(7).buffer });

test("Testimonia's address, with and without www", () => {
  assert.deepEqual(origins, ['https://testimonia.dev', 'https://www.testimonia.dev']);
  assert.deepEqual(testimoniaOrigins({ testimoniaUrl: 'https://www.t.example/app/' }), ['https://www.t.example', 'https://t.example']);
});

test('only well-formed hand-offs from Testimonia are kept', () => {
  assert.equal(acceptMessage(msg('https://evil.example', { type: 'testimonia-evidence/1', files: [file('a.png', 'image/png')] }), origins), false);
  assert.equal(acceptMessage(msg(origins[0], { type: 'other', files: [file('a.png', 'image/png')] }), origins), false);
  assert.equal(acceptMessage(msg(origins[0], { type: 'testimonia-evidence/1', files: [{ name: 'x', type: 'image/png', bytes: 'not bytes' }] }), origins), false);
  assert.equal(acceptMessage(msg(origins[0], { type: 'testimonia-evidence/1', files: [file('../../evil name?.png', 'image/png'), file('r.json', 'application/json')] }), origins), true);
  assert.deepEqual(receivedFiles().map((f) => [f.name, f.type, f.bytes.length]), [['.._.._evil name_.png', 'image/png', 4], ['r.json', 'application/json', 4]]);
  const many = Array.from({ length: 15 }, (_, i) => file(`f${i}.png`, 'image/png'));
  assert.equal(acceptMessage(msg(origins[1], { type: 'testimonia-evidence/1', files: many }), origins), true);
  assert.equal(receivedFiles().length, 10); // at most ten at once
});

test('words to paste: base64url UTF-8 text in the link', () => {
  const text = 'Evidence from Testimonia: “drain.jpg” ✓';
  assert.equal(decodeEvidence(`#evidence=${Buffer.from(text).toString('base64url')}`), text);
  assert.equal(decodeEvidence('#evidence=***'), '');
  assert.equal(decodeEvidence('#poll-3'), '');
});
