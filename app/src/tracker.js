/**
 * app/src/tracker.js - the logic behind a read-only mandate tracker for decisions made outside
 * Promissa (for example a city's participatory budget): turns a tracker data file
 * (communities/*-demo.json, "kind": "mandate-tracker-demo") into mandates with the same parts as
 * an on-chain mandate (decision, responsible party, deadline, success criteria, evidence, N-of-M
 * verifiers), works out each one's status, and filters the list.
 *
 * Imported data never carries a real status: every project starts "Not started (demo)". The
 * other statuses appear only inside the page's local simulation, which a visitor runs on one
 * project at a time to see the flow, and which is labelled as such and forgotten on reload.
 */

export const STATUSES = {
  'not-submitted': { label: 'Not started (demo)', tone: 'muted' },
  submitted: { label: 'Evidence submitted (simulation)', tone: 'warn' },
  checking: { label: 'Being checked (simulation)', tone: 'warn' },
  delivered: { label: 'Delivered and verified (simulation)', tone: 'ok' },
  overdue: { label: 'Overdue (simulation)', tone: 'error' },
};

export const BOROUGHS = ['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island'];

/** Merge each project with the file's defaults; check the fields the page relies on. */
export function normalize(data) {
  if (!data || data.kind !== 'mandate-tracker-demo') throw new Error('not a tracker data file');
  if (!data.disclaimer) throw new Error('a tracker data file needs its disclaimer');
  const d = data.defaults || {};
  const seen = new Set();
  const mandates = (data.mandates || []).map((m) => {
    if (!m.id || !m.title || !m.borough) throw new Error(`project needs id, title and borough: ${JSON.stringify(m).slice(0, 80)}`);
    if (seen.has(m.id)) throw new Error(`duplicate project id ${m.id}`);
    seen.add(m.id);
    if (m.amountUsd != null && !(Number.isFinite(m.amountUsd) && m.amountUsd >= 0)) throw new Error(`bad amount for ${m.id}`);
    return {
      ...m,
      deadline: m.deadline || d.deadline || null,
      deadlineNote: m.deadlineNote || d.deadlineNote || '',
      deadlineOfficial: m.deadline ? Boolean(m.deadlineOfficial || /official source/i.test(m.deadlineNote || '')) : Boolean(d.deadlineOfficial),
      milestones: m.milestones || d.milestones || [],
      criteria: m.criteria || d.criteria || [],
      verifiers: m.verifiers || d.verifiers || { threshold: 1, of: 1, panel: ['Verifier (demo)'] },
      responsible: [m.agency, m.implementer ? `carried out by ${m.implementer}` : 'implementing organization not yet published'].filter(Boolean).join('; '),
    };
  });
  return { ...data, mandates };
}

/** A fresh simulation record for one project: nothing submitted, nobody has checked. */
export const blankSim = () => ({ evidence: [], approvals: [], rejections: [], overdue: false, delivered: false });

/** Status key of a project, given its simulation record (or none: the imported, real state). */
export function statusOf(sim) {
  if (!sim) return 'not-submitted';
  if (sim.delivered) return 'delivered';
  if (sim.overdue) return 'overdue';
  if (sim.approvals.length || sim.rejections.length) return 'checking';
  if (sim.evidence.length) return 'submitted';
  return 'not-submitted';
}

/** Simulation steps. Each returns a new record and a line for the project's evidence log. */
export function simulate(sim, m, step, at = new Date()) {
  const s = { ...(sim || blankSim()) };
  s.evidence = [...s.evidence];
  s.approvals = [...s.approvals];
  s.rejections = [...s.rejections];
  const stamp = at.toISOString().slice(0, 10);
  if (s.delivered) return { sim: s, line: null };
  if (step === 'submit') {
    s.evidence.push({ at: stamp, text: 'Responsible party posted evidence: progress report and spending summary (simulated).' });
    s.approvals = [];
    s.rejections = [];
    s.round = (s.round || 0) + 1;
    return { sim: s, line: s.evidence[s.evidence.length - 1] };
  }
  if (step === 'approve' || step === 'reject') {
    if (!s.evidence.length) return { sim: s, line: null };
    const panel = m.verifiers.panel;
    const done = s.approvals.length + s.rejections.length;
    if (done >= panel.length) return { sim: s, line: null };
    const who = panel[done];
    (step === 'approve' ? s.approvals : s.rejections).push(who);
    const line = { at: stamp, text: `${who} ${step === 'approve' ? 'approved: the evidence meets the required criteria' : 'rejected: criterion c2 (spending report) not shown'} (simulated).` };
    s.evidence.push(line);
    if (s.approvals.length >= m.verifiers.threshold) {
      s.delivered = true;
      s.overdue = false;
      s.evidence.push({ at: stamp, text: `${m.verifiers.threshold} of ${m.verifiers.of} verifiers agreed: delivered and verified (simulated).` });
    } else if (s.rejections.length >= m.verifiers.threshold) {
      s.evidence.push({ at: stamp, text: 'Evidence rejected; the responsible party must submit again (simulated).' });
      s.approvals = [];
      s.rejections = [];
    }
    return { sim: s, line };
  }
  if (step === 'deadline') {
    s.overdue = true;
    const line = { at: stamp, text: 'The deadline passed without verified evidence: shown as overdue (simulated).' };
    s.evidence.push(line);
    return { sim: s, line };
  }
  throw new Error(`unknown step ${step}`);
}

/** Filter by borough ("all" or a name), status key ("all" or a key) and free text. */
export function filterMandates(list, { borough = 'all', status = 'all', q = '' } = {}, sims = {}) {
  const needle = q.trim().toLowerCase();
  return list.filter(
    (m) =>
      (borough === 'all' || m.borough === borough) &&
      (status === 'all' || statusOf(sims[m.id]) === status) &&
      (!needle || `${m.title} ${m.description || ''} ${m.borough}`.toLowerCase().includes(needle)),
  );
}

/** Projects grouped by borough, in the order of BOROUGHS (then any others, alphabetically). */
export function byBorough(list) {
  const names = [...new Set(list.map((m) => m.borough))].sort((a, b) => {
    const ia = BOROUGHS.indexOf(a), ib = BOROUGHS.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return names.map((b) => ({ borough: b, mandates: list.filter((m) => m.borough === b) }));
}

export const usd = (n) => (n == null ? 'Amount not published in the sources reached' : `$${Math.round(n).toLocaleString('en-US')}`);

export function longDate(iso) {
  if (!iso) return 'not published';
  const [y, mo, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
}
