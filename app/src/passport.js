/**
 * app/src/passport.js - "Join with your passport" (ZKPassport; experimental, not audited).
 *
 * A request to the ZKPassport app on the person's phone: a QR code to scan, or a link on the phone
 * itself. The app reads the passport's chip and proves only "over 18" (and a nationality, if the
 * community asks), bound to this voter code, for this website and this community. The proofs go to
 * the sign-up service, which checks them itself (services/identity/passport.js) and adds the voter
 * code once per passport. The library loads only when this is used.
 */
import QRCode from 'qrcode';
import { ICAO_CHIP, scopeFor, bindingFor, settingsOf, buildQuery } from '../../client/passport.js';
import { ownershipProof } from '../../client/enrol.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The option on the join screen. ctx: { state, status, onJoined } */
export function renderPassportOption(box, ctx) {
  const { state } = ctx;
  const url = state.config.identityService;
  if (!box || !url || !state.config.passport || !state.identity) return;
  const { minAge, nationalities } = settingsOf(state.config);
  box.innerHTML = `<div class="card stack"><p style="margin:0"><strong>Join with your passport</strong> <span class="chip">experimental</span></p>
    <p class="note">With the free ZKPassport app, your phone reads your passport’s chip and proves only that you are over ${minAge}${nationalities.length ? ' and of an eligible nationality' : ''}. Your name, passport number, photo and birth date never leave your phone. Each passport can join this community once.</p>
    <button class="primary" id="btn-passport">Join with my passport</button>
    <div id="passport-qr"></div>
    <p class="note">ZKPassport’s proofs are new and not yet independently audited. Passports and ID cards with a chip only.</p>
    <p class="status" id="passport-status" role="status"></p></div>`;
  let cancel = null;
  box.querySelector('#btn-passport').onclick = async () => {
    const st = box.querySelector('#passport-status');
    const say = (t, kind = '') => ctx.status(st, t, kind);
    cancel?.();
    try {
      say('Preparing the request…');
      const { ZKPassport } = await import('@zkpassport/sdk');
      const zk = new ZKPassport(location.hostname);
      const slug = state.config.communitySlug || '';
      const binding = await bindingFor(slug, String(state.identity.commitment));
      const builder = await zk.request({ name: 'Promissa', logo: new URL('icons/icon-192.png', location.href).href, purpose: `Join ${state.config.communityName || 'this community'}: only that you are over ${minAge}`, scope: scopeFor(slug), allowedVerificationMethods: [ICAO_CHIP] });
      const req = buildQuery(builder, settingsOf(state.config), binding);
      cancel = () => zk.cancelRequest(req.requestId);
      const qr = box.querySelector('#passport-qr');
      qr.innerHTML = `<p>Scan this with the ZKPassport app, or on this phone: <a class="button" href="${esc(req.url)}" target="_blank" rel="noopener">Open in ZKPassport</a></p><canvas style="background:#fff;padding:8px;border-radius:12px;max-width:100%"></canvas>`;
      await QRCode.toCanvas(qr.querySelector('canvas'), req.url, { errorCorrectionLevel: 'M', margin: 2, width: 280 });
      say('Waiting for your phone…');
      req.onRequestReceived(() => say('Your phone has the request: confirm it in the ZKPassport app.'));
      req.onGeneratingProof(() => say('Making the proof on your phone. This can take a minute.'));
      req.onReject(() => say('You declined on your phone.', 'error'));
      req.onError((e) => say(`The ZKPassport app couldn’t make the proof: ${e}`, 'error'));
      req.onBridgeConnectionLost?.(() => say('Lost the connection to your phone. Try again.', 'error'));
      req.onSuccess(async ({ proofs, result }) => {
        qr.innerHTML = '';
        say('Checking the proof…');
        const res = await fetch(`${url.replace(/\/+$/, '')}/passport/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ownershipProof({ serviceUrl: url, identity: state.identity }), proofs, result }) });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
          say(out.error || `The service answered ${res.status}.`, 'error');
          return false;
        }
        say('Joined: your passport showed you are eligible. Nothing else was shared.', 'ok');
        ctx.onJoined?.();
        return true;
      });
    } catch (e) {
      say(e.message || String(e), 'error');
    }
  };
}
