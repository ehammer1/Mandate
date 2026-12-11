/**
 * app/src/handoff.js - files handed over from Testimonia, browser to browser.
 *
 * Testimonia opens Promissa at #from=testimonia and waits for { type: 'promissa-ready/1' }; it then
 * posts { type: 'testimonia-evidence/1', files: [{ name, type, bytes }] }: a sealed file with its
 * record (and, for an edited copy, its original with that record too), or a sealed report PDF
 * from a content check ("Ask for a review on Promissa"). Nothing goes through a server. The files
 * stay in this tab only, until the person adds them to a mandate, petition, proposal or review
 * ("Add the files from Testimonia" in any file picker), where they are uploaded unchanged, so their
 * seals still check.
 *
 * Without a hand-off, Testimonia can open #evidence=<base64url text>: words to paste into the
 * evidence box (and links to files already stored). They are shown here, ready to copy.
 */
import { testimoniaUrl } from './testimonia.js';

const MAX_FILES = 10;
const MAX_BYTES = 30 * 1024 * 1024;
let received = [];
let evidenceText = '';

/** Where Testimonia's tab may write from: its own address (and its www. form). */
export function testimoniaOrigins(cfg) {
  const o = new URL(testimoniaUrl(cfg)).origin;
  const u = new URL(o);
  return [o, u.hostname.startsWith('www.') ? `${u.protocol}//${u.hostname.slice(4)}` : `${u.protocol}//www.${u.hostname}`];
}

/** Files waiting to be added: [{ name, type, bytes: Uint8Array }]. */
export const receivedFiles = () => received;
export const clearReceived = () => {
  received = [];
  document.dispatchEvent(new CustomEvent('testimonia-files'));
};
export const handedEvidenceText = () => evidenceText;

/** A message from Testimonia's tab: kept only if it is from Testimonia and well formed. */
export function acceptMessage(e, origins) {
  if (!origins.includes(e.origin) || e.data?.type !== 'testimonia-evidence/1' || !Array.isArray(e.data.files)) return false;
  const files = e.data.files
    .slice(0, MAX_FILES)
    .filter((f) => f && typeof f.name === 'string' && f.bytes instanceof ArrayBuffer && f.bytes.byteLength > 0 && f.bytes.byteLength <= MAX_BYTES)
    .map((f) => ({ name: f.name.replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'file', type: String(f.type || 'application/octet-stream').slice(0, 80), bytes: new Uint8Array(f.bytes) }));
  if (!files.length) return false;
  received = files;
  return true;
}

/** Decode #evidence=<base64url of UTF-8 text>. */
export function decodeEvidence(hash) {
  const m = /^#evidence=([A-Za-z0-9_-]+)$/.exec(hash || '');
  if (!m) return '';
  try {
    const b = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))).slice(0, 8000);
  } catch {
    return '';
  }
}

/** Start listening (call at page start, before signing in: Testimonia waits only 45 seconds). */
export function startHandoff(cfg, { onFiles, onText } = {}) {
  if (typeof window === 'undefined') return;
  const text = decodeEvidence(location.hash);
  if (text) {
    evidenceText = text;
    history.replaceState(null, '', location.pathname + location.search);
    onText?.(text);
  }
  if (location.hash !== '#from=testimonia' || !window.opener) return;
  history.replaceState(null, '', location.pathname + location.search);
  const origins = testimoniaOrigins(cfg);
  window.addEventListener('message', (e) => {
    if (e.source !== window.opener || !acceptMessage(e, origins)) return;
    document.dispatchEvent(new CustomEvent('testimonia-files'));
    onFiles?.(received);
  });
  for (const o of origins) {
    try {
      window.opener.postMessage({ type: 'promissa-ready/1' }, o);
    } catch {
      /* the other address */
    }
  }
}
