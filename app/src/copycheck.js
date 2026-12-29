/**
 * app/src/copycheck.js - "Is this copy of Promissa the published one?" (on the Is this real? page).
 * In the visitor's own browser: hashes every file of the copy they are using, compares each with
 * the copy's release.json, and compares that release with the record on the repository's
 * "releases" branch on GitHub, which the website's host can't change. Same rules as
 * scripts/check-copy.js and scripts/release-manifest.js.
 */

export const REFERENCE = 'https://raw.githubusercontent.com/ehammer1/Mandate/releases/release.json';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data) => hex(await crypto.subtle.digest('SHA-256', data));

/** The root fingerprint over a file list, as scripts/release-manifest.js computes it. */
export const rootOf = (files) => sha256(new TextEncoder().encode(Object.keys(files).sort().map((p) => `${files[p]}  ${p}\n`).join('')));

async function wellFormed(m) {
  return !!m && m.format === 'promissa-release/1' && typeof m.files === 'object' && /^[0-9a-f]{64}$/.test(m.root || '') && (await rootOf(m.files)) === m.root;
}

/** Checks the copy at base (default: this one). onProgress(done, total) while hashing. */
export async function checkThisCopy({ base = new URL('./', location.href).href, reference = REFERENCE, onProgress = () => {} } = {}) {
  const res = await fetch(new URL('release.json', base), { cache: 'no-store' }).catch(() => null);
  const m = res?.ok ? await res.json().catch(() => null) : null;
  if (!(await wellFormed(m))) return { ok: false, noRelease: true };
  let ref = 'unavailable';
  try {
    const r = await (await fetch(reference, { cache: 'no-store' })).json();
    ref = (await wellFormed(r)) && r.root === m.root ? 'same' : 'different';
  } catch {
    /* GitHub can't be reached from here: say so */
  }
  const entries = Object.entries(m.files);
  const changed = [];
  let done = 0;
  for (const [rel, want] of entries) {
    try {
      const r = await fetch(new URL(rel.split('/').map(encodeURIComponent).join('/'), base), { cache: 'no-store' });
      if (!r.ok || (await sha256(await r.arrayBuffer())) !== want) changed.push(rel);
    } catch {
      changed.push(rel);
    }
    onProgress(++done, entries.length);
  }
  return { ok: !changed.length && ref !== 'different', release: m.root, version: m.version, files: entries.length, changed, reference: ref };
}

/** The card on the Is this real? page. */
export function renderCopyCheck(box, esc) {
  if (!box) return;
  box.innerHTML = `<h2>Is this copy of Promissa the published one?</h2>
    <p>Promissa can be hosted anywhere. This checks, on your device, that every file of the copy you are using matches the published release, and that the release matches the record kept on GitHub.</p>
    <button type="button" id="btn-copy-check">Check this copy</button>
    <p class="status" id="copy-check-status" role="status" aria-live="polite"></p>`;
  const st = box.querySelector('#copy-check-status');
  box.querySelector('#btn-copy-check').onclick = async () => {
    st.className = 'status';
    st.textContent = 'Checking…';
    const r = await checkThisCopy({ onProgress: (d, n) => (st.textContent = `Checking file ${d} of ${n}…`) });
    if (r.noRelease) return void ((st.className = 'status warn'), (st.textContent = 'This copy has no release record (release.json), so it can’t be checked. A copy for testing or one being built may not have one.'));
    const short = `${r.release.slice(0, 16)}…`;
    const refLine = r.reference === 'same' ? 'It matches the release recorded on GitHub.' : r.reference === 'different' ? 'It does NOT match the release recorded on GitHub.' : 'GitHub couldn’t be reached, so only the files were checked against this copy’s own record.';
    st.className = `status ${r.ok ? 'ok' : 'error'}`;
    st.innerHTML = r.ok
      ? `This copy is the published release, unchanged: all ${r.files} files match. ${esc(refLine)} <span class="code">${esc(short)}</span>`
      : `This copy is not the published release. ${esc(refLine)}${r.changed.length ? ` Files that differ: ${r.changed.slice(0, 5).map(esc).join(', ')}${r.changed.length > 5 ? ` and ${r.changed.length - 5} more` : ''}.` : ''} Use the app at promissa.org instead.`;
  };
}
