/**
 * app/src/nyc-demo.js - the independent demo tracker of New York City's participatory budget
 * winners (The People's Money), page nyc-demo.html. Data: communities/nyc-peoples-money-demo.json,
 * bundled at build time, so the page makes no requests and loads no tracking scripts.
 */
import raw from '../../communities/nyc-peoples-money-demo.json';
import { normalize, STATUSES, statusOf, simulate, filterMandates, byBorough, usd, longDate, BOROUGHS } from './tracker.js';

const data = normalize(raw);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sims = {}; // id -> simulation record; this page only, forgotten on reload
const open = new Set(); // ids whose details are open, kept across re-renders
const view = { borough: 'all', status: 'all', q: '' };

function header() {
  const p = data.program;
  $('disclaimer').textContent = data.disclaimer;
  const listed = data.mandates.length;
  const tiles = [
    [usd(p.totalBudgetUsd), 'of the City budget decided by residents'],
    [`${p.winningProjects}`, 'winning projects announced'],
    listed >= p.winningProjects ? [`All ${listed}`, 'shown here, with official titles and amounts'] : [`${listed} of ${p.winningProjects}`, 'shown here (the rest are not yet loaded)'],
    [`${p.voters.toLocaleString('en-US')}${p.votersExact ? '' : '+'}`, 'New Yorkers voted'],
  ];
  $('tiles').innerHTML = tiles.map(([n, l]) => `<div class="tile"><div class="n">${esc(n)}</div><div class="l">${esc(l)}</div></div>`).join('');
  $('cycle').textContent = `Cycle ${p.cycle} · winners announced ${longDate(p.winnersAnnounced)} · data checked ${longDate(p.checked)}`;
  $('quality').textContent = p.dataQuality;
  $('not-loaded').textContent = data.notLoadedNote || '';
  $('sources').innerHTML = p.sources.map((s) => `<li><a href="${esc(s.url)}" rel="noopener">${esc(s.label)}</a> <span class="meta">(checked ${esc(longDate(p.checked))})</span></li>`).join('');
}

function filters() {
  const bs = ['all', ...BOROUGHS.filter((b) => data.mandates.some((m) => m.borough === b))];
  $('borough-filters').innerHTML = bs
    .map((b) => `<button type="button" data-b="${esc(b)}" aria-pressed="${view.borough === b}">${b === 'all' ? 'All boroughs' : esc(b)}</button>`)
    .join('');
  $('borough-filters').querySelectorAll('button').forEach((el) => (el.onclick = () => { view.borough = el.dataset.b; render(); }));
}

function chip(key) {
  const s = STATUSES[key];
  return `<span class="tchip ${s.tone}">${esc(s.label)}</span>`;
}

