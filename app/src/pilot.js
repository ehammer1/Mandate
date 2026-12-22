/**
 * app/src/pilot.js - the guided city pilot checklist (client/pilot.js has the steps).
 *
 *   #demo           the checklist on the demo community (anyone; progress stays on this device)
 *   #pilot=<code>   the same for a city team: "done" and "I'm stuck" are also counted,
 *                   anonymously, for the pilot's owner (services/identity/pilot.js)
 *
 * Progress is remembered on this device only. Nothing about the person is sent: a pilot event is
 * just the pilot's code, the step and done/stuck (with an optional short note they type).
 */
import { STEPS, readPilotHash, cleanNote } from '../../client/pilot.js';
import { testimoniaUrl } from './testimonia.js';

const KEY = 'promissa-pilot';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
}
function store(v) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* private window: progress just isn't remembered */
  }
}

/** The pilot this visit is in (from the link, else remembered), or null. Also handles #demo off the demo community. */
export function pilotFromLocation(cfg) {
  const fromHash = readPilotHash(location.hash);
  if (fromHash?.mode === 'demo' && new URLSearchParams(location.search).get('org') !== 'demo' && cfg?.communitySlug !== 'demo') {
    location.replace(`${location.pathname}?org=demo#demo`); // the walkthrough runs on the demo community
    return null;
  }
  const saved = load();
  if (fromHash) {
    const next = saved && saved.mode === fromHash.mode && saved.code === fromHash.code ? saved : { ...fromHash, done: {}, open: true };
    store(next);
    return next;
  }
  return saved && !saved.closed ? saved : null;
}

async function report(cfg, p, step, kind, note = '') {
  if (p.mode !== 'pilot' || !cfg.identityService) return;
  try {
    await fetch(`${cfg.identityService.replace(/\/+$/, '')}/pilot/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: p.code, step, kind, note: cleanNote(note) }) });
  } catch {
    /* the count is lost; the checklist still works */
  }
}

/** Draw the checklist (a card fixed at the bottom of the screen) for the current pilot. */
export function renderPilot(cfg, p) {
  if (!p) return;
  let box = document.getElementById('pilot-card');
  if (!box) {
    box = document.createElement('aside');
    box.id = 'pilot-card';
    box.setAttribute('aria-label', 'Pilot checklist');
    box.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:50;max-width:560px;margin:0 auto;max-height:70vh;overflow:auto;box-shadow:0 4px 24px rgba(0,0,0,.25)';
    box.className = 'card stack';
    document.body.append(box);
  }
  const done = STEPS.filter((s) => p.done[s.id]).length;
  const linkFor = (s) => (s.link === 'testimonia' ? testimoniaUrl(cfg) : s.link);
  box.innerHTML = `<div class="row" style="justify-content:space-between;align-items:center;gap:8px">
      <strong>${p.mode === 'pilot' ? `Pilot: ${esc(p.code)}` : 'Try Promissa'} · ${done} of ${STEPS.length}</strong>
      <span><button id="pilot-toggle">${p.open ? 'Hide' : 'Show'}</button> <button id="pilot-close" aria-label="Close the checklist">✕</button></span>
    </div>
    ${p.open ? `<ol style="margin:0;padding-left:20px" class="stack">${STEPS.map((s) => `<li data-step="${s.id}">
        <strong${p.done[s.id] ? ' style="text-decoration:line-through"' : ''}>${esc(s.title)}</strong>
        <p class="note" style="margin:4px 0">${esc(s.how)}</p>
        <span class="row" style="gap:6px;flex-wrap:wrap">
          ${s.link ? `<a class="button" href="${esc(linkFor(s))}" target="_blank" rel="noopener">Show me</a>` : `<button data-act="show">Show me</button>`}
          <button data-act="done">${p.done[s.id] ? 'Not done yet' : 'Done'}</button>
          <button data-act="stuck">I’m stuck</button>
        </span>
        <div data-stuck hidden class="stack"><label>What got in the way? (optional; don’t include names)<input type="text" maxlength="200" data-note /></label><button data-act="send">Send</button></div>
      </li>`).join('')}</ol>
      ${p.mode === 'pilot' ? '<p class="note" style="margin:0">Only “done” and “stuck” counts (and notes you type) go to the pilot’s organizer. Nothing identifies you.</p>' : ''}` : ''}
    <p class="status" id="pilot-status" role="status"></p>`;
  const save = () => (store(p), renderPilot(cfg, p));
  box.querySelector('#pilot-toggle').onclick = () => ((p.open = !p.open), save());
  box.querySelector('#pilot-close').onclick = () => {
    p.closed = true;
    store(p);
    box.remove();
  };
  for (const li of box.querySelectorAll('li[data-step]')) {
    const step = STEPS.find((s) => s.id === li.dataset.step);
    li.querySelector('[data-act="show"]')?.addEventListener('click', () => {
      const nav = document.getElementById(step.nav);
      const st = box.querySelector('#pilot-status');
      if (nav && !nav.hidden) nav.click();
      else st.textContent = step.id === 'clerk' ? 'The Clerk desk shows for accounts the council made clerks. In the demo, ask the organizer to make you one.' : 'Sign in first: it appears in the menu once you have joined.';
    });
    li.querySelector('[data-act="done"]').onclick = () => {
      const now = !p.done[step.id];
      p.done[step.id] = now;
      if (now) report(cfg, p, step.id, 'done');
      save();
    };
    li.querySelector('[data-act="stuck"]').onclick = () => {
      li.querySelector('[data-stuck]').hidden = false;
      li.querySelector('[data-note]').focus();
    };
    li.querySelector('[data-act="send"]').onclick = async () => {
      await report(cfg, p, step.id, 'stuck', li.querySelector('[data-note]').value);
      li.querySelector('[data-stuck]').hidden = true;
      box.querySelector('#pilot-status').textContent = p.mode === 'pilot' ? 'Thanks: the organizer will see where people get stuck.' : 'Thanks. In the demo nothing is sent; tell us at the Help screen.';
    };
  }
}

export function startPilot(cfg) {
  if (typeof document === 'undefined') return;
  const p = pilotFromLocation(cfg);
  if (p) renderPilot(cfg, p);
  window.addEventListener('hashchange', () => {
    const q = pilotFromLocation(cfg);
    if (q) renderPilot(cfg, q);
  });
}
