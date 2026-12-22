/**
 * services/identity/pilot.js - city pilots: counts of "done" and "I'm stuck" per step, and a
 * morning summary for each pilot's owner.
 *
 *   PILOTS="springfield=clerk@springfield.gov;metro=it@metro.example"   (code=owner email)
 *   PILOT_STATE_FILE=/var/data/pilots.json   optional: keep the counts across restarts
 *
 * Only counts and short "stuck" notes are kept, per pilot and step: no voter codes, addresses,
 * names or IP addresses. The owner reads the summary at /pilot/summary?code=…&key=… (the key is
 * in each morning email) or gets it by email each morning.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { STEPS, STEP_IDS, PILOT_RE, cleanNote } = require('../../client/pilot');

const MAX_NOTES = 50; // per pilot and step, newest kept

/** "a=x@y;b=z@w" -> { a: { owner: 'x@y' }, … } (bad entries are skipped). */
function parsePilots(text) {
  const out = {};
  for (const part of String(text || '').split(/[;\n]/)) {
    const [code, owner] = part.split('=').map((s) => (s || '').trim());
    if (PILOT_RE.test(code || '') && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner || '')) out[code] = { owner };
  }
  return out;
}

function createPilots({ pilots = {}, pepper, sender = null, stateFile = '', publicUrl = '', now = () => Date.now(), log = () => {} }) {
  if (!pepper) throw new Error('pilots need the service pepper');
  const keyFor = (code) => crypto.createHmac('sha256', pepper).update(`pilot|${code}`).digest('hex').slice(0, 24);
  const empty = () => Object.fromEntries(STEP_IDS.map((s) => [s, { done: 0, stuck: 0, notes: [] }]));
  let state = {};
  try {
    if (stateFile && fs.existsSync(stateFile)) state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    state = {};
  }
  const save = () => {
    if (!stateFile) return;
    try {
      fs.writeFileSync(stateFile, JSON.stringify(state));
    } catch (e) {
      log(`pilot: could not save (${e.message})`);
    }
  };
  const of = (code) => (state[code] ||= { steps: empty(), sentAt: 0, changedAt: 0 });

  /** POST /pilot/event { code, step, kind: 'done' | 'stuck', note? } */
  function event(body) {
    const code = String(body?.code || '');
    if (!pilots[code]) return [404, { error: 'There is no such pilot.' }];
    if (!STEP_IDS.includes(body?.step)) return [400, { error: 'Unknown step.' }];
    if (!['done', 'stuck'].includes(body?.kind)) return [400, { error: 'Say whether the step is done or stuck.' }];
    const p = of(code);
    const s = p.steps[body.step] || (p.steps[body.step] = { done: 0, stuck: 0, notes: [] });
    s[body.kind] += 1;
    const note = body.kind === 'stuck' ? cleanNote(body.note) : '';
    if (note) s.notes = [...s.notes, { at: now(), note }].slice(-MAX_NOTES);
    p.changedAt = now();
    save();
    return [200, { ok: true }];
  }

  function summaryOf(code) {
    const p = of(code);
    const steps = STEPS.map((st) => ({ id: st.id, title: st.title, ...p.steps[st.id] }));
    const stuckMost = [...steps].filter((s) => s.stuck).sort((a, b) => b.stuck - a.stuck);
    return { code, steps, stuckMost: stuckMost.map((s) => s.id), changedAt: p.changedAt };
  }

  /** GET /pilot/summary?code=…&key=… */
  function summary(code, key) {
    if (!pilots[code]) return [404, { error: 'There is no such pilot.' }];
    const want = Buffer.from(keyFor(code));
    const got = Buffer.from(String(key || ''));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return [403, { error: 'Wrong key.' }];
    return [200, summaryOf(code)];
  }

  function summaryText(code) {
    const s = summaryOf(code);
    const lines = [`Promissa pilot "${code}": where your team is.`, ''];
    for (const st of s.steps) lines.push(`- ${st.title}: ${st.done} done, ${st.stuck} stuck`);
    const notes = s.steps.flatMap((st) => st.notes.filter((n) => n.at > (state[code]?.sentAt || 0)).map((n) => `- ${st.title}: "${n.note}"`));
    if (s.stuckMost.length) lines.push('', `Most stuck: ${s.steps.find((x) => x.id === s.stuckMost[0]).title}.`);
    if (notes.length) lines.push('', 'New notes since the last summary:', ...notes);
    if (publicUrl) lines.push('', `The full summary: ${publicUrl.replace(/\/+$/, '')}/pilot/summary?code=${code}&key=${keyFor(code)}`);
    lines.push('', 'Counts only: nothing here identifies anyone.');
    return lines.join('\n');
  }

  /** Each morning: a summary to every owner whose pilot changed since the last one. */
  async function morning() {
    if (!sender) return 0;
    let sent = 0;
    for (const [code, { owner }] of Object.entries(pilots)) {
      const p = of(code);
      if (!p.changedAt || p.changedAt <= p.sentAt) continue;
      try {
        await sender.send(owner, `Promissa pilot "${code}": this morning's summary`, summaryText(code));
        p.sentAt = now();
        sent += 1;
      } catch (e) {
        log(`pilot ${code}: summary not sent (${e.message})`);
      }
    }
    save();
    return sent;
  }

  return { event, summary, summaryText, morning, keyFor, has: (code) => !!pilots[code] };
}

/** Run `morning` once a day at `hourUtc` (checked every 10 minutes). */
function scheduleMornings(pilots, { hourUtc = 13, now = () => new Date() } = {}) {
  let lastDay = '';
  const t = setInterval(() => {
    const d = now();
    const day = d.toISOString().slice(0, 10);
    if (d.getUTCHours() === hourUtc && day !== lastDay) {
      lastDay = day;
      pilots.morning().catch(() => {});
    }
  }, 600_000);
  t.unref?.();
  return t;
}

module.exports = { createPilots, parsePilots, scheduleMornings };