function card(m) {
  const sim = sims[m.id];
  const key = statusOf(sim);
  const v = m.verifiers;
  const approvals = sim ? sim.approvals.length : 0;
  const rejections = sim ? sim.rejections.length : 0;
  const delivered = sim?.delivered;
  const log = sim?.evidence?.length
    ? `<ol class="evlog">${sim.evidence.map((e) => `<li><span class="meta">${esc(e.at)}</span> ${esc(e.text)}</li>`).join('')}</ol>`
    : '<p class="muted">No evidence submitted yet.</p>';
  const panel = v.panel
    .map((name, i) => {
      const st = delivered && i >= approvals + rejections ? 'not needed' : i < approvals ? 'approved' : i < approvals + rejections ? 'rejected' : 'waiting';
      return `<li><span>${esc(name)}</span> <span class="meta">${st}</span></li>`;
    })
    .join('');
  const canCheck = sim?.evidence?.length && !delivered && approvals + rejections < v.panel.length;
  return `<article class="card proj" id="p-${esc(m.id)}" aria-labelledby="t-${esc(m.id)}">
    <div class="phead">
      <h3 id="t-${esc(m.id)}">${esc(m.title)}${m.titleExact ? '' : ' <span class="meta">(description, not the official title)</span>'}</h3>
      <span role="status" aria-label="Status">${chip(key)}</span>
    </div>
    <p>${esc(m.description || '')}</p>
    <dl class="facts">
      <div><dt>Amount</dt><dd>${esc(usd(m.amountUsd))}${m.amountUsd != null && !m.amountConfirmed ? ' <span class="meta">(unconfirmed)</span>' : ''}</dd></div>
      <div><dt>Deadline</dt><dd>${esc(longDate(m.deadline))} <span class="meta">(${m.deadlineOfficial ? 'end of implementation period' : 'illustrative'})</span></dd></div>
      <div><dt>Checks</dt><dd>${v.threshold} of ${v.of} verifiers</dd></div>
    </dl>
    <details data-id="${esc(m.id)}"${open.has(m.id) ? ' open' : ''}>
      <summary>Details, evidence and verifiers</summary>
      <h4>What was decided</h4>
      <p>Residents of ${esc(m.borough)} voted to fund this project in cycle ${esc(m.cycle)} of The People's Money.</p>
      <h4>Responsible party</h4>
      <p>${esc(m.responsible)}.</p>
      <h4>Deadline and milestones</h4>
      <p>${esc(longDate(m.deadline))}. <span class="meta">${esc(m.deadlineNote)}</span></p>
      <ol>${m.milestones.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ol>
      <h4>Success criteria</h4>
      <ul>${m.criteria.map((c) => `<li>${esc(c.text)}${c.required ? '' : ' <span class="meta">(optional)</span>'}</li>`).join('')}</ul>
      <h4>Evidence log</h4>
      ${log}
      <h4>Verifier panel</h4>
      <p class="meta">Needs ${v.threshold} of ${v.of} independent verifiers to agree. Panel members here are placeholders.</p>
      <ul class="panel">${panel}</ul>
      <h4>Try the flow (simulation)</h4>
      <p class="meta">Runs in this page only and is forgotten when you reload. It does not describe the real project.</p>
      <div class="row sim" role="group" aria-label="Simulate this project's accountability flow">
        <button type="button" data-step="submit" data-id="${esc(m.id)}"${delivered ? ' disabled' : ''}>Agency posts evidence</button>
        <button type="button" data-step="approve" data-id="${esc(m.id)}"${canCheck ? '' : ' disabled'}>Next verifier approves</button>
        <button type="button" data-step="reject" data-id="${esc(m.id)}"${canCheck ? '' : ' disabled'}>Next verifier rejects</button>
        <button type="button" data-step="deadline" data-id="${esc(m.id)}"${delivered || sim?.overdue ? ' disabled' : ''}>Let the deadline pass</button>
        <button type="button" data-step="reset" data-id="${esc(m.id)}"${sim ? '' : ' disabled'}>Reset</button>
      </div>
      <h4>Flag a problem</h4>
      <form class="flag" data-id="${esc(m.id)}">
        <label for="f-${esc(m.id)}">What looks wrong? (demo: nothing is sent)</label>
        <textarea id="f-${esc(m.id)}" rows="2" maxlength="500"></textarea>
        <button type="submit">Flag it</button>
        <p class="meta" role="status" aria-live="polite"></p>
      </form>
      <h4>Source</h4>
      <p><a href="${esc(m.source)}" rel="noopener">${esc(m.source)}</a> <span class="meta">(checked ${esc(longDate(m.checked))})</span></p>
      ${m.amountNote ? `<p class="meta">${esc(m.amountNote)}</p>` : ''}
    </details>
  </article>`;
}

function render() {
  filters();
  const list = filterMandates(data.mandates, view, sims);
  const groups = byBorough(list);
  $('count').textContent = `${list.length} project${list.length === 1 ? '' : 's'} shown`;
  const voters = data.program.votersByBorough || {};
  $('projects').innerHTML = groups.length
    ? groups
        .map(
          (g) => `<section aria-labelledby="b-${esc(g.borough.replace(/\s/g, '-'))}">
        <h2 id="b-${esc(g.borough.replace(/\s/g, '-'))}">${esc(g.borough)}${voters[g.borough] ? ` <span class="meta">· ${voters[g.borough].toLocaleString('en-US')} voters</span>` : ''}</h2>
        ${g.mandates.map(card).join('')}
      </section>`,
        )
        .join('')
    : '<p class="muted">No projects match these filters.</p>';
  $('projects').querySelectorAll('details').forEach((d) => d.addEventListener('toggle', () => (d.open ? open.add(d.dataset.id) : open.delete(d.dataset.id))));
  $('projects').querySelectorAll('button[data-step]').forEach((b) => (b.onclick = () => step(b.dataset.id, b.dataset.step)));
  $('projects').querySelectorAll('form.flag').forEach((f) =>
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      f.querySelector('[role=status]').textContent = f.querySelector('textarea').value.trim()
        ? 'Demo only: nothing was sent. In a live tracker your flag would be posted publicly next to this project, and the verifiers would have to respond.'
        : 'Write what looks wrong first.';
    }),
  );
}

function step(id, what) {
  const m = data.mandates.find((x) => x.id === id);
  if (what === 'reset') delete sims[id];
  else sims[id] = simulate(sims[id], m, what).sim;
  render();
  const again = document.querySelector(`#p-${CSS.escape(id)} button[data-step="${what}"]`);
  (again && !again.disabled ? again : document.querySelector(`#p-${CSS.escape(id)} summary`))?.focus();
  $('live').textContent = `${m.title}: ${STATUSES[statusOf(sims[id])].label}`;
}

$('status-filter').innerHTML = `<option value="all">All statuses</option>${Object.entries(STATUSES).map(([k, s]) => `<option value="${k}">${esc(s.label)}</option>`).join('')}`;
$('status-filter').onchange = (e) => { view.status = e.target.value; render(); };
$('search').oninput = (e) => { view.q = e.target.value; render(); };
header();
render();
