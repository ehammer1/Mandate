// Voter web app end to end in a real browser (Chromium + a virtual passkey):
// create a passkey-derived voter key, get enrolled by the clerk, vote anonymously
// through the relayer with a proof built in the browser, sign in again with the
// same passkey and see the same identity. Run: npm test (after build:app)
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const ganache = require('ganache');
const { ethers } = require('ethers');
const { chromium } = require('playwright');
const { Identity } = require('@semaphore-protocol/identity');
const { deployAll } = require('../scripts/deploy');
const { createAppServer } = require('../scripts/serve-app');
const { createRelayer } = require('../broker/relayer');
const { createIdentityService } = require('../services/identity/server');
const { createMockOidc } = require('./helpers/mock-oidc');
const { createMemorySender } = require('../services/identity/senders');
const { createEmailPolicy } = require('../services/identity/email-policy');
const mail = createMemorySender();
const postbox = require('../services/identity/mail').createMemoryMailer();
const net = require('node:net');
const fs = require('node:fs');
const collectors = [];
let appOptsRef;
let idpRef;
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const jsQR = require('jsqr');
const { voterCodeQr, parseVoterCode } = require('../client/clerk');

// A person at the clerk desk whose phone shows their voter-code QR to the desk's camera.
const scanned = new Identity('scanned-at-the-desk');
// A made-up voter roll for the desk's roll lookups.
const ROLL_KEY = 'r'.repeat(48);
const appRoll = require('../scripts/roll-import').buildRoll(
  ['VOTER_ID,FIRST_NAME,LAST_NAME,BIRTH_DATE,RES_ADDRESS,ZIP_CODE', 'OR2001,Maria,Okafor-Brown,1975-06-30,"88 River Rd",97205', 'OR2002,Sam,Lee,1990-02-14,12 Oak Ave,97206'].join('\n'),
  { key: ROLL_KEY, state: 'OR' },
);

/** A fake camera feed (Y4M video) showing a QR code, for Chromium's fake capture device. */
function qrVideo(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const W = 480, H = 480, n = qr.modules.size, scale = Math.floor((W - 80) / n), off = Math.floor((W - n * scale) / 2);
  const Y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) {
    if (!qr.modules.get(r, col)) continue;
    for (let y = 0; y < scale; y++) Y.fill(16, (off + r * scale + y) * W + off + col * scale, (off + r * scale + y) * W + off + (col + 1) * scale);
  }
  const UV = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, UV, UV]);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mandate-cam-')), 'qr.y4m');
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  return file;
}

const DAY = 86_400;
const QUESTION_CID = 'bafy' + 'q'.repeat(55);
const docHash = (s) => ethers.keccak256(ethers.toUtf8Bytes(`pepper:${s}`));

let walletAccount, rpcUrlForPage, cdpMain, authIdMain, appConfig, appIpfs;
let chain, provider, admin, clerk, relayerSigner, c, relay, app, browser, page, appUrl;
const servers = [];
const shot = async (name) => process.env.APP_SCREENSHOT_DIR && page.screenshot({ path: `${process.env.APP_SCREENSHOT_DIR}/${name}.png`, fullPage: true });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => { servers.push(srv); r(srv.address().port); }));

before(async () => {
  chain = ganache.server({ logging: { quiet: true }, wallet: { totalAccounts: 6, defaultBalance: 1000 }, chain: { hardfork: 'shanghai', allowUnlimitedContractSize: true } });
  await new Promise((r) => chain.listen(0, '127.0.0.1', r));
  const rpcUrl = `http://127.0.0.1:${chain.address().port}`;
  rpcUrlForPage = rpcUrl;
  provider = new ethers.JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1, pollingInterval: 100 });
  [admin, clerk, relayerSigner] = await Promise.all([0, 1, 2].map((i) => provider.getSigner(i)));

  ({ contracts: c } = await deployAll(admin, { seasoningDays: 30, rules: { MIN_POLL_MINUTES: 10, BINDING_QUORUM_PCT: 0, BINDING_CHECK_REQUIRED: 0, CHECK_MIN_VOTES: 1, RULE_CHANGE_MIN_MINUTES: 1440 } }));
  await (await c.identity.setIssuer(clerk.address, 1, true, 'Example City Clerk')).wait();

  relay = createRelayer({ provider, signer: relayerSigner, voteAddress: await c.vote.getAddress(), budgetAddress: await c.budget.getAddress(), feedbackAddress: await c.feedback.getAddress(), noticeBoardAddress: await c.notices.getAddress(), talliesAddress: await c.tallies.getAddress(), agendaAddress: await c.agenda.getAddress(), petitionsAddress: await c.petitions.getAddress(), log: () => {} });
  const relayPort = await listen(relay);

  const ipfs = { [QUESTION_CID]: JSON.stringify({ title: 'Publish the FY2027 line-item budget?', body: 'Every line item above $10,000, as CSV, within 30 days.', options: ['Yes', 'No'] }) };
  const appOpts = {
    ipfs,
    config: {
      rpcUrl,
      voteAddress: await c.vote.getAddress(),
      identityAddress: await c.identity.getAddress(),
      creditsAddress: await c.credits.getAddress(),
      registryAddress: await c.registry.getAddress(),
      noticeBoardAddress: await c.notices.getAddress(),
      charterAddress: await c.charter.getAddress(),
      budgetAddress: await c.budget.getAddress(),
      feedbackAddress: await c.feedback.getAddress(),
      assembliesAddress: await c.assemblies.getAddress(),
      agendaAddress: await c.agenda.getAddress(),
      petitionsAddress: await c.petitions.getAddress(),
      escrowFactoryAddress: await c.escrows.getAddress(),
      officialsAddress: await c.officials.getAddress(),
      bodiesAddress: await c.bodies.getAddress(),
      bodyRecordsAddress: await c.bodyRecords.getAddress(),
      talliesAddress: await c.tallies.getAddress(),
      autoUnlock: false, // tests unlock by tapping; one test turns this on
      progressAddress: await c.progress.getAddress(),
      relayers: ['http://127.0.0.1:1', `http://127.0.0.1:${relayPort}`], // the first is down: tests fail-over
      artifactsBase: '/artifacts',
      chainId: Number((await provider.getNetwork()).chainId),
    },
  };
  walletAccount = (await provider.getSigner(4)).address;
  // Sign-in identity service with a mock OpenID provider ("Test Login").
  const idp = await createMockOidc({ clientId: 'mandate-app', clientSecret: 'app-secret' });
  idpRef = idp;
  servers.push(idp.server);
  const idPort = await new Promise((r) => { const t = net.createServer().listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => r(p)); }); });
  const identitySigner = await provider.getSigner(3);
  const returnOrigins = [];
  await (await c.identity.setIssuer(identitySigner.address, 0, true, 'Online sign-up')).wait();
  const idService = createIdentityService({
    providers: [{ id: 'testlogin', name: 'Test Login', issuer: idp.issuer(), clientId: 'mandate-app', clientSecret: 'app-secret', tier: 0, scope: 'openid email', requireEmailVerified: true }],
    publicUrl: `http://127.0.0.1:${idPort}`,
    pepper: 'p'.repeat(64),
    signer: identitySigner,
    identityAddress: await c.identity.getAddress(),
    allowedReturnOrigins: returnOrigins, // filled once the app's port is known
    emailSender: mail,
    emailPolicy: createEmailPolicy({ allow: 'reputable' }),
    allowInsecure: true,
    clerkAnchor: () => appOpts.config.clerkAnchor || 'id',
    appConfig: () => appOpts.config,
    askEnabled: true,
    answerQuestion: async (item, q) => ({ answer: `Asked "${q}" about "${item.title}".`, answered_by_text: !/parking/i.test(q), quotes: ['within 30 days'], model: 'claude-opus-5-5' }),
    aiHelpers: {
      draftHelp: async ({ kind, text }) => ({ title: `Clearer: ${text.slice(0, 40)}`, body: `Drafted from your notes (${kind}).`, goal: 'Done when a signalled crossing is installed.', checklist: [{ check: 'Who is responsible', ok: false, note: 'Not stated' }], questions: ['By when?'], model: 'claude-opus-5-5', label: 'Suggested by AI from your notes: edit it, it is yours' }),
      translate: async ({ text, lang }) => ({ text: `[${lang}] ${text}`, model: 'claude-opus-5-5', label: 'Machine translation by AI: the original is the official text' }),
    },
    roll: () => appRoll,
    rollKey: ROLL_KEY,
    mailer: postbox,
    mailPerIpHour: 1000,
    // Files go to a stand-in for IPFS: the app's own test server serves them back.
    uploads: require('../services/identity/uploads').createUploads({
      store: {
        pin: async (bytes, name, type) => {
          const cid = `bafy${require('crypto').createHash('sha256').update(bytes).digest('hex').slice(0, 40)}`;
          appIpfs[cid] = { type, body: Buffer.from(bytes) };
          return cid;
        },
        unpin: async (cid) => delete appIpfs[cid],
      },
      appConfig: () => appOpts.config,
      provider,
      read: async (bytes, type) => ({ kind: type === 'application/pdf' ? 'document' : 'photo', alt: 'A deep pothole on Elm Street', text: 'ELM ST', summary: 'A photo of a pothole next to a street sign.', personal_info: type !== 'application/pdf', personal_info_note: 'a car licence plate', model: 'claude-opus-5-5' }),
      adminToken: 'takedown-token',
    }),
    log: () => {},
  });
  await new Promise((r) => idService.listen(idPort, '127.0.0.1', r));
  servers.push(idService);
  appOpts.config.identityService = `http://127.0.0.1:${idPort}`;

  appConfig = appOpts.config;
  appIpfs = appOpts.ipfs;
  app = createAppServer(appOpts); // reads appOpts on every request
  appOptsRef = appOpts;
  const appPort = await listen(app);
  appOpts.config.ipfsGateway = `http://localhost:${appPort}`; // the app's own server doubles as the IPFS gateway
  appUrl = `http://localhost:${appPort}/`; // passkeys need a domain name, not an IP
  returnOrigins.push(`http://localhost:${appPort}`);

  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${qrVideo(voterCodeQr(scanned.commitment))}`] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.grantPermissions(['camera'], { origin: appUrl.replace(/\/$/, '') });
  page = await context.newPage();
  if (process.env.I18N_COLLECT) {
    // Translation check: note every piece of app text shown, on every page, for the dictionary.
    const collect = (pg) => {
      const dump = () => pg.evaluate(() => [...(window.__i18nSeen || [])]).then((k) => fs.appendFileSync(process.env.I18N_COLLECT, `${JSON.stringify(k)}\n`)).catch(() => {});
      pg.on('request', (r) => r.isNavigationRequest() && r.frame() === pg.mainFrame() && dump());
      const close = pg.close.bind(pg);
      pg.close = async (...a) => (await dump(), close(...a));
      collectors.push(dump);
      return pg;
    };
    await context.addInitScript(() => localStorage.setItem('mandate.i18n-collect', '1'));
    collect(page);
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...a) => {
      const pg = await newPage(...a);
      await pg.addInitScript(() => localStorage.setItem('mandate.i18n-collect', '1'));
      return collect(pg);
    };
  }
  // A stand-in browser wallet that announces itself the standard way (EIP-6963) and
  // forwards requests to the local chain, signing as an unlocked test account.
  await context.addInitScript(({ rpc, account }) => {
    const send = async (method, params) => {
      const res = await fetch(rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] }) });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
      return body.result;
    };
    const provider = {
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
        // Real wallets sign messages with personal_sign; the local chain offers the equivalent eth_sign.
        if (method === 'personal_sign') return send('eth_sign', [params[1], params[0]]);
        return send(method, params);
      },
      on() {},
      removeListener() {},
    };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'test-wallet', name: 'Test Wallet', icon: '', rdns: 'org.example.test' }, provider }) }));
    window.addEventListener('eip6963:requestProvider', announce);
  }, { rpc: rpcUrlForPage, account: walletAccount });
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  cdpMain = cdp;
  ({ authenticatorId: authIdMain } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  }));
});

after(async () => {
  for (const d of collectors) await d();
  await browser?.close();
  for (const s of servers) {
    s.closeAllConnections?.();
    await new Promise((r) => s.close(r));
  }
  await chain?.close();
  if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
});

test('passkey sign-up, enrollment, anonymous vote through relayer fail-over, same identity on return', async () => {
  page.on('pageerror', (e) => console.error('page error:', e.message, (e.stack || '').split('\n').slice(1, 3).join(' ').trim()));
  await page.goto(appUrl);
  await page.waitForSelector('#screen-signin:not([hidden])');
  await shot('1-sign-in');
  await page.click('#btn-create');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForFunction(() => /Not enrolled/.test(document.querySelector('#membership').textContent));

  await page.click('[data-go="screen-code"]');
  const commitment = BigInt((await page.textContent('#voter-code')).trim());
  assert.ok(commitment > 0n);
  // The QR code on screen carries exactly this voter code.
  const img = await page.evaluate(() => {
    const cv = document.querySelector('#voter-qr');
    return { w: cv.width, h: cv.height, data: Array.from(cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data) };
  });
  assert.equal(parseVoterCode(jsQR(Uint8ClampedArray.from(img.data), img.w, img.h).data), commitment);

  // The clerk checks ID at the desk and enrolls the voter code (a long-time resident: full rights at once),
  // plus two neighbours so the voter list is bigger than one.
  const longAgo = (await provider.getBlock('latest')).timestamp - 3 * 365 * DAY;
  await (await c.identity.connect(clerk).enroll(commitment, 1, docHash('DL-app'), longAgo)).wait();
  for (const [i, n] of [new Identity('n1'), new Identity('n2')].entries()) {
    await (await c.identity.connect(clerk).enroll(n.commitment, 1, docHash(`DL-n${i}`), longAgo)).wait();
  }

  // The council clerk opens a poll for residents with full voting rights.
  await (await c.vote.createPoll(await c.identity.groupId(2), 7 * DAY, 1, 2, 0, '0x', QUESTION_CID, 0)).wait();

  await page.click('#nav-polls');
  await page.waitForFunction(() => /full voting rights/.test(document.querySelector('#membership').textContent));
  await page.waitForSelector('text=Publish the FY2027 line-item budget?');
  await shot('2-poll-open');
  await page.click('#poll-1 button.choice >> text=Yes');
  await page.waitForFunction(() => /Your vote is recorded/.test(document.querySelector('#poll-status-1').textContent), null, { timeout: 120_000 });
  assert.deepEqual((await c.vote.tally(1)).map(Number), [1, 0]);
  await shot('3-voted');

  // Sign out and back in with the same passkey: same voter, and the app knows this vote was cast.
  await page.click('#btn-signout');
  await page.click('#btn-unlock');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('[data-go="screen-code"]');
  assert.equal(BigInt((await page.textContent('#voter-code')).trim()), commitment);
  await page.click('#nav-polls');
  await page.waitForSelector('#poll-1 >> text=Your vote is recorded');
  assert.equal(await page.locator('#poll-1 .choices:not(details .choices) button.choice').count(), 0); // only under "Change my vote"

  // Optional account: derived from the same passkey, but a different key from the voter key.
  await page.click('#nav-account');
  const addr = (await page.textContent('#account-address')).trim();
  assert.ok(ethers.isAddress(addr));
  await shot('4-account');
});

test('admin from the passkey account, and from a connected wallet', async () => {
  // Make the app's automatic (passkey-derived) account an admin, clerk and poll opener, and give it fee money.
  await page.click('#nav-account');
  const auto = ethers.getAddress((await page.textContent('#account-address')).trim());
  await (await c.identity.grantRole(ethers.ZeroHash, auto)).wait();
  await (await c.identity.setIssuer(auto, 1, true, 'Main Library desk')).wait();
  await (await c.vote.grantRole(await c.vote.PROPOSER_ROLE(), auto)).wait();
  await (await admin.sendTransaction({ to: auto, value: ethers.parseEther('1') })).wait();

  await page.click('#nav-polls'); // refreshes roles
  await page.waitForSelector('#nav-admin:not([hidden])');
  await page.click('#nav-admin');
  await page.waitForFunction(() => /can enroll voters/.test(document.querySelector('#admin-who').textContent));

  // The clerk desk: open it once (signs a desk session), then serve people one by one.
  await page.waitForSelector('#nav-clerk:not([hidden])');
  await page.click('#nav-clerk');
  await page.waitForSelector('text=Main Library desk');
  await page.click('#btn-clerk-open');
  await page.waitForSelector('#clerk-steps:not([hidden])');

  // A newcomer, code pasted: enrolled with full rights after a new-resident wait.
  const newcomer = new Identity('library-visitor');
  await page.fill('#clerk-code', newcomer.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.fill('#clerk-doc-region', 'ca');
  await page.fill('#clerk-doc-number', 'D1234567');
  await page.check('#clerk-new-resident');
  await page.selectOption('#clerk-residence', 'id');
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /Done: enrolled/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 60_000 });
  assert.match(await page.textContent('#clerk-result'), /from .* \(new-resident waiting period\)/);
  const m = await c.identity.members(newcomer.commitment);
  assert.equal(m.active, true);
  assert.equal(m.issuer, auto);
  assert.equal(m.tier, 1n); // new resident: verified, waiting out seasoning
  assert.notEqual(m.docHash, ethers.keccak256(ethers.toUtf8Bytes('D1234567'))); // keyed fingerprint, not a plain hash
  await shot('5-clerk-done');

  // Next person: everything about the last one is gone from the screen.
  await page.click('#btn-clerk-next');
  for (const id of ['#clerk-code', '#clerk-doc-region', '#clerk-doc-number']) assert.equal(await page.inputValue(id), '');
  assert.equal(await page.textContent('#clerk-result'), '');

  // Same ID, written differently, for a second voter code: refused before anything is sent.
  const twice = new Identity('same-id-again');
  await page.fill('#clerk-code', twice.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.fill('#clerk-doc-region', 'CA');
  await page.fill('#clerk-doc-number', 'd-123 4567');
  await page.check('#clerk-new-resident');
  await page.selectOption('#clerk-residence', 'id');
  // The same desk enrolled the first code: it is asked whether to replace it (a lost phone). No: nothing changes.
  const asked = new Promise((resolve) => page.once('dialog', (d) => (resolve(d.message()), d.dismiss())));
  await page.click('#btn-clerk-submit');
  assert.match(await asked, /already linked to an older voter code/);
  await page.waitForFunction(() => /Not replaced/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 30_000 });
  assert.equal((await c.identity.members(twice.commitment)).active, false);

  // A basic member who joined online, QR scanned with the camera: upgraded, long-time resident.
  await page.click('#btn-clerk-next');
  await (await c.identity.connect(await provider.getSigner(3)).enroll(scanned.commitment, 0, ethers.ZeroHash, 0)).wait();
  await page.click('#btn-clerk-scan');
  await page.waitForSelector('#clerk-person >> text=Basic member', { timeout: 30_000 });
  assert.equal(await page.inputValue('#clerk-code'), scanned.commitment.toString());
  assert.equal(await page.isVisible('#clerk-video'), false); // camera off once scanned
  await page.selectOption('#clerk-doc-kind', 'passport');
  await page.fill('#clerk-doc-region', 'US');
  await page.fill('#clerk-doc-number', 'P9876543');
  await page.fill('#clerk-since', '2019-05');
  await page.selectOption('#clerk-residence', 'id');
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /Done: upgraded/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 60_000 });
  assert.match(await page.textContent('#clerk-result'), /can vote in full-rights polls now/);
  assert.equal((await c.identity.members(scanned.commitment)).tier, 2n); // long-time resident: full rights at once

  // Already verified: the desk says so and offers nothing to do.
  await page.click('#btn-clerk-next');
  await page.fill('#clerk-code', voterCodeQr(scanned.commitment));
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Nothing to do');
  assert.equal(await page.isVisible('#clerk-id'), false);
  await page.click('#btn-clerk-next');

  // Open a poll from the app.
  await page.click('#nav-admin');
  const before = await c.vote.pollCount();
  await page.fill('#poll-title', 'Open the library on Sundays?');
  await page.fill('#poll-body', 'From January, 10am to 4pm.');
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /Open poll: done/.test(document.querySelector('#poll-status').textContent), null, { timeout: 60_000 });
  assert.equal(await c.vote.pollCount(), before + 1n);

  // Connect a browser wallet (announced via EIP-6963), make it a clerk from the passkey account,
  // then switch to the wallet and see it act with its own roles.
  await page.click('#nav-account');
  await page.waitForSelector('#wallet-list button[data-injected]');
  await page.click('#nav-admin');
  await page.fill('#grant-address', walletAccount);
  await page.selectOption('#grant-kind', 'issuer');
  await page.fill('#grant-name', 'Test Wallet clerk');
  await page.click('#btn-grant');
  await page.waitForFunction(() => /done/.test(document.querySelector('#grant-status').textContent), null, { timeout: 60_000 });
  assert.equal((await c.identity.issuers(walletAccount)).active, true);

  // Every role is in the menu, and "Every role this account has" removes them all at once.
  await (await c.tallies.grantRole(ethers.ZeroHash, auto)).wait();
  const helper = ethers.Wallet.createRandom().address;
  const grant = async (action, kind, done) => {
    await page.fill('#grant-address', helper);
    await page.selectOption('#grant-action', action);
    await page.selectOption('#grant-kind', kind);
    await page.fill('#grant-name', 'Helper desk');
    await page.evaluate(() => { document.getElementById('grant-status').textContent = ''; });
    await page.click('#btn-grant');
    await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('#grant-status').textContent), done, { timeout: 60_000 });
  };
  await grant('give', 'tally', 'done');
  await grant('give', 'issuer', 'done');
  const CLERK = await c.tallies.CLERK_ROLE();
  assert.equal(await c.tallies.hasRole(CLERK, helper), true);
  assert.equal((await c.identity.issuers(helper)).active, true);
  await grant('remove', 'all', '2 changes made');
  assert.equal(await c.tallies.hasRole(CLERK, helper), false);
  assert.equal((await c.identity.issuers(helper)).active, false);
  await grant('remove', 'all', 'no roles here');
  await page.selectOption('#grant-action', 'give');

  await page.click('#nav-account');
  await page.click('#wallet-list button[data-injected]');
  await page.waitForFunction(() => /Connected: Test Wallet/.test(document.querySelector('#account-kind').textContent));
  assert.equal(ethers.getAddress((await page.textContent('#account-address')).trim()), walletAccount);
  await page.click('#nav-admin');
  await page.waitForFunction(() => /can enroll voters/.test(document.querySelector('#admin-who').textContent));
  // The wallet's own clerk desk: a different account needs its own desk session.
  await page.click('#nav-clerk');
  await page.waitForSelector('text=Test Wallet clerk');
  await page.click('#btn-clerk-open');
  await page.waitForSelector('#clerk-steps:not([hidden])');
  assert.equal(await page.textContent('#clerk-result'), ''); // old results cleared
  const another = new Identity('wallet-enrolled');
  await page.fill('#clerk-code', another.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.fill('#clerk-doc-region', 'NY');
  await page.fill('#clerk-doc-number', '123456789');
  await page.fill('#clerk-since', '2015-01');
  await page.selectOption('#clerk-residence', 'id');
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /Done: enrolled/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 60_000 });
  assert.equal((await c.identity.members(another.commitment)).issuer, walletAccount);
  await shot('5-admin');
});

test('council: one member proposes a new clerk, another approves, it runs after the public wait', async () => {
  const { deploy } = require('../scripts/deploy');
  await page.click('#nav-account');
  await page.click('#btn-auto-wallet');
  await page.waitForFunction(() => /automatic/i.test(document.querySelector('#account-status').textContent));
  const auto = ethers.getAddress((await page.textContent('#account-address')).trim());
  const council = await deploy(admin, 'Council', {}, [auto, walletAccount, admin.address], 2, 3600, 0, await c.vote.getAddress(), await c.identity.groupId(2), 7 * 86_400);
  await (await c.identity.grantRole(ethers.ZeroHash, await council.getAddress())).wait();
  appConfig.councilAddress = await council.getAddress();

  // Reload to pick up the new setting; unlock with the passkey again, then use the wallet (a member, not an admin).
  await page.reload();
  await page.click('#btn-unlock');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('#nav-account');
  await page.click('#wallet-list button[data-injected]');
  await page.waitForFunction(() => /Connected: Test Wallet/.test(document.querySelector('#account-kind').textContent));
  await page.click('#nav-admin');
  await page.waitForFunction(() => /council member/.test(document.querySelector('#admin-who').textContent));
  await page.waitForSelector('#admin-council:not([hidden]) >> text=No changes proposed yet');
  assert.equal((await page.textContent('#btn-grant')).trim(), 'Propose to the council');

  const desk = ethers.Wallet.createRandom().address;
  await page.fill('#grant-address', desk);
  await page.selectOption('#grant-action', 'give');
  await page.selectOption('#grant-kind', 'issuer');
  await page.fill('#grant-name', 'Council desk');
  await page.fill('#grant-reason', 'Second desk at City Hall');
  await page.click('#btn-grant');
  await page.waitForFunction(() => /Proposed as council change #1\. It needs 1 more approval, then a public waiting period of 1 hour/.test(document.querySelector('#grant-status').textContent), null, { timeout: 60_000 });
  await page.waitForSelector('#council-1 >> text=Collecting approvals');
  assert.match(await page.textContent('#council-1'), /Approve 0x.* as clerk "Council desk" \(can give full voting rights\)/);
  assert.match(await page.textContent('#council-1'), /Second desk at City Hall/);
  assert.equal(await page.locator('#council-1 button', { hasText: 'Approve' }).count(), 0); // already approved by proposing
  assert.equal((await c.identity.issuers(desk)).active, false); // nothing happens yet
  await shot('7-council-proposed');
  // Changed your mind? Undo your approval, then approve again.
  assert.match(await page.textContent('#council-1'), /You approved this change/);
  await page.click('#council-1 button:has-text("Undo my approval")');
  await page.waitForSelector('#council-1 button:has-text("Approve")', { timeout: 60_000 });
  assert.match(await page.textContent('#council-1'), /0 of 2 approvals/);
  await page.click('#council-1 button:has-text("Approve")');
  await page.waitForSelector('#council-1 button:has-text("Undo my approval")', { timeout: 60_000 });
  // Anyone can read the proposal in full on its own page, before deciding.
  const href = await page.getAttribute('#council-1 [data-read-proposal]', 'href');
  const doc = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await doc.goto(href);
  await doc.waitForSelector('h1 >> text=Approve', { timeout: 60_000 });
  const full = await doc.textContent('#proposal');
  assert.match(full, /Second desk at City Hall/);
  assert.match(full, /✓ Approved[\s\S]*○ Not yet/);
  assert.match(full, /setIssuer[\s\S]*maxTier\s*1\s*can give full voting rights[\s\S]*name\s*Council desk/);
  assert.equal(await doc.locator('h1').count(), 1);
  await doc.close();

  // The second member (the automatic account) approves: the public wait starts.
  await page.click('#nav-account');
  await page.click('#btn-auto-wallet');
  await page.click('#nav-admin');
  // It is at the top, waiting on this member, with a link that jumps to it.
  await page.waitForSelector('#admin-todo a[data-goto="council-1"] >> text=Approve', { timeout: 60_000 });
  assert.match(await page.textContent('#admin-todo'), /Waiting on you \(1\)[\s\S]*Council change #1/);
  await page.waitForFunction(() => /^Admin \(1\)$/.test(document.querySelector('#nav-admin').textContent));
  assert.match(await page.textContent('#admin-menu'), /Council/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${process.env.APP_SCREENSHOT_DIR || '/tmp'}/7b-todo.png` }).catch(() => {});
  await page.click('#admin-todo a[data-goto="council-1"]');
  await page.waitForSelector('#council-1.flash');
  // Open changes are one list: what needs you on top, then ready to run, then waiting on others.
  assert.match(await page.textContent('#council-list .council-section:not([hidden])'), /Needs your approval \(1\)/);
  await page.click('#council-1 button:has-text("Approve")');
  await page.waitForSelector('#council-1 >> text=Waiting period', { timeout: 60_000 });
  assert.equal((await c.identity.issuers(desk)).active, false);
  // From Needs attention on the home screen, tapping the change opens that change itself.
  await page.click('#nav-polls');
  await page.waitForSelector('#attention a[data-attn="council:1"]', { timeout: 60_000 });
  assert.match(await page.getAttribute('#attention a[data-read]', 'href'), /proposal\.html\?id=1$/);
  await page.click('#attention a[data-attn="council:1"]');
  await page.waitForSelector('#council-1.flash:not([hidden])', { timeout: 60_000 });

  // An hour later anyone can run it.
  await provider.send('evm_increaseTime', [3601]);
  await provider.send('evm_mine', []);
  // No refresh needed: when the wait runs out, the council section updates itself and shows the Run button.
  await page.waitForSelector('#council-1 button:has-text("Run it now")', { timeout: 90_000 });
  await page.waitForSelector('#admin-todo a[data-goto="council-1"] >> text=Run', { timeout: 30_000 });
  await page.click('#council-1 button:has-text("Run it now")');
  // Done items leave the open list; they are under "Done".
  await page.waitForSelector('#council-list [data-show="done"] >> text=Done (1)', { timeout: 60_000 });
  await page.click('#council-list [data-show="done"]');
  await page.waitForSelector('#council-1 >> text=Done', { timeout: 60_000 });
  // A shared link opens even a finished change (its filter switches to show it).
  await page.click('#council-list [data-show="open"]');
  await page.evaluate(() => { location.hash = ''; });
  await page.evaluate(() => { location.hash = '#council-1'; });
  await page.waitForSelector('#council-1.flash:not([hidden])', { timeout: 30_000 });
  assert.equal((await c.identity.issuers(desk)).name, 'Council desk');
  assert.equal((await c.identity.issuers(desk)).active, true);
  await shot('8-council-done');

  // A council member puts a new Feedback contract on the chain with their wallet, then proposes
  // that it may open polls (petitions open their own polls).
  await page.click('#nav-admin');
  await page.waitForSelector('#admin-deploy:not([hidden]) >> text=Put a new contract on the chain');
  await page.selectOption('#deploy-kind', 'feedback');
  await page.click('#btn-deploy');
  await page.waitForSelector('#deploy-status >> text=Deployed.', { timeout: 60_000 });
  const deployed = (await page.textContent('#deploy-result .code')).trim();
  const newFeedback = new ethers.Contract(deployed, ['function identity() view returns (address)', 'function vote() view returns (address)'], provider);
  assert.equal(await newFeedback.identity(), await c.identity.getAddress());
  assert.equal(await newFeedback.vote(), await c.vote.getAddress());
  await page.click('#btn-deploy-role');
  // A direct admin grants it at once; a council member proposes it.
  await page.waitForFunction(() => /Proposed|done|failed/.test(document.querySelector('#deploy-role-status').textContent), null, { timeout: 60_000 });
  assert.match(await page.textContent('#deploy-role-status'), /Proposed as council change/);
  delete appConfig.councilAddress;
});

test('join online: sign in with a provider, come back enrolled', async () => {
  // A new person on a fresh device key (signed-out state, different voter identity).
  await page.click('#btn-signout');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#device-option summary');
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForSelector('#join-online button[data-join="testlogin"]');
  await shot('6-join-online');
  await page.click('#join-online button[data-join="testlogin"]');

  // Redirected through the identity service and the provider, back to the app.
  // Back from the provider: a browser-saved key reopens by itself, with the result shown.
  await page.waitForSelector('#screen-home:not([hidden])', { timeout: 60_000 });
  await page.waitForFunction(() => /You joined as a basic member with Test Login/.test(document.querySelector('#home-notice')?.textContent || ''));
  assert.equal(new URL(page.url()).hash, ''); // notice consumed, address cleaned
  await page.waitForFunction(() => /^Basic/.test(document.querySelector('#membership .big')?.textContent || ''));
  assert.match(await page.textContent('#home-notice'), /joined as a basic member/);
  await page.click('[data-go="screen-code"]');
  const code = BigInt((await page.textContent('#voter-code')).trim());
  const m = await c.identity.members(code);
  assert.equal(m.active, true);
  assert.notEqual(m.accountHash, ethers.ZeroHash);
});

test('shared computer: sign in with the passkey without saving anything here', async () => {
  await page.click('#btn-signout');
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  await page.click('#public-option summary');
  await page.click('#btn-public');
  await page.waitForSelector('#screen-home:not([hidden])');
  assert.match(await page.textContent('#signin-method'), /nothing is saved here/);
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before); // no keys, no remembered credential
  await page.click('#nav-account');
  await page.waitForSelector('#account-address + .copy-btn');
  await page.click('#btn-signout');
  assert.equal(await page.textContent('#voter-code'), ''); // nothing left on screen either
});

test('join with email: code by email, enrolled without leaving the page', async () => {
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#device-option summary');
  await page.click('#btn-device');
  await page.waitForSelector('#join-online #join-email');
  await page.fill('#join-email', 'newcomer@proton.me');
  await page.click('#btn-email-send');
  await page.waitForFunction(() => /Code sent to n•••@proton.me/.test(document.querySelector('#email-status').textContent));
  await shot('7-email-code');
  await page.fill('#join-code', '000000' === mail.lastCodeFor('newcomer@proton.me') ? '111111' : '000000');
  await page.click('#btn-email-verify');
  await page.waitForFunction(() => /not right/.test(document.querySelector('#email-status').textContent));
  await page.fill('#join-code', mail.lastCodeFor('newcomer@proton.me'));
  await page.click('#btn-email-verify');
  await page.waitForFunction(() => /^Basic/.test(document.querySelector('#membership .big')?.textContent || ''), null, { timeout: 60_000 });
  assert.match(await page.textContent('#home-notice'), /joined as a basic member with your email/);
  // A basic member sees why they can't vote in a full-rights poll, instead of buttons that would fail.
  await page.click('#btn-refresh');
  await page.waitForSelector('#poll-1 >> text=Only residents with full voting rights can vote in this poll');
  assert.equal(await page.locator('#poll-1 .choices:not(details .choices) button.choice').count(), 0); // only under "Change my vote"
});

test('newcomer: "Join with my email" asks where to keep the voter key, then lands on the email box', async () => {
  await page.click('#btn-signout');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#btn-join-email');
  // A choice first, in the page: the browser's passkey window never opens unexplained.
  await page.waitForSelector('#join-choice:not([hidden]) >> text=where should your voter key live');
  assert.equal(await page.isVisible('#btn-join-email'), false);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'btn-join-here');
  assert.equal(await page.isVisible('#btn-join-phone'), true); // a computer: offer the phone too
  assert.equal(await page.isVisible('#btn-join-browser'), false); // a browser-only key is tucked away, with a warning
  assert.match(await page.textContent('#join-no-passkey'), /Only if your device can't use passkeys/);
  // Closing the browser's window makes no key behind the person's back.
  await page.evaluate(() => {
    const real = navigator.credentials.create.bind(navigator.credentials);
    navigator.credentials.create = async () => {
      navigator.credentials.create = real; // only this once
      throw new DOMException('The person closed the window.', 'NotAllowedError');
    };
  });
  await page.click('#btn-join-here');
  await page.waitForSelector('#signin-status >> text=no voter key was made', { timeout: 30_000 });
  assert.equal(await page.evaluate(() => Object.values(localStorage).some((v) => /"method":"device"/.test(v))), false);
  assert.equal(await page.isVisible('#screen-home'), false);
  await page.click('#btn-join-here');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForFunction(() => /Step 2 of 2/.test(document.querySelector('#email-status')?.textContent || ''), null, { timeout: 30_000 });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'join-email');
  await shot('8-join-with-email');
});

test('no duplicate passkeys: creating again on a device that has one unlocks the existing key', async () => {
  const count = async () => (await cdpMain.send('WebAuthn.getCredentials', { authenticatorId: authIdMain })).credentials.length;
  await page.click('#btn-signout');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const before = await count();
  await page.click('#btn-join-email'); // first time on this browser: choose, then it creates a passkey
  await page.click('#btn-join-here');
  await page.waitForSelector('#screen-home:not([hidden])');
  assert.equal(await count(), before + 1);
  await page.click('[data-go="screen-code"]');
  const first = (await page.textContent('#voter-code')).trim();

  // Use a browser-saved key in between (this used to make the app forget the passkey).
  await page.click('#btn-signout');
  await page.click('#device-option summary').catch(() => {});
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  // Its backup code can be shown again later (e.g. after a Google sign-in reloaded the page).
  const shown = (await page.textContent('#backup-code')).trim();
  assert.match(shown, /^MV2-/);
  await page.click('#btn-signout');
  await page.evaluate(() => { document.getElementById('device-option').open = true; });
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  assert.equal(await page.isVisible('#backup-panel'), false);
  await page.click('#btn-show-backup');
  assert.equal((await page.textContent('#backup-code')).trim(), shown);

  for (const btn of ['#btn-join-email', '#btn-create']) {
    await page.click('#btn-signout');
    await page.click(btn);
    await page.waitForSelector('#screen-home:not([hidden])');
    await page.click('[data-go="screen-code"]');
    assert.equal((await page.textContent('#voter-code')).trim(), first, `${btn} reused the existing voter key`);
  }
  assert.equal(await count(), before + 1); // still just that one new passkey
});

test('a device that already has a voter key leads with "Welcome back", not "Join"', async () => {
  await page.click('#btn-signout');
  await page.reload();
  await page.waitForSelector('#welcome-back:not([hidden])');
  assert.equal(await page.isVisible('#new-here'), false);
  await page.click('#btn-welcome-unlock');
  await page.waitForSelector('#screen-home:not([hidden])');
});

test('shared computer, no smartphone: a written code works now and later, and nothing is saved', async () => {
  await page.click('#btn-signout');
  await page.reload();
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  await page.click('#public-option summary');
  await page.click('#btn-public-code');
  await page.waitForSelector('#screen-home:not([hidden])');
  assert.match(await page.textContent('#backup-intro'), /only copy: nothing is saved on this computer/);
  assert.equal(await page.isVisible('#btn-print-code'), true);
  const code = (await page.textContent('#backup-code')).trim();
  assert.match(code, /^MV2-/);
  await page.click('[data-go="screen-code"]');
  const voter = (await page.textContent('#voter-code')).trim();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before); // nothing stored

  // Coming back another day: type the written code in, same voter, still nothing stored.
  await page.click('#btn-signout');
  await page.reload();
  await page.click('#public-option summary');
  await page.fill('#public-code', code);
  await page.click('#btn-public-restore');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('[data-go="screen-code"]');
  assert.equal((await page.textContent('#voter-code')).trim(), voter);
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
  assert.match(await page.textContent('#signin-method'), /nothing is saved here/);
  await page.click('#btn-signout');
});

test('shared computer, new person with a phone: the passkey is made without being remembered here', async () => {
  await page.reload();
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  // A roaming (external) authenticator stands in for the person's phone.
  const { authenticatorId: phone } = await cdpMain.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
  try {
    await page.click('#public-option summary');
    await page.click('#btn-public-new');
    await page.waitForSelector('#screen-home:not([hidden])');
    assert.match(await page.textContent('#signin-method'), /nothing is saved here/);
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
    const onPhone = (await cdpMain.send('WebAuthn.getCredentials', { authenticatorId: phone })).credentials.length;
    assert.equal(onPhone, 1); // created on the "phone", not on this computer
    await page.click('#btn-signout');
  } finally {
    await cdpMain.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: phone });
  }
});

test('public dashboard: voter list, polls with counts, clerks and watchdog alerts, without signing in', async () => {
  const now = Math.floor(Date.now() / 1000);
  appIpfs['alerts.json'] = JSON.stringify([
    { severity: 'info', rule: 'poll-opened', title: 'Poll 1 opened', time: now - 7200, tx: '0x' + '1'.repeat(64) },
    { severity: 'high', rule: 'role-change', title: 'ADMIN role granted to 0xabc…1234 on voting', time: now - 600, tx: '0x' + '2'.repeat(64) },
  ]);
  appConfig.watchdogAlertsUrl = `${appUrl}ipfs/alerts.json`;
  const dash = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  dash.on('pageerror', (e) => errors.push(e.message));
  await dash.goto(`${appUrl}dashboard.html`);
  await dash.waitForSelector('#tiles .tile', { timeout: 60_000 });
  const tiles = await dash.textContent('#tiles');
  const members = Number((await dash.textContent('#tiles .tile .n')).replace(/,/g, ''));
  assert.ok(members >= 5, tiles); // the voters enrolled by earlier tests
  // Turnout at a glance, and a results sheet to print for a meeting.
  await dash.waitForSelector('#turnout:not([hidden]) >> text=Turnout by poll', { timeout: 60_000 });
  assert.match(await dash.textContent('#turnout'), /Poll 1[\s\S]*% · \d+ of \d+/);
  const [sheet] = await Promise.all([dash.waitForEvent('popup'), dash.click('#dash-poll-1 [data-print-poll]')]);
  await sheet.waitForLoadState();
  const printed = await sheet.textContent('body');
  assert.match(printed, /Publish the FY2027 line-item budget\?/);
  assert.match(printed, /eligible voted \(\d+% turnout\)/);
  assert.match(printed, /Anyone can check these numbers/);
  await sheet.close();
  assert.match(tiles, /1\s*urgent watchdog alerts/);
  await dash.waitForSelector('#dash-poll-1 >> text=Publish the FY2027 line-item budget?');
  assert.match(await dash.textContent('#dash-poll-1'), /Yes\s*1 · 100%/);
  assert.match(await dash.textContent('#dash-poll-1'), /1 of 3 eligible voted \(33% turnout\)/);
  assert.match(await dash.textContent('#sources'), /Example City Clerk/);
  assert.match(await dash.textContent('#mandates'), /No mandates yet/);
  // Urgent-only filter.
  assert.equal(await dash.locator('#alerts .alert').count(), 2);
  await dash.click('#alert-filters button[data-sev="high"]');
  assert.equal(await dash.locator('#alerts .alert').count(), 1);
  assert.match(await dash.textContent('#alerts'), /▲ Urgent.*ADMIN role granted/s);
  // Fits a phone screen: no sideways scrolling.
  assert.ok(await dash.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await dash.screenshot({ path: process.env.APP_SCREENSHOT_DIR ? `${process.env.APP_SCREENSHOT_DIR}/9-dashboard.png` : require('node:os').tmpdir() + '/dash.png', fullPage: true });
  assert.deepEqual(errors, []);
  await dash.close();
});

test('mandate lifecycle: binding poll, vote, mandate, budget, evidence, verification, payout', async () => {
  page.removeAllListeners('dialog');
  await page.goto(appUrl);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#device-option summary');
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('[data-go="screen-code"]');
  const voter = BigInt((await page.textContent('#voter-code')).trim());
  await page.click('#nav-account');
  const me = ethers.getAddress((await page.textContent('#account-address')).trim());

  // Setup by the (test) admins: this person can open polls, has fee money and is on the voter list;
  // the admin is an independent verifier, so mandates can be checked.
  await (await admin.sendTransaction({ to: me, value: ethers.parseEther('2') })).wait();
  await (await c.vote.grantRole(await c.vote.PROPOSER_ROLE(), me)).wait();
  await (await c.registry.grantRole(await c.registry.VERIFIER_ROLE(), admin.address)).wait();
  const longAgo = (await provider.getBlock('latest')).timestamp - 3 * 365 * DAY;
  await (await c.identity.connect(clerk).enroll(voter, 1, docHash('DL-lifecycle'), longAgo)).wait();

  // A binding poll, written in the app: if Yes wins, this person must get it done within 30 days.
  await page.click('#nav-polls');
  await page.waitForSelector('#nav-admin:not([hidden])');
  await page.click('#nav-admin');
  await page.fill('#poll-title', 'Fix the Elm Street crossing');
  await page.fill('#poll-body', 'Raised crossing with flashing lights, done within 30 days.');
  await page.selectOption('#poll-kind', '2');
  await page.fill('#poll-responsible', me);
  await page.fill('#poll-mdays', '30');
  await page.fill('#poll-checks', '1');
  await page.selectOption('#poll-group', '0');
  await page.fill('#poll-days', '0.01');
  await page.fill('#poll-quorum', '1');
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /Open poll: done/.test(document.querySelector('#poll-status').textContent), null, { timeout: 60_000 });
  const pollId = await c.vote.pollCount();
  const poll = await c.vote.getPoll(pollId);
  assert.match(poll.questionCID, /^nb:0x[0-9a-f]{64}$/);
  assert.match(await c.notices.read(poll.questionCID.slice(3)), /Fix the Elm Street crossing/);

  // Vote Yes privately, then once voting ends anyone can record the result: the mandate is created.
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} >> text=Binding.`);
  assert.match(await page.textContent(`#poll-${pollId}`), /is responsible for doing it within 30 days, and 1 independent verifier must confirm/);
  await page.click(`#poll-${pollId} button.choice >> text=Yes`);
  await page.waitForFunction((id) => /Your vote is recorded/.test(document.querySelector(`#poll-status-${id}`).textContent), pollId.toString(), { timeout: 120_000 });
  await provider.send('evm_increaseTime', [3600]);
  await provider.send('evm_mine', []);
  await page.click('#btn-refresh');
  await page.click(`#poll-${pollId} button.finalize`);
  await page.waitForFunction(() => (document.querySelector('#poll-list')?.textContent || '').includes('Closed · passed'), null, { timeout: 60_000 });
  assert.equal(await c.registry.mandateCount(), 1n);

  // Mandates screen: the goal, then back it with 0.5 ETH (its escrow is created on the way).
  await page.click('#nav-mandates');
  await page.waitForSelector('#mandate-1 >> text=Fix the Elm Street crossing');
  assert.match(await page.textContent('#mandate-1'), /nobody has backed it yet/);
  await page.fill('#back-1', '0.5');
  await page.click('#mandate-1 button[data-act="back"]');
  await page.waitForFunction(() => /Back this mandate: done/.test(document.querySelector('#mandate-status-1')?.textContent || ''), null, { timeout: 60_000 });
  const escrow = new ethers.Contract(await c.escrows.escrowOf(1), ['function lockedBalance() view returns (uint256)', 'function settlement() view returns (uint8)'], provider);
  assert.equal(await escrow.lockedBalance(), ethers.parseEther('0.5'));
  assert.match(await page.textContent('#mandate-1'), /0\.5 ETH held/);

  // The responsible party (this person) submits evidence; the verifier approves; the budget is paid out.
  // Progress along the way: a milestone, then an update everyone can follow.
  await page.waitForSelector('#mandate-1 .progress-box details.progress-form summary', { timeout: 60_000 });
  await page.click('#mandate-1 .progress-box details.progress-form summary');
  await page.fill('#mandate-1 [data-f="ms-title"]', 'Order the signal hardware');
  await page.click('#mandate-1 [data-add-ms]');
  await page.waitForSelector('#mandate-1 .progress-box >> text=0 of 1 milestones done', { timeout: 60_000 });
  await page.click('#mandate-1 .progress-box details:has(.milestones) summary');
  assert.match(await page.textContent('#mandate-1 .milestones'), /Order the signal hardware/);
  await page.click('#mandate-1 [data-ms-done="0"]');
  await page.waitForSelector('#mandate-1 .progress-box >> text=1 of 1 milestones done', { timeout: 60_000 });
  await page.click('#mandate-1 .progress-box details.progress-form summary');
  await page.fill('#mandate-1 [data-f="percent"]', '60');
  await page.fill('#mandate-1 [data-f="text"]', 'Hardware delivered; installation next week.');
  await page.click('#mandate-1 [data-post-update]');
  await page.waitForSelector('#mandate-1 .progress-box >> text=60% done', { timeout: 60_000 });

  // An AI agent works on it: the responsible party says so, with a link to the agent's records.
  await page.click('#mandate-1 .progress-box details.progress-form > summary');
  await page.click('#mandate-1 .progress-form summary:has-text("An AI agent works on this mandate")');
  await page.fill('#mandate-1 [data-f="ag-name"]', 'SignalBot');
  await page.fill('#mandate-1 [data-f="ag-operator"]', 'Acme Civic AI');
  await page.fill('#mandate-1 [data-f="ag-may"]', 'schedule the installation crews');
  await page.fill('#mandate-1 [data-f="ag-records"]', 'http://not-secure.example/records');
  await page.click('#mandate-1 [data-declare-agent]');
  await page.waitForSelector('#mandate-1 .progress-box >> text=must start with https://');
  await page.fill('#mandate-1 [data-f="ag-records"]', 'https://records.example/signalbot.json');
  await page.click('#mandate-1 [data-declare-agent]');
  await page.waitForSelector('#mandate-1 .agent-box >> text=run by Acme Civic AI', { timeout: 60_000 });
  assert.match(await page.textContent('#mandate-1 .agent-box'), /The responsible party’s statement.*It may: schedule the installation crews/s);
  assert.equal(await page.getAttribute('#mandate-1 .agent-box a', 'href'), 'https://records.example/signalbot.json');
  assert.match(await page.textContent('#mandate-1 .agent-box'), /never votes or signs for residents/);
  // Its work is reported by the responsible party, labelled as the agent's.
  await page.click('#mandate-1 .progress-box details.progress-form > summary');
  await page.fill('#mandate-1 [data-f="text"]', 'Crews booked for Monday.');
  await page.check('#mandate-1 [data-f="by-agent"]');
  await page.click('#mandate-1 [data-post-update]');
  await page.waitForSelector('#mandate-1 .progress-box >> text=Updates (3)', { timeout: 60_000 });
  await page.click('#mandate-1 .progress-box details:has(> summary:has-text("Updates")) > summary');
  assert.match(await page.textContent('#mandate-1 .progress-box'), /AI agent’s work, as reported by the responsible party/);

  await page.fill('#evidence-1', 'Installed on 3 March. Photos: example.org/elm');
  await page.click('#mandate-1 button[data-act="evidence"]');
  await page.waitForSelector('#mandate-1 >> text=Evidence under review', { timeout: 60_000 });
  assert.match(await page.textContent('#mandate-1'), /Installed on 3 March/);
  await (await c.registry.attest(1, true, '')).wait();
  await page.click('#btn-mandates-refresh');
  await page.waitForSelector('#mandate-1 button[data-act="release"]');
  const before = await provider.getBalance(me);
  await page.click('#mandate-1 button[data-act="release"]');
  await page.waitForFunction(() => /Pay the budget: done/.test(document.querySelector('#mandate-status-1')?.textContent || ''), null, { timeout: 60_000 });
  assert.equal(await escrow.lockedBalance(), 0n);
  assert.ok((await provider.getBalance(me)) - before > ethers.parseEther('0.49'));
  assert.match(await page.textContent('#mandate-1'), /Done and verified/);
  await shot('10-mandate-paid');

  // As a verifier in the app: approve someone else's evidence, with published reasons.
  await (await c.registry.grantRole(await c.registry.VERIFIER_ROLE(), me)).wait();
  await (await c.registry.grantRole(await c.registry.GOVERNOR_ROLE(), admin.address)).wait();
  const now = (await provider.getBlock('latest')).timestamp;
  await (await c.notices.post(JSON.stringify({ title: 'Publish bus timetables as open data', body: '' }))).wait();
  const spec = 'nb:' + ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify({ title: 'Publish bus timetables as open data', body: '' })));
  await (await c.registry.createMandate(admin.address, now + 30 * DAY, 1, ethers.id('general'), spec)).wait();
  await (await c.registry.submitEvidence(2, spec)).wait();
  await page.click('#btn-mandates-refresh');
  await page.waitForSelector('#mandate-2 button[data-act="approve"]');
  assert.equal(await page.locator('#mandate-1 button[data-act="approve"]').count(), 0); // can't check your own
  await page.fill('#reason-2', 'Files are live at example.org/gtfs and match the published schedule.');
  await page.click('#mandate-2 button[data-act="approve"]');
  await page.waitForFunction(() => /Approve: done/.test(document.querySelector('#mandate-status-2')?.textContent || ''), null, { timeout: 60_000 });
  assert.equal((await c.registry.getMandate(2)).status, 3n);
});

test('voter-roll city: the desk enrolls by voter registration record, no photo ID', async () => {
  // The person from the previous test becomes a clerk; the city switches its anchor to the voter roll.
  await page.click('#nav-account');
  const me = ethers.getAddress((await page.textContent('#account-address')).trim());
  await (await c.identity.setIssuer(me, 1, true, 'Precinct 4 desk')).wait();
  appConfig.clerkAnchor = 'roll';
  await page.reload();
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForSelector('#nav-clerk:not([hidden])');
  await page.click('#nav-clerk');
  await page.click('#btn-clerk-open');
  await page.waitForSelector('#clerk-steps:not([hidden])');
  const person = new Identity('no-photo-id');
  await page.fill('#clerk-code', person.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  assert.equal((await page.textContent('#clerk-id-title')).trim(), '2. Find them in the voter roll');
  assert.match(await page.textContent('#clerk-checklist'), /No photo ID is needed/);
  assert.equal(await page.isVisible('#clerk-doc-kind'), false); // only one kind of record in this city
  assert.equal(await page.inputValue('#clerk-doc-kind'), 'roll');
  await page.fill('#clerk-doc-region', 'OR');
  await page.fill('#clerk-doc-number', '000-555-123');
  await page.selectOption('#clerk-residence', 'roll');
  await page.fill('#clerk-since', '2012-03');
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /Done: enrolled/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 60_000 });
  assert.equal((await c.identity.members(person.commitment)).tier, 2n);

  // The same registration can't back a second code.
  await page.click('#btn-clerk-next');
  const again = new Identity('no-photo-id-again');
  await page.fill('#clerk-code', again.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.fill('#clerk-doc-region', 'or');
  await page.fill('#clerk-doc-number', '000555123');
  await page.selectOption('#clerk-residence', 'utility');
  await page.check('#clerk-new-resident');
  // The same desk enrolled the first code: it is asked whether to replace it (a lost phone). No: nothing changes.
  const asked = new Promise((resolve) => page.once('dialog', (d) => (resolve(d.message()), d.dismiss())));
  await page.click('#btn-clerk-submit');
  assert.match(await asked, /already linked to an older voter code/);
  await page.waitForFunction(() => /Not replaced/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 30_000 });
  delete appConfig.clerkAnchor;
});

test('cross-checked poll: online sign-ups outvote ID-checked residents, so the result is held as contested', async () => {
  process.env.SEMAPHORE_ARTIFACTS_DIR ||= require('node:path').dirname(require.resolve('@zk-kit/semaphore-artifacts/package.json'));
  const { buildBallot } = require('../client/ballot');
  // Two people who only signed up online; this person (ID-checked, full rights) is the third voter.
  const online = [new Identity('online-a'), new Identity('online-b')];
  const signup = await provider.getSigner(3); // the online sign-up service
  for (const [i, o] of online.entries()) await (await c.identity.connect(signup).enroll(o.commitment, 0, docHash(`acct-x${i}`), 0)).wait();

  await page.click('#nav-admin');
  await page.fill('#poll-title', 'Rename Central Park after the founder?');
  await page.selectOption('#poll-kind', '0');
  await page.selectOption('#poll-group', '0');
  await page.selectOption('#poll-check', '1');
  await page.fill('#poll-check-min', '1');
  await page.fill('#poll-days', '0.01');
  await page.fill('#poll-quorum', '2');
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /Open poll: done/.test(document.querySelector('#poll-status').textContent), null, { timeout: 60_000 });
  const pollId = await c.vote.pollCount();

  // This ID-checked person votes No in the app; the ballot proves the stricter list, so it counts in both tallies.
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} >> text=Cross-checked.`);
  await page.click(`#poll-${pollId} button.choice >> text=No`);
  await page.waitForFunction((id) => /Your vote is recorded/.test(document.querySelector(`#poll-status-${id}`).textContent), pollId.toString(), { timeout: 120_000 });
  // The two online-only members vote Yes (anyone may submit a ballot; no wallet needed).
  for (const o of online) await (await c.vote.castBallot(pollId, await buildBallot({ provider, vote: c.vote, pollId, identity: o, option: 0 }))).wait();
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [2, 1]);
  assert.deepEqual((await c.vote.getCheck(pollId))[1].map(Number), [0, 1]);

  await provider.send('evm_increaseTime', [3600]);
  await provider.send('evm_mine', []);
  await page.click('#btn-refresh');
  await page.click(`#poll-${pollId} button.finalize`);
  await page.waitForSelector(`#poll-${pollId} >> text=Closed · contested`, { timeout: 60_000 });
  assert.match(await page.textContent(`#poll-${pollId}`), /Contested\. ID-checked voters chose the other side/);
  assert.equal((await c.vote.getPoll(pollId)).passed, false);
  await shot('11-contested');
});

test('rules: the community changes its own voting rules by vote, within the charter\'s limits', async () => {
  await page.click('#nav-rules');
  await page.waitForSelector('#rules-list >> text=Shortest time a poll stays open');
  assert.match(await page.textContent('#rules-list'), /How much an ID-checked vote counts in a cross-checked poll\s*1×/);

  // A rule-change poll, written in the app: make ID-checked votes count 1.5×.
  await page.click('#nav-admin');
  await page.fill('#poll-title', 'Make ID-checked votes count 1.5 times in cross-checked polls?');
  await page.selectOption('#poll-kind', '4');
  await page.waitForSelector('#poll-rule-key option', { state: 'attached' });
  await page.selectOption('#poll-rule-key', ethers.id('VERIFIED_WEIGHT_PCT'));
  assert.match(await page.textContent('#poll-rule-hint'), /Allowed: 1× to 3×/);
  await page.fill('#poll-rule-value', '500');
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /outside the charter's limits/.test(document.querySelector('#poll-status').textContent));
  await page.fill('#poll-rule-value', '150');
  await page.selectOption('#poll-group', '2');
  assert.equal(await page.isHidden('#poll-check-box'), true); // nothing stricter than full voting rights
  await page.fill('#poll-days', '0.5'); // the rules say rule changes stay open at least a day
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /shorter than the community's rules allow/.test(document.querySelector('#poll-status').textContent), null, { timeout: 60_000 });
  assert.equal(await page.inputValue('#poll-title'), 'Make ID-checked votes count 1.5 times in cross-checked polls?'); // nothing was published or cleared
  await page.fill('#poll-days', '1');
  await page.fill('#poll-quorum', '1');
  await page.click('#btn-open-poll');
  await page.waitForFunction(() => /Open poll: done/.test(document.querySelector('#poll-status').textContent), null, { timeout: 60_000 });
  const pollId = await c.vote.pollCount();

  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} >> text=Rule change.`);
  assert.match(await page.textContent(`#poll-${pollId}`), /change "How much an ID-checked vote counts in a cross-checked poll" from 1× to 1\.5×/);
  await page.click(`#poll-${pollId} button.choice >> text=Yes`);
  await page.waitForFunction((id) => /Your vote is recorded/.test(document.querySelector(`#poll-status-${id}`).textContent), pollId.toString(), { timeout: 120_000 });
  await provider.send('evm_increaseTime', [DAY + 60]);
  await provider.send('evm_mine', []);
  await page.click('#btn-refresh');
  await page.click(`#poll-${pollId} button.finalize`);
  await page.waitForSelector(`#poll-${pollId} >> text=Closed · passed`, { timeout: 60_000 });
  assert.equal(await c.charter.rule(ethers.id('VERIFIED_WEIGHT_PCT')), 150n);
  await page.click('#nav-rules');
  await page.waitForSelector('#rules-list >> text=1.5×');
  await shot('12-rules');
});

test('voter-roll lookup at the desk: found by name, birth date and address, enrolled without typing a registration number', async () => {
  appConfig.clerkAnchor = 'roll';
  await page.reload();
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForSelector('#nav-clerk:not([hidden])');
  await page.click('#nav-clerk');
  await page.click('#btn-clerk-open');
  await page.waitForSelector('#clerk-steps:not([hidden])');
  const maria = new Identity('maria-at-the-desk');
  await page.fill('#clerk-code', maria.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.waitForSelector('#clerk-roll:not([hidden])');
  assert.match(await page.textContent('#clerk-roll-intro'), /OR voter roll \(2 records\)\. A match is all you need/);

  // Not found first (wrong ZIP), then found with a nickname-free first name and half of the double surname.
  await page.fill('#clerk-roll-first', 'Maria');
  await page.fill('#clerk-roll-last', 'Brown');
  await page.fill('#clerk-roll-dob', '1975-06-30');
  await page.fill('#clerk-roll-house', '88');
  await page.fill('#clerk-roll-zip', '97999');
  await page.click('#btn-clerk-roll');
  await page.waitForSelector('#clerk-roll-status >> text=Not found in the voter roll');
  await page.fill('#clerk-roll-zip', '97205');
  await page.click('#btn-clerk-roll');
  await page.waitForSelector('#clerk-roll-status >> text=registration ending 001');
  assert.equal(await page.isVisible('#clerk-manual'), false); // nothing to type
  assert.equal(await page.inputValue('#clerk-roll-last'), ''); // details wiped once matched
  assert.equal(await page.inputValue('#clerk-residence'), 'roll');
  await page.fill('#clerk-since', '2001-09');
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /Done: enrolled/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 60_000 });
  assert.equal((await c.identity.members(maria.commitment)).tier, 2n);

  // The same registration can't back a second code, however it is entered.
  await page.click('#btn-clerk-next');
  const again = new Identity('maria-second-phone');
  await page.fill('#clerk-code', again.commitment.toString());
  await page.click('#btn-clerk-lookup');
  await page.waitForSelector('#clerk-person >> text=Not on the voter list yet');
  await page.fill('#clerk-roll-first', 'Maria');
  await page.fill('#clerk-roll-last', 'Okafor-Brown');
  await page.fill('#clerk-roll-dob', '1975-06-30');
  await page.fill('#clerk-roll-zip', '97205');
  await page.click('#btn-clerk-roll');
  await page.waitForSelector('#clerk-roll-status >> text=already linked to another voter code');
  await shot('13-roll-lookup');
  // Maria lost her phone: after checking her ID, the desk that enrolled her replaces the old code.
  await page.fill('#clerk-since', '2001-09');
  page.once('dialog', (d) => d.dismiss()); // first, the clerk says no: nothing changes
  await page.click('#btn-clerk-submit');
  await page.waitForSelector('#clerk-result >> text=Not replaced');
  assert.equal((await c.identity.members(maria.commitment)).active, true);
  page.once('dialog', (d) => d.accept());
  await page.click('#btn-clerk-submit');
  await page.waitForFunction(() => /old voter code is replaced/.test(document.querySelector('#clerk-result').textContent), null, { timeout: 120_000 }); // one step on voter list v6
  assert.equal((await c.identity.members(maria.commitment)).active, false, 'the old code still votes');
  assert.equal((await c.identity.members(again.commitment)).tier, 2n);
  delete appConfig.clerkAnchor;
});

test('civic budget: open a round, spread credits quadratically and privately, fund the most-backed projects', async () => {
  process.env.SEMAPHORE_ARTIFACTS_DIR ||= require('node:path').dirname(require.resolve('@zk-kit/semaphore-artifacts/package.json'));
  const { buildAllocation } = require('../client/budget');
  await page.click('#nav-account');
  const me = ethers.getAddress((await page.textContent('#account-address')).trim());
  await (await c.budget.grantRole(await c.budget.PROPOSER_ROLE(), me)).wait();
  await page.click('#nav-polls'); // refresh roles
  await page.waitForSelector('#nav-admin:not([hidden])');
  await page.click('#nav-admin');
  await page.waitForSelector('#admin-budget:not([hidden])');
  await page.fill('#round-title', 'Neighbourhood projects');
  await page.fill('#round-proposals', 'Repave Oak Street | 50000\nLibrary Sunday hours | $30k\nNew playground | 40,000');
  await page.fill('#round-budget', '80000');
  await page.fill('#round-credits', '9');
  await page.fill('#round-days', '0.01');
  await page.selectOption('#round-group', '2');
  await page.click('#btn-open-round');
  await page.waitForFunction(() => /Open budget round: done/.test(document.querySelector('#round-status').textContent), null, { timeout: 60_000 });
  const id = await c.budget.roundCount();
  const [, costs] = await c.budget.getProposals(id);
  assert.deepEqual(costs.map(Number), [50_000, 30_000, 40_000]);

  // Two neighbours (ID-checked residents enrolled in earlier tests) take part without the app.
  for (const [who, votes] of [[new Identity('n1'), [0, 2, 2]], [new Identity('n2'), [0, 3, 0]]]) {
    await (await c.budget.allocate(id, await buildAllocation({ provider, budget: c.budget, roundId: id, identity: who, votes }))).wait();
  }

  await page.click('#nav-budget');
  await page.waitForSelector(`#round-${id} >> text=Neighbourhood projects`);
  const plus = (i) => page.click(`#round-${id} .budget-row[data-i="${i}"] button[data-step="1"]`);
  await plus(0);
  await plus(0);
  assert.equal((await page.textContent(`#credits-${id}`)).trim(), '4 of 9 credits used');
  await plus(0);
  assert.equal((await page.textContent(`#credits-${id}`)).trim(), '9 of 9 credits used');
  await plus(1); // would cost 10
  assert.match(await page.textContent(`#round-status-${id}`), /would cost 10 credits; you have 9/);
  await page.click(`#round-${id} button[data-act="allocate"]`);
  await page.waitForSelector(`#round-${id} >> text=Your choices are recorded.`, { timeout: 120_000 });
  assert.equal(await page.locator(`#round-${id} button[data-step]`).count(), 0);
  const [, , votes] = await c.budget.getProposals(id);
  assert.deepEqual(votes.map(Number), [3, 5, 2]);

  await provider.send('evm_increaseTime', [3600]);
  await provider.send('evm_mine', []);
  await page.click('#nav-budget');
  await page.click(`#round-${id} button[data-act="count"]`);
  await page.waitForSelector(`#round-${id} >> text=$80,000 of $80,000 allocated`, { timeout: 60_000 });
  // Library (5 votes, 30k) then Oak (3, 50k) fill the budget; the playground (2) doesn't fit.
  assert.match(await page.textContent(`#round-${id} .budget-row[data-i="1"]`), /✓ funded/);
  assert.match(await page.textContent(`#round-${id} .budget-row[data-i="0"]`), /✓ funded/);
  assert.match(await page.textContent(`#round-${id} .budget-row[data-i="2"]`), /not funded/);
  await shot('14-budget');
});

test('verify by mail: a newcomer matches their voter registration and confirms the code from the letter', async () => {
  appConfig.clerkAnchor = 'roll';
  // The council has approved the sign-in service for ID checks (here: the test admin does it directly).
  await (await c.identity.setIssuer((await provider.getSigner(3)).address, 1, true, 'Online sign-up')).wait();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#device-option summary');
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.waitForSelector('#mail-option');
  await page.click('#mail-option summary');
  await page.fill('#mail-first', 'Sam');
  await page.fill('#mail-last', 'Lee');
  await page.fill('#mail-dob', '1990-02-14');
  await page.fill('#mail-street', '12 Oak Avenue');
  await page.fill('#mail-city', 'Portland');
  await page.fill('#mail-state', 'OR');
  await page.fill('#mail-zip', '97206');
  await page.click('#btn-mail-send');
  await page.waitForSelector('#mail-status >> text=Letter on its way', { timeout: 60_000 });
  const letter = postbox.outbox.at(-1);
  assert.deepEqual([letter.to.name, letter.to.address_line1, letter.to.address_zip], ['Sam Lee', '12 Oak Avenue', '97206']);

  // Days later: the code from the letter.
  await page.fill('#mail-code', 'NOTRIGHT');
  await page.click('#btn-mail-verify');
  await page.waitForSelector('#mail-status >> text=That code is not right');
  await page.fill('#mail-code', letter.code);
  await page.click('#btn-mail-verify');
  await page.waitForSelector('#mail-status >> text=you are now an ID-checked resident', { timeout: 60_000 });
  await page.waitForFunction(() => /Verified resident|full voting rights/i.test(document.querySelector('#membership .big')?.textContent || ''), null, { timeout: 30_000 });
  await shot('15-verified-by-mail');
  delete appConfig.clerkAnchor;
});

test('residents speak between votes: comments, a petition that opens its own poll, and an outcome rating', async () => {
  // The resident verified by mail in the previous test (ID-checked) is still signed in.
  await page.click('#nav-polls');
  await page.waitForSelector('#poll-1 .thread-box summary');
  await page.click('#poll-1 .thread-box summary');
  await page.fill('#c-poll-1', 'Please publish the spreadsheet in an open format too.');
  await page.click('#poll-1 .thread-box button[data-post]');
  await page.waitForSelector('#poll-1 .thread-box >> text=Please publish the spreadsheet in an open format too.', { timeout: 120_000 });
  assert.match(await page.textContent('#poll-1 .thread-box'), /Comments \(1\)/);
  assert.match(await page.textContent('#poll-1 .thread-box .comment'), /ID-checked resident/);
  // Mark it helpful, saying which way you lean: counted anonymously, by lean.
  await page.selectOption('#poll-1 .thread-box [data-lean]', '1');
  await page.click('#poll-1 .thread-box [data-mark="0"][data-helpful="1"]');
  await page.waitForSelector('#poll-1 .thread-box >> text=1 of 1 found this helpful', { timeout: 120_000 });
  const [marks] = await c.feedback.marks(require('../client/feedback').topicOf('poll', 1), 0, 1);
  assert.deepEqual(marks.map(Number), [0, 0, 0, 1, 0, 0]);

  // A petition: once it has enough signatures, its poll opens by itself.
  await page.click('#nav-petitions');
  await page.click('#screen-petitions details summary');
  await page.selectOption('#petition-kind', '0');
  await page.fill('#petition-title', 'Should the library open on Sundays?');
  await page.selectOption('#petition-tier', '1');
  await page.click('#btn-petition');
  await page.waitForSelector('#petition-status >> text=Petition started', { timeout: 60_000 });
  const pid = await c.feedback.petitionCount();
  const before = await c.vote.pollCount();
  await page.click(`#petition-${pid} button[data-sign]`);
  await page.waitForSelector(`#petition-${pid} >> text=opened by itself`, { timeout: 120_000 });
  assert.equal(await c.vote.pollCount(), before + 1n);
  assert.match(await page.textContent(`#petition-${pid}`), /1 of 1/);

  // Rate the finished Elm Street mandate.
  await page.click('#nav-mandates');
  await page.waitForSelector('#mandate-1 .rating-box button[data-score="4"]');
  await page.click('#mandate-1 .rating-box button[data-score="4"]');
  await page.waitForSelector('#mandate-1 .rating-box >> text=4.0 of 5 from 1 resident', { timeout: 120_000 });
  await shot('16-feedback');
});

test('a petition to deliver: signed by name, a paper sheet filed and handed over, checked and printed for the clerk', async () => {
  const P = require('../client/petitions');
  await page.click('#nav-petitions');
  await page.waitForSelector('#ppetition-section:not([hidden])', { timeout: 60_000 });
  await page.click('#ppetition-section details summary');
  await page.fill('#ppetition-title', 'Put a crosswalk at 5th and Main');
  await page.fill('#ppetition-recipient', 'City Clerk, Example City');
  await page.fill('#ppetition-body', 'Three crashes there this year.');
  await page.check('#ppetition-paper');
  await page.click('#btn-ppetition');
  await page.waitForSelector('#ppetition-status >> text=started', { timeout: 60_000 });
  const id = await c.petitions.petitionCount();
  const card = `#ppetition-${id}`;
  await page.waitForSelector(`${card} >> text=City Clerk, Example City`);

  // Signed by name: the consent box first.
  await page.click(`${card} details:has-text("Sign by name") summary`);
  await page.fill(`#pp-name-${id}`, 'Ana López');
  await page.fill(`#pp-place-${id}`, 'Example City');
  await page.click(`${card} [data-pp-sign]`);
  await page.waitForSelector(`${card} >> text=Tick the box to agree`);
  await page.check(`#pp-consent-${id}`);
  await page.click(`${card} [data-pp-sign]`);
  await page.waitForSelector(`#ppetition-${id} >> text=Signed by name. Thank you.`, { timeout: 120_000 });
  await page.waitForSelector(`#ppetition-${id} >> text=1 named signature`);

  // A paper sheet: its photo's fingerprint, the count, the circulator's statement.
  const photo = Buffer.from('a photo of signed sheet 1 (stand-in bytes)');
  await page.click(`#ppetition-${id} details:has-text("Paper sheets") summary`);
  await page.setInputFiles(`#pp-photo-${id}`, { name: 'sheet1.jpg', mimeType: 'image/jpeg', buffer: photo });
  await page.fill(`#pp-count-${id}`, '18');
  await page.fill(`#pp-circ-${id}`, 'Carla Ruiz');
  await page.click(`#ppetition-${id} [data-pp-sheet]`);
  await page.waitForSelector(`#ppetition-${id} >> text=Sheet filed: 18 signatures`, { timeout: 120_000 });
  // Receiving it: a different photo is refused; the right one is recorded.
  await page.click(`#ppetition-${id} details:has-text("Paper sheets") summary`);
  await page.fill(`#pp-rsheet-${id}`, '1');
  await page.setInputFiles(`#pp-rphoto-${id}`, { name: 'other.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('another photo') });
  await page.fill(`#pp-rname-${id}`, 'Eli Park');
  await page.fill(`#pp-rrole-${id}`, 'city clerk');
  await page.click(`#ppetition-${id} [data-pp-receive]`);
  await page.waitForSelector(`#ppetition-${id} >> text=That photo isn’t the one filed for this sheet`);
  await page.setInputFiles(`#pp-rphoto-${id}`, { name: 'sheet1.jpg', mimeType: 'image/jpeg', buffer: photo });
  await page.click(`#ppetition-${id} [data-pp-receive]`);
  await page.waitForSelector(`#ppetition-${id} >> text=Recorded: you received sheet 1.`, { timeout: 120_000 });

  // Check and deliver: everything re-read from the chain.
  await page.click(`#ppetition-${id} [data-pp-check]`);
  await page.waitForSelector(`#ppetition-${id} >> text=Everything checks.`, { timeout: 60_000 });
  assert.match(await page.textContent(`#ppetition-${id} .pp-report`), /1 named signature, each by a different person on the voter list; 1 paper sheet with 18 signatures/);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`#ppetition-${id} [data-pp-csv]`)]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  assert.match(csv, /"named","1","Ana López","Example City","1"/);
  assert.match(csv, /"paper sheet","1","","","18","0x[0-9a-f]{64}","Carla Ruiz","Eli Park \(city clerk\)/);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click(`#ppetition-${id} [data-pp-print]`)]);
  await popup.waitForLoadState();
  assert.match(await popup.textContent('body'), /To: City Clerk, Example City[\s\S]*Ana López[\s\S]*Carla Ruiz/);
  await popup.close();
  // The same check, from the chain alone, outside the app.
  // Names are not on the blockchain: the statements are files in the community's storage.
  const fetchStatement = async (cid) => (appIpfs[cid] ? new Uint8Array(appIpfs[cid].body) : null);
  const ck = await P.checkPetition({ petitions: new ethers.Contract(await c.petitions.getAddress(), P.PETITIONS_ABI, provider), board: c.notices.connect(provider), fetchStatement, id });
  assert.equal(ck.ok, true, ck.problems.join('; '));
  assert.equal(ck.sheets[0].photo, '0x' + require('node:crypto').createHash('sha256').update(photo).digest('hex'));
  await shot('16b-petition-to-deliver');
});

test("citizens' assembly: a drawn resident sees it on their phone and gets a seat code the organizer can check", async () => {
  const { drawOrder, checkAcceptCode, checkEndorsements } = require('../client/assembly');
  const text = JSON.stringify({ title: 'How should we make Main Street safer to cross?', reviewOf: { poll: 1 } }); // a review panel for poll 1
  await (await c.notices.post(text)).wait();
  const size = Number(await c.identity.leafCount(0));
  await (await c.assemblies.announce(0, size, 30, `nb:${ethers.keccak256(ethers.toUtf8Bytes(text))}`)).wait(); // as many seats as members: everyone is drawn
  const id = await c.assemblies.assemblyCount();
  await page.click('#nav-assemblies');
  await page.waitForSelector('#assembly-list >> text=Main Street safer', { timeout: 60_000 });
  assert.match(await page.textContent('#assembly-list'), /The draw happens in about/);
  for (let i = 0; i < 31; i++) await provider.send('evm_mine', []);
  await (await c.assemblies.draw(id)).wait();
  await page.click('#nav-assemblies');
  await page.waitForSelector('#assembly-list >> text=You were drawn', { timeout: 120_000 });
  await page.click('#assembly-list [data-seat]');
  const code = (await page.textContent('#assembly-list [data-seat-code] .addr')).trim();
  const order = await drawOrder({ assemblies: c.assemblies, provider, id });
  const net = await provider.getNetwork();
  const r = checkAcceptCode(code, { chainId: net.chainId, address: await c.assemblies.getAddress(), order });
  assert.equal(r.ok, true);
  await (await c.assemblies.acceptSeat(id, r.position)).wait();
  await page.click('#nav-assemblies');
  await page.waitForSelector('#assembly-list >> text=You have a seat on this assembly', { timeout: 60_000 });

  // The panel's draft statement: the seated resident endorses it on their phone.
  const post = async (doc) => {
    const t = JSON.stringify(doc);
    await (await c.notices.post(t)).wait();
    return `nb:${ethers.keccak256(ethers.toUtf8Bytes(t))}`;
  };
  const draft = { title: 'Most of the panel found a signalled crossing worth its cost.', for: ['Three crashes at Oak and Main last year'], against: ['$180,000 from the roads budget'], stage: 'draft' };
  const draftRef = await post(draft);
  await (await c.assemblies.report(id, draftRef)).wait();
  await page.click('#nav-assemblies');
  await page.waitForSelector('#assembly-list >> text=Draft: waiting for the panel members to endorse it', { timeout: 60_000 });
  await page.click('#assembly-list [data-endorse]');
  const endorsement = (await page.textContent('#assembly-list [data-endorse-code] .addr')).trim();
  const seated = new Set([r.position]);
  assert.deepEqual(checkEndorsements([endorsement], { chainId: net.chainId, address: await c.assemblies.getAddress(), id, ref: draftRef, order, seated }).positions, [r.position]);
  await (await c.assemblies.report(id, await post({ ...draft, stage: 'final', draft: draftRef, endorsements: [endorsement] }))).wait();
  // Shown with the poll it reviews, each endorsement checked on the phone.
  await page.click('#nav-polls');
  await page.waitForSelector('#poll-1 .review-box >> text=Endorsed by', { timeout: 60_000 });
  assert.match(await page.textContent('#poll-1 .review-box'), /Citizens' review panel[\s\S]*signalled crossing[\s\S]*Three crashes[\s\S]*\$180,000[\s\S]*Endorsed by 1 of 1/);
});

test("People's Agenda: a resident adds an issue on their phone, then ranks with priority credits", async () => {
  // Every item can be shared from the person's own accounts, pre-filled with a link back to it.
  await page.click('#nav-polls');
  await page.waitForSelector('#poll-1 details.share summary', { timeout: 60_000 });
  const x = await page.getAttribute('#poll-1 details.share a:has-text("X")', 'href');
  assert.match(decodeURIComponent(x), /^https:\/\/twitter\.com\/intent\/tweet\?text=.*have your say on Promissa.*&url=.*#poll-1$/);
  assert.match(decodeURIComponent(await page.getAttribute('#poll-1 details.share a:has-text("Bluesky")', 'href')), /bsky\.app\/intent\/compose\?text=.*#poll-1$/);
  // Any proposal can be translated (AI, labelled, the original kept) or read aloud by the device.
  await page.selectOption('#poll-1 [data-translate]', 'vi');
  await page.waitForSelector('#poll-1 >> text=Machine translation by AI', { timeout: 30_000 });
  assert.match(await page.textContent('#poll-1 [data-translation]'), /^\s*\[vi\] /);

  const seed = JSON.stringify({ title: 'Winter 2027: what should Demo Town work on?' });
  await (await c.notices.post(seed)).wait();
  await (await c.agenda.openSeason(0, 600, 86_400, 16, `nb:${ethers.keccak256(ethers.toUtf8Bytes(seed))}`)).wait();
  const id = await c.agenda.seasonCount();
  const common = JSON.stringify({ title: 'Housing costs', category: 'housing' });
  await (await c.notices.post(common)).wait();
  await (await c.agenda.addIssue(id, `nb:${ethers.keccak256(ethers.toUtf8Bytes(common))}`)).wait();

  await page.click('#nav-agenda');
  await page.waitForSelector(`#agenda-${id} [data-add] summary`, { timeout: 60_000 });
  await page.click(`#agenda-${id} [data-add] summary`);
  // AI writing help: rough notes in, a clearer draft with a feasibility checklist out; nothing is published until the person adds it.
  await page.fill(`#agenda-${id} [data-issue-title]`, 'crossing near the school unsafe kids');
  await page.click(`#agenda-${id} [data-help-issue] [data-ai-help]`);
  await page.waitForSelector(`#agenda-${id} [data-help-issue] >> text=Who is responsible`, { timeout: 30_000 });
  await page.click(`#agenda-${id} [data-help-issue] [data-ai-use]`);
  assert.match(await page.inputValue(`#agenda-${id} [data-issue-title]`), /^Clearer: crossing near the school/);
  assert.match(await page.inputValue(`#agenda-${id} [data-issue-body]`), /Done when: a signalled crossing is installed/);
  await page.fill(`#agenda-${id} [data-issue-body]`, '');
  // Typing something already there: the phone points to it, so support isn't split.
  await page.fill(`#agenda-${id} [data-issue-title]`, 'Housing costs are far too high');
  await page.waitForSelector(`#agenda-${id} [data-similar]:not([hidden]) >> text=Housing costs`);
  await page.fill(`#agenda-${id} [data-issue-title]`, 'Safer crossings near schools');
  await page.selectOption(`#agenda-${id} [data-issue-topic]`, 'roads');
  await page.click(`#agenda-${id} [data-issue-send]`);
  await page.waitForSelector(`#agenda-${id} >> text=You have added your issue this season`, { timeout: 120_000 });
  assert.match(await page.textContent(`#agenda-${id}`), /Safer crossings near schools[\s\S]*Roads and transport/);

  // Adding closes; ranking opens. 3 credits on crossings (9) and 2 on housing (4): 13 of 16.
  await provider.send('evm_increaseTime', [601]);
  await provider.send('evm_mine', []);
  await page.click('#nav-agenda');
  await page.waitForSelector(`#agenda-${id} [data-rank-send]`, { timeout: 60_000 });
  for (let i = 0; i < 3; i++) await page.click(`#agenda-${id} [data-plus="1"]`);
  for (let i = 0; i < 2; i++) await page.click(`#agenda-${id} [data-plus="0"]`);
  assert.match(await page.textContent(`#agenda-${id} [data-used]`), /Used 13 of 16/);
  await page.click(`#agenda-${id} [data-plus="0"]`); // 3 + 3 would cost 18: not allowed
  assert.equal(await page.isDisabled(`#agenda-${id} [data-rank-send]`), true);
  await page.click(`#agenda-${id} [data-minus="0"]`);
  await page.click(`#agenda-${id} [data-rank-send]`);
  await page.waitForSelector(`#agenda-${id} >> text=1 of`, { timeout: 120_000 });
  const [, credits] = await c.agenda.issues(id);
  assert.deepEqual(credits.map(Number), [2, 3]);
  assert.match(await page.textContent(`#agenda-${id} ol.list li:first-child`), /Safer crossings near schools[\s\S]*3 credits · 60%/);

  // Candidates answer the residents' issues; this resident's phone ranks them by match.
  await (await c.agenda.addCandidate(id, admin.address, 'Rivera', 'Mayor', 'Party A')).wait();
  await (await c.agenda.addCandidate(id, clerk.address, 'Chen', 'Mayor', 'Party B')).wait();
  const [riv, chen] = await c.agenda.candidatesOf(id);
  await (await c.agenda.statePositions(riv, [0, 1], [-1, 2], [1, 3], '')).wait(); // housing: oppose; crossings: strongly support
  await (await c.agenda.connect(clerk).statePositions(chen, [0, 1], [2, -2], [3, 3], '')).wait();
  await page.click('#nav-agenda');
  await page.waitForSelector(`#agenda-${id} [data-compare] summary`, { timeout: 60_000 });
  await page.click(`#agenda-${id} [data-compare] summary`);
  await page.selectOption(`#agenda-${id} [data-my-stance="1"]`, '2');
  await page.selectOption(`#agenda-${id} [data-my-weight="1"]`, '3');
  await page.selectOption(`#agenda-${id} [data-my-stance="0"]`, '-1');
  await page.click(`#agenda-${id} [data-match]`);
  await page.waitForSelector(`#agenda-${id} [data-matches] li`);
  const matches = await page.textContent(`#agenda-${id} [data-matches]`);
  assert.match(matches, /Mayor[\s\S]*Rivera: 100% match[\s\S]*Chen: \d+% match/);
  assert.doesNotMatch(matches, /Party A/); // party labels are off unless residents vote to show them
});

test('most requested petitions are ranked, and times count down live', async () => {
  await page.reload(); // the test chain's clock jumped ahead; a fresh visit reads it again
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('#nav-petitions');
  if (!(await page.$eval('#screen-petitions details', (d) => d.open))) await page.click('#screen-petitions details summary');
  await page.selectOption('#petition-kind', '0');
  await page.fill('#petition-title', 'Add a crosswalk on Main Street');
  await page.selectOption('#petition-category', 'roads');
  await page.selectOption('#petition-tier', '1');
  await page.click('#btn-petition');
  await page.waitForSelector('#petition-status >> text=Petition started', { timeout: 60_000 });
  const pid = await c.feedback.petitionCount();
  await page.waitForSelector(`#petition-${pid} >> text=#1 most requested`, { timeout: 60_000 });
  assert.match(await page.textContent(`#petition-${pid}`), /started (just now|\d+s ago|\d+m)/);
  assert.match(await page.textContent(`#petition-${pid} h3`), /Roads and transport/);
  await page.click('#petition-sort-new');
  await page.waitForSelector('#petition-sort-new[aria-pressed="true"]');
  await page.selectOption('#petition-filter', 'health');
  await page.waitForSelector('#petition-list >> text=No petitions on this topic yet');
  await page.selectOption('#petition-filter', 'roads');
  await page.waitForSelector(`#petition-${pid}`);

  // Home: one list of everything open, ranked by urgency and importance, filterable by topic.
  await page.click('#nav-polls');
  await page.waitForSelector('#attention li', { timeout: 60_000 });
  const attn = await page.textContent('#attention');
  assert.match(attn, /(Urgent|Soon|Upcoming)/, attn);
  const levels = await page.$$eval('#attention li', (lis) => lis.map((li) => li.className));
  const rank = { 'attn urgent': 0, 'attn soon': 1, 'attn upcoming': 2 };
  assert.deepEqual([...levels].sort((a, b) => rank[a] - rank[b]), levels, 'more urgent items come first');
  await page.waitForSelector('#attention-filters button[data-cat="all"][aria-pressed="true"]');

  // Countdown alerts: follow an item, put it on the calendar with alerts, and get an alert in the app.
  await page.click('#attention li:first-child [data-follow]');
  await page.waitForSelector('#attention li:first-child [data-follow][aria-pressed="true"]');
  const href = await page.getAttribute('#attention li:first-child a[download]', 'href');
  const ics = decodeURIComponent(href.replace(/^data:text\/calendar;charset=utf-8,/, ''));
  assert.match(ics, /TRIGGER;RELATED=END:-P1D[\s\S]*TRIGGER;RELATED=END:-PT8H[\s\S]*TRIGGER;RELATED=END:-PT1H/);
  await page.click('#attention-card details:has(#reminder-settings) summary');
  await page.click('#reminder-settings [data-off="604800"]'); // add "1 week before"
  await page.waitForSelector('#reminder-settings [data-off="604800"][aria-pressed="true"]');
  await page.selectOption('#remind-scope', 'all');
  await page.click('#btn-refresh');
  await page.waitForSelector('#toasts .toast', { timeout: 60_000 });
  assert.match(await page.textContent('#toasts .toast'), /left: /);
  await shot('18-attention');
  for (const b of await page.$$('#toasts .toast button')) await b.click();

  const dash = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  dash.on('pageerror', (e) => errors.push(e.message));
  await dash.goto(`${appUrl}dashboard.html`);
  await dash.waitForSelector('#requested li', { timeout: 60_000 });
  await dash.waitForSelector('#attention li', { timeout: 60_000 });
  assert.match(await dash.textContent('#requested'), /Roads and transport/);
  assert.match(await dash.textContent('#requested'), /#1 · Petition \d+[\s\S]*Add a crosswalk on Main Street/);
  const first = await dash.textContent('#requested .countdown');
  await dash.waitForFunction((t) => document.querySelector('#requested .countdown').textContent !== t, first, { timeout: 5000 });
  assert.deepEqual(errors, []);
  await dash.close();
});

test('photos and documents: take, scan, AI reads them, fingerprints check out, takedowns hide them', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YaNBEmIY1TCqYfhqAAAeBCwQMwPSngAAAABJRU5ErkJggg==', 'base64');
  await page.click('#nav-petitions');
  if (!(await page.$eval('#screen-petitions details', (d) => d.open))) await page.click('#screen-petitions details summary');
  await page.fill('#petition-title', 'Fix the pothole on Elm Street');
  await page.waitForSelector('#petition-attach [data-pick="library"]', { state: 'attached', timeout: 30_000 });
  await page.setInputFiles('#petition-attach [data-pick="library"]', { name: 'pothole.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('#petition-attach .attach-list li', { timeout: 120_000 });
  assert.equal(await page.inputValue('#petition-attach [data-alt="0"]'), 'A deep pothole on Elm Street'); // AI wrote the description
  assert.match(await page.textContent('#petition-attach'), /AI noticed private details: a car licence plate/);
  // A Testimonia seal for the photo as it was taken: that original is stored unchanged, not shrunk.
  const rawSha = require('node:crypto').createHash('sha256').update(png).digest('hex');
  const sealRecord = { format: 'attest-file/1', file: { sha256: rawSha, name: 'pothole.png', mediaType: 'image/png' }, signer: { keyId: 'b'.repeat(64) }, sig: 'x' };
  await page.click('#petition-attach .attach-list li summary >> text=Testimonia seal');
  await page.fill('#petition-attach [data-seal="0"]', `https://testimonia.example/#proof=${Buffer.from(JSON.stringify(sealRecord)).toString('base64url')}`);
  await page.press('#petition-attach [data-seal="0"]', 'Tab');
  await page.waitForSelector('#petition-attach >> text=sealed original is stored exactly as Testimonia sealed it', { timeout: 120_000 });
  // A two-page scan becomes one PDF.
  await page.setInputFiles('#petition-attach [data-pick="scan"]', { name: 'p1.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('#petition-attach >> text=1 page scanned');
  await page.setInputFiles('#petition-attach p.note [data-pick="scan"]', { name: 'p2.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('#petition-attach >> text=2 pages scanned');
  await page.click('#petition-attach [data-done]');
  await page.waitForSelector('#petition-attach .attach-list li:nth-child(2) >> text=scan-2-pages.pdf', { timeout: 120_000 });
  await page.click('#btn-petition');
  await page.waitForSelector('#petition-status >> text=Petition started', { timeout: 60_000 });
  const pid = await c.feedback.petitionCount();
  await page.waitForSelector(`#petition-${pid} .attachments img[alt="A deep pothole on Elm Street"]`, { timeout: 60_000 });
  const rec = JSON.parse(await c.notices.read((await c.feedback.getPetition(pid)).ref.slice(3)));
  assert.equal(rec.attachments?.length, 2, JSON.stringify(rec.attachments?.map((x) => [x.name, x.type, x.cid])));
  assert.match(await page.textContent(`#petition-${pid} .attachments`), /scan-2-pages\.pdf/);
  await page.click(`#petition-${pid} .attachments [data-check] >> nth=0`);
  await page.waitForSelector(`#petition-${pid} >> text=Matches its fingerprint on the public record`, { timeout: 30_000 });
  // The published document carries each file's fingerprint and what AI read.
  const doc = JSON.parse(await c.notices.read((await c.feedback.getPetition(pid)).ref.slice(3)));
  assert.equal(doc.attachments.length, 2);
  assert.match(doc.attachments[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(doc.attachments[1].type, 'application/pdf');
  assert.equal(doc.attachments[0].sha256, rawSha); // the sealed original, unchanged
  assert.deepEqual([doc.attachments[0].seal.by, doc.attachments[0].seal.keyId, doc.attachments[0].seal.sealDigest], ['testimonia', 'b'.repeat(64), null]);
  assert.match(await page.textContent(`#petition-${pid} .attachments`), /Sealed by Testimonia: check it \(not yet anchored on Base\)/);
  // ✔ Verify: a public page with the record, a check for a file someone was sent, a stamped print copy and a verify card.
  const ref = (await c.feedback.getPetition(pid)).ref;
  assert.ok(await page.$(`#petition-${pid} a[href*="verify.html?ref=${encodeURIComponent(ref)}"]`), 'a Verify link on the item');
  const v = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await v.goto(`${appUrl}verify.html?ref=${encodeURIComponent(ref)}`);
  await v.waitForSelector('#verify >> text=On the public record', { timeout: 60_000 });
  assert.match(await v.textContent('#verify'), /Fix the pothole on Elm Street/);
  await v.setInputFiles('#verify-file', { name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('not the poster') });
  await v.waitForSelector('#verify-result >> text=not on this record');
  assert.match(await v.textContent('#verify'), /Verify: http/); // a plain line to add to posts
  assert.ok(await v.$('#verify [data-stamp]'), 'a stamped print copy for the photo');
  const [card] = await Promise.all([v.waitForEvent('download'), v.click('#verify-card')]);
  assert.equal(card.suggestedFilename(), 'promissa-verify-card.png');
  await v.goto(`${appUrl}verify.html?ref=${encodeURIComponent('nb:0x' + '1'.repeat(64))}`);
  await v.waitForSelector('#verify >> text=not on the public record');
  await v.close();
  // A takedown: the file stops being served, and the app says so.
  const res = await fetch(`${appConfig.identityService}/upload/remove`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer takedown-token' }, body: JSON.stringify({ cid: doc.attachments[0].cid, reason: 'licence plate' }) });
  assert.equal(res.status, 200);
  await page.reload();
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('#nav-petitions');
  await page.waitForSelector(`#petition-${pid} >> text=A file here was taken down`, { timeout: 60_000 });
  await shot('19-attachments');
});

test('evidence from Testimonia: handed over tab to tab, added unchanged with its seal; or as words to paste', async () => {
  // A stand-in for Testimonia on its own address: it opens Promissa and hands over a sealed photo and its record.
  const fake = require('node:http').createServer((_q, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Testimonia</title><script>window.handOver=async(url,files)=>{const w=window.open(url+"#from=testimonia");await new Promise((r)=>addEventListener("message",(e)=>{if(e.source===w&&e.data&&e.data.type==="promissa-ready/1")r()}));const fs=files.map((f)=>({name:f.name,type:f.type,bytes:new Uint8Array(f.bytes).buffer}));w.postMessage({type:"testimonia-evidence/1",files:fs},new URL(url).origin,fs.map((f)=>f.bytes));return true}</script>');
  });
  const port = await listen(fake);
  appConfig.testimoniaUrl = `http://127.0.0.1:${port}/`;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const sha = require('node:crypto').createHash('sha256').update(png).digest('hex');
  const record = { format: 'attest-file/1', file: { sha256: sha, name: 'sealed.png' }, signer: { keyId: 'c'.repeat(64) }, sig: 'x' };
  const t = await page.context().newPage();
  await t.goto(`http://127.0.0.1:${port}/`);
  const files = [{ name: 'sealed.png', type: 'image/png', bytes: [...png] }, { name: 'sealed.png.json', type: 'application/json', bytes: [...Buffer.from(JSON.stringify(record))] }];
  const [tab] = await Promise.all([t.waitForEvent('popup'), t.evaluate(([url, f]) => window.handOver(url, f), [appUrl, files])]);
  await tab.waitForSelector('#handoff-note >> text=2 files from Testimonia are here', { timeout: 60_000 }); // the photo and its seal record
  await tab.click('#btn-device');
  await tab.waitForSelector('#screen-home:not([hidden])', { timeout: 60_000 });
  await tab.click('#nav-petitions');
  if (!(await tab.$eval('#screen-petitions details', (d) => d.open))) await tab.click('#screen-petitions details summary');
  await tab.click('#petition-attach [data-handoff]', { timeout: 30_000 });
  await tab.waitForSelector('#petition-attach >> text=Added 1 file from Testimonia, unchanged, with their seals', { timeout: 120_000 });
  await tab.fill('#petition-title', 'Clear the blocked drain on Oak Street');
  await tab.click('#btn-petition');
  await tab.waitForSelector('#petition-status >> text=Petition started', { timeout: 60_000 });
  const pid = await c.feedback.petitionCount();
  const doc = JSON.parse(await c.notices.read((await c.feedback.getPetition(pid)).ref.slice(3)));
  assert.equal(doc.attachments[0].sha256, sha); // unchanged: the seal still checks
  assert.deepEqual([doc.attachments[0].seal.by, doc.attachments[0].seal.keyId], ['testimonia', 'c'.repeat(64)]);
  await tab.close();
  await t.close();
  // Words to paste, when Testimonia can't hand over directly.
  const words = 'Evidence from Testimonia: a content check of “drain.jpg”, sealed with its report.';
  const w = await page.context().newPage();
  await w.goto(`${appUrl}#evidence=${Buffer.from(words).toString('base64url')}`);
  await w.waitForSelector('#handoff-note >> text=Evidence from Testimonia, ready to paste', { timeout: 60_000 });
  assert.equal(await w.inputValue('#handoff-note textarea'), words);
  assert.doesNotMatch(w.url(), /#evidence=/);
  await w.close();
  delete appConfig.testimoniaUrl;
});

test('government bodies: set up from a template, public agenda with notice, roll-call vote, on the dashboard', async () => {
  await page.click('#nav-account');
  const auto = ethers.getAddress((await page.textContent('#account-address')).trim());
  await (await c.bodies.grantRole(await c.bodies.REGISTRAR_ROLE(), auto)).wait();
  await (await admin.sendTransaction({ to: auto, value: ethers.parseEther('1') })).wait();

  // A registrar sets up a city council from the template, with a shorter notice for the test.
  await page.click('#nav-polls');
  await page.waitForSelector('#nav-admin:not([hidden])', { timeout: 60_000 });
  await page.click('#nav-admin');
  await page.waitForSelector('#admin-bodies:not([hidden])', { timeout: 60_000 });

  // A whole organization from a template: a state gets a House and a Senate, in that order.
  await page.click('#org-setup summary');
  await page.selectOption('#org-type', 'state');
  await page.fill('#org-name', 'Example State');
  const plan = await page.textContent('#org-bodies');
  assert.match(plan, /Example State House of Representatives[\s\S]*Then: Example State Senate[\s\S]*Example State Senate[\s\S]*Governor's account/);
  assert.match(await page.textContent('#org-rules'), /Signatures that force a vote/);
  const before = await c.bodies.bodyCount();
  await page.click('#btn-org-create');
  await page.waitForFunction((q) => /Created|failed/.test(document.querySelector(q).textContent), '#org-status', { timeout: 120_000 });
  assert.match(await page.textContent('#org-status'), /Created Example State House of Representatives, Example State Senate/);
  assert.equal(await c.bodies.bodyCount(), before + 2n);
  const senateId = before + 2n;
  const [senate] = await c.bodies.getBody(senateId);
  assert.deepEqual([senate.name, Number(senate.seats), senate.passOfSeats], ['Example State Senate', 40, true]);

  await page.selectOption('#body-template', 'city');
  assert.equal(await page.inputValue('#body-seats'), '7');
  await page.fill('#body-name', 'Example City Council');
  await page.fill('#body-notice', '0.5');
  await page.fill('#body-vote', '1');
  await page.click('#btn-body-save');
  await page.waitForFunction((q) => /done|failed/.test(document.querySelector(q).textContent), '#body-status', { timeout: 60_000 });
  assert.match(await page.textContent('#body-status'), /done/);
  const bodyId = await c.bodies.bodyCount();
  const [rules] = await c.bodies.getBody(bodyId);
  assert.deepEqual([rules.name, Number(rules.seats), Number(rules.noticeMinutes), Number(rules.residentTier), rules.explainDissent], ['Example City Council', 7, 30, 2, true]);

  // Seats: this account and the city clerk.
  await page.waitForSelector(`#body-seat-body option[value="${bodyId}"]`, { state: 'attached' });
  await page.selectOption('#body-seat-body', String(bodyId));
  await page.fill('#body-seat-name', 'District 1');
  await page.fill('#body-seat-address', auto);
  await page.click('#btn-body-seat');
  await page.waitForFunction((q) => /done|failed/.test(document.querySelector(q).textContent), '#body-seat-status', { timeout: 60_000 });
  assert.match(await page.textContent('#body-seat-status'), /done/);
  await (await c.bodies.seat(bodyId, clerk.address, 'District 2', 0)).wait();

  // A member puts an item on the agenda: published now, voting opens after the notice.
  await page.click('#nav-bodies');
  await page.waitForSelector(`#body-${bodyId} details.propose summary`, { timeout: 60_000 });
  await page.click(`#body-${bodyId} details.propose summary`);
  await page.fill(`#body-${bodyId} .propose [data-f="title"]`, 'Repave Elm Street in 2027');
  await page.fill(`#body-${bodyId} .propose [data-f="body"]`, 'Full repaving between 1st and 9th, budget $1.2M.');
  await page.selectOption(`#body-${bodyId} .propose [data-f="cat"]`, 'roads');
  await page.click(`#body-${bodyId} [data-propose]`);
  const motionId = await (async () => {
    for (let i = 0; i < 120; i++) {
      const n = await c.bodies.motionCount();
      if (n > 0n) return n;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('no motion');
  })();
  await page.waitForSelector(`#motion-${motionId} >> text=On the agenda`, { timeout: 60_000 });
  assert.match(await page.textContent(`#motion-${motionId}`), /voting opens in/);
  assert.match(await page.textContent(`#motion-${motionId}`), /Roads and transport/);

  // After the notice period: this member votes from the app, the other member from their account.
  await provider.send('evm_increaseTime', [31 * 60]);
  await provider.send('evm_mine', []);
  await page.click('#nav-bodies');
  await page.waitForSelector(`#motion-${motionId} [data-vote="${motionId}:1"]`, { timeout: 60_000 });
  await page.click(`#motion-${motionId} [data-vote="${motionId}:1"]`);
  await page.waitForSelector(`#motion-${motionId} >> text=1 Yes`, { timeout: 60_000 });
  await (await c.bodies.connect(clerk).castVote(motionId, 1, 'Long overdue')).wait();
  await page.click('#nav-bodies');
  await page.waitForSelector(`#motion-${motionId} [data-count]`, { timeout: 60_000 });
  await page.click(`#motion-${motionId} [data-count]`);
  await page.waitForSelector(`#motion-${motionId} >> text=Adopted`, { state: 'attached', timeout: 60_000 });
  await page.click(`#body-${bodyId} [data-body-filter] [data-show="decided"]`);
  await page.waitForSelector(`#motion-${motionId} >> text=Adopted`, { timeout: 30_000 });
  assert.match(await page.textContent(`#motion-${motionId}`), /Long overdue/);

  // An adopted item goes on to the next body, with a link back.
  await (await c.bodies.seat(senateId, auto, 'Seat 1', 0)).wait();
  await page.click('#nav-bodies');
  await page.waitForSelector(`#motion-${motionId} [data-forward]`, { state: 'attached', timeout: 60_000 });
  await page.click(`#motion-${motionId} details:has([data-forward]) summary`);
  await page.selectOption(`#motion-${motionId} [data-f="target"]`, String(senateId));
  await page.click(`#motion-${motionId} [data-forward]`);
  const next = motionId + 1n;
  await page.waitForSelector(`#motion-${next} >> text=Comes from Example City Council, which adopted it 2–0`, { timeout: 60_000 });
  assert.equal((await c.bodies.getMotion(next)).m.bodyId, senateId);

  // Roles: the registrar makes this member the council's clerk too.
  await page.click('#nav-admin');
  await page.waitForSelector(`#body-role-body option[value="${bodyId}"]`, { state: 'attached', timeout: 60_000 });
  await page.selectOption('#body-role-body', String(bodyId));
  await page.fill('#body-role-address', auto);
  await page.check('#body-role-clerk');
  await page.click('#btn-body-role');
  await page.waitForFunction(() => /done|failed/.test(document.querySelector('#body-role-status').textContent), null, { timeout: 60_000 });
  assert.match(await page.textContent('#body-role-status'), /done/);
  assert.equal(await c.bodies.holds(bodyId, auto, 2), true);
  await page.click('#nav-bodies');
  await page.waitForSelector(`#body-${bodyId} >> text=Your roles here: member, clerk`, { timeout: 60_000 });

  // Recusal: a member steps aside on a new item, with a public reason.
  await page.click(`#body-${bodyId} details.propose:has([data-propose]) summary`);
  await page.fill(`#body-${bodyId} .propose [data-f="title"]`, 'Contract with Acme Paving');
  await page.click(`#body-${bodyId} [data-propose]`);
  const item = motionId + 2n;
  await page.waitForSelector(`#motion-${item} details:has([data-recuse]) summary`, { timeout: 60_000 });
  await page.click(`#motion-${item} details:has([data-recuse]) summary`);
  await page.fill(`#motion-${item} [data-f="recuseWhy"]`, 'My brother owns Acme Paving');
  await page.click(`#motion-${item} [data-recuse]`);
  await page.waitForSelector(`#motion-${item} >> text=1 recused`, { timeout: 60_000 });
  assert.match(await page.textContent(`#motion-${item}`), /Recused[\s\S]*My brother owns Acme Paving/);

  // A closed session: recorded with a reason and a sealed fingerprint; published later, unchanged.
  await page.click(`#body-${bodyId} details:has([data-closed]) summary`);
  await page.fill(`#body-${bodyId} [data-f="csCite"]`, 'Open Meetings Act, personnel exception');
  await page.fill(`#body-${bodyId} [data-f="csMinutes"]`, 'Interviewed two applicants for city manager. No action taken.');
  const due = new Date((Number((await provider.getBlock('latest')).timestamp) + 30 * 86_400) * 1000).toISOString().slice(0, 10);
  await page.fill(`#body-${bodyId} [data-f="csBy"]`, due);
  await page.click(`#body-${bodyId} [data-closed]`);
  await page.waitForSelector(`#body-${bodyId} >> text=Closed session 1`, { state: 'attached', timeout: 60_000 });
  assert.equal(await c.bodyRecords.sessionCount(), 1n);
  await page.click(`#body-${bodyId} details:has([data-publish]) summary`);
  await page.waitForFunction((b) => document.querySelector(`#body-${b} [data-f="pubText"]`)?.value.includes('Interviewed'), String(bodyId), { timeout: 30_000 }); // kept on this device
  await page.click(`#body-${bodyId} [data-publish]`);
  await page.waitForSelector(`#body-${bodyId} >> text=Minutes published, matching their seal`, { state: 'attached', timeout: 60_000 });
  assert.ok(Number((await c.bodyRecords.getSession(1)).s.publishedAt) > 0);

  const dash = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  dash.on('pageerror', (e) => errors.push(e.message));
  await dash.goto(`${appUrl}dashboard.html`);
  await dash.waitForSelector('#bodies >> text=Example City Council', { timeout: 60_000 });
  assert.match(await dash.textContent('#bodies'), /Repave Elm Street in 2027[\s\S]*2 Yes · 0 No/);
  assert.match(await dash.textContent('#bodies'), /Example State Senate/);
  assert.deepEqual(errors, []);
  await dash.close();
  await shot('17-bodies');
});

test('paper ballots: check in on the phone, clerks record and confirm, each person counted once', async () => {
  const text = JSON.stringify({ title: 'Open the pool on Sundays?', body: 'Paper and online.', options: ['Yes', 'No'] });
  await (await c.notices.post(text)).wait();
  await (await c.vote.createPoll(await c.identity.groupId(1), 86_400, 1, 2, 0, '0x', `nb:${ethers.keccak256(ethers.toUtf8Bytes(text))}`, 0)).wait();
  const pollId = await c.vote.pollCount();
  await (await c.tallies.contestForPoll(pollId, 2)).wait();
  const contest = await c.tallies.contestOfPoll(pollId);
  await (await c.tallies.addPlace(contest, 'Main Library')).wait();

  // The voter votes online (No), then changes their mind online (Yes): only the latest counts.
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} button.choice[data-option="1"]`, { timeout: 60_000 });
  await page.click(`#poll-${pollId} button.choice[data-option="1"]`);
  await page.waitForSelector(`#poll-${pollId} details.change-vote summary`, { timeout: 120_000 });
  await page.click(`#poll-${pollId} details.change-vote summary`);
  await page.click(`#poll-${pollId} details.change-vote button.choice[data-option="0"]`);
  await page.waitForSelector(`#poll-${pollId} >> text=Your vote is changed`, { timeout: 120_000 });
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [1, 0]);
  await page.waitForSelector(`#poll-${pollId} [data-checkvote]`, { timeout: 60_000 });
  await page.click(`#poll-${pollId} [data-checkvote]`);
  await page.waitForSelector(`#poll-${pollId} [data-receipt] >> text=Counted`, { timeout: 60_000 });
  assert.equal(await page.isVisible(`#poll-${pollId} [data-receipt] details.reveal p`), false); // the choice stays hidden until asked
  await page.click(`#poll-${pollId} [data-receipt] details.reveal summary`);
  assert.match(await page.textContent(`#poll-${pollId} [data-receipt] details.reveal`), /This ballot: Yes/);

  // Then they go to the library, check in on their phone (a code for the clerk), and vote No on paper.
  // (The poll list refreshes itself a moment after a vote, which can close the section again: retry.)
  for (let i = 0; i < 5; i++) {
    await page.evaluate((id) => { const d = document.querySelector(`#poll-${id} .tallies-box details.checkin`); if (d) d.open = true; }, String(pollId));
    if (await page.waitForSelector(`#poll-${pollId} [data-checkin]`, { state: 'visible', timeout: 5_000 }).then(() => true, () => false)) break;
  }
  await page.click(`#poll-${pollId} [data-checkin]`);
  // The code stays on the poll for the clerk; paper is final: no more online voting or changes.
  await page.waitForSelector(`#poll-${pollId} [data-paper-code]`, { timeout: 120_000 }).catch(async () => {
    await page.click('#nav-polls');
    await page.waitForSelector(`#poll-${pollId} [data-paper-code]`, { timeout: 60_000 });
  });
  const code = (await page.textContent(`#poll-${pollId} [data-paper-code]`)).trim();
  assert.match(code, /^\d{6}$/);
  assert.equal(Number(await c.tallies.checkIns(contest, 0)), 1);
  assert.match(await page.textContent(`#poll-${pollId}`), /Your paper ballot is your vote and it is final/);
  assert.equal(await page.locator(`#poll-${pollId} details.change-vote`).count(), 0);

  // One clerk records the library's paper count; this account, as a second clerk, confirms it.
  const auto = ethers.getAddress((await page.evaluate(() => document.querySelector('#account-address').textContent)).trim() || ethers.ZeroAddress);
  await (await c.tallies.grantRole(await c.tallies.CLERK_ROLE(), auto)).wait();
  assert.equal(await c.tallies.record.staticCall(contest, { place: 0, counts: [0, 2], ballots: 2, ref: '', replaces: 0, reason: '' }).catch((e) => c.tallies.interface.parseError(e.data)?.name), 'MoreBallotsThanCheckIns');
  await (await c.tallies.record(contest, { place: 0, counts: [0, 1], ballots: 1, ref: '', replaces: 0, reason: '' })).wait();
  await page.click('#nav-polls');
  await page.waitForSelector('#nav-admin:not([hidden])', { timeout: 60_000 });
  await page.click('#nav-admin');
  await page.waitForSelector('#admin-todo a >> text=Confirm tally', { timeout: 60_000 });
  await page.click('#admin-todo a:has-text("Confirm tally")');
  await page.waitForSelector('#admin-tallies [data-confirm]', { timeout: 60_000 });
  assert.match(await page.textContent('#admin-tallies'), new RegExp(`Main Library: 1 checked in · latest codes: ${code}`));
  await page.click('#admin-tallies [data-confirm]');
  await page.waitForSelector('#admin-tallies >> text=Nothing to confirm', { timeout: 60_000 });

  // The poll counts this person once: their paper No, not their online Yes.
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} .tallies-box >> text=voted online and then on paper`, { timeout: 120_000 });
  assert.match(await page.textContent(`#poll-${pollId} .tallies-box`), /Everyone, online and on paper: Yes 0 · No 1/);
  await page.click(`#poll-${pollId} [data-checkvote]`);
  await page.waitForSelector(`#poll-${pollId} [data-receipt] >> text=Counted`, { timeout: 60_000 });
  assert.match(await page.textContent(`#poll-${pollId} [data-receipt]`), /paper ballot is the one that counts/);
  // Anyone can confirm a receipt in Search, without learning who cast it.
  const receipt = await page.getAttribute(`#poll-${pollId} .receipt-box [data-copy]`, 'data-copy');
  assert.match(receipt, new RegExp(`^${pollId}:\\d{20,}$`));
  await page.click('#nav-search');
  await page.fill('#search-q', receipt);
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=Counted', { timeout: 60_000 });
  await page.fill('#search-q', `${pollId}:123456789012345678901234567890`);
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=No ballot with this code', { timeout: 60_000 });

  // Anyone can download the results, online and paper, as a spreadsheet.
  const dash = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await dash.goto(`${appUrl}dashboard.html#h-downloads`);
  await dash.waitForSelector('#downloads [data-download="polls"][data-format="csv"]');
  const [dl] = await Promise.all([dash.waitForEvent('download', { timeout: 120_000 }), dash.click('#downloads [data-download="polls"][data-format="csv"]')]);
  assert.match(dl.suggestedFilename(), /^promissa-polls-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  assert.match(csv, /^\ufeffpoll,question,status/);
  assert.match(csv, new RegExp(`\\n${pollId},Open the pool on Sundays\\?,open,.*,Yes: 1; No: 0,1,Yes: 0; No: 1,`));
  const [all] = await Promise.all([dash.waitForEvent('download', { timeout: 180_000 }), dash.click('#downloads [data-download="all"]')]);
  const data = JSON.parse(fs.readFileSync(await all.path(), 'utf8'));
  assert.ok(data.polls.length >= 1 && Array.isArray(data.paper) && data.paper.some((r) => r.place === 'Main Library' && r.confirmed));
  await dash.close();
});

test('a community can choose "last vote counts": a later online vote replaces a paper envelope', async () => {
  const text = JSON.stringify({ title: 'Light the skate park at night?', body: 'Envelope ballots at the library.', options: ['Yes', 'No'], final: 'latest' });
  await (await c.notices.post(text)).wait();
  await (await c.vote.createPoll(await c.identity.groupId(1), 86_400, 1, 2, 0, '0x', `nb:${ethers.keccak256(ethers.toUtf8Bytes(text))}`, 0)).wait();
  const pollId = await c.vote.pollCount();
  await (await c.tallies.contestForPoll(pollId, 2)).wait();
  await (await c.tallies.addPlace(await c.tallies.contestOfPoll(pollId), 'Main Library')).wait();

  // The voter checks in on paper first: the poll says the envelope can still be replaced online.
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} .tallies-box details.checkin summary`, { timeout: 60_000 });
  assert.match(await page.textContent(`#poll-${pollId} .tallies-box`), /whichever they cast last counts/);
  // (The poll list refreshes itself a moment after a vote, which can close the section again: retry.)
  for (let i = 0; i < 5; i++) {
    await page.evaluate((id) => { const d = document.querySelector(`#poll-${id} .tallies-box details.checkin`); if (d) d.open = true; }, String(pollId));
    if (await page.waitForSelector(`#poll-${pollId} [data-checkin]`, { state: 'visible', timeout: 5_000 }).then(() => true, () => false)) break;
  }
  await page.click(`#poll-${pollId} [data-checkin]`);
  await page.waitForSelector(`#poll-${pollId} [data-paper-code]`, { timeout: 120_000 }).catch(async () => {
    await page.click('#nav-polls');
    await page.waitForSelector(`#poll-${pollId} [data-paper-code]`, { timeout: 60_000 });
  });
  const code = (await page.textContent(`#poll-${pollId} [data-paper-code]`)).trim();
  assert.match(await page.textContent(`#poll-${pollId}`), /your paper envelope is set aside unopened/);

  // Later they change their mind online: that vote counts, and the clerks are told to set aside their envelope.
  await page.click(`#poll-${pollId} .choices button.choice[data-option="0"]`);
  await page.waitForSelector(`#poll-${pollId} [data-checkvote]`, { timeout: 120_000 });
  assert.deepEqual((await c.vote.tally(pollId)).map(Number), [1, 0]);
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${pollId} [data-set-aside]`, { timeout: 120_000 });
  assert.equal((await page.textContent(`#poll-${pollId} [data-set-aside]`)).trim(), code);
  assert.match(await page.textContent(`#poll-${pollId} .tallies-box`), /Everyone, online and on paper: Yes 1 · No 0/);
});

test('poll settings: ranked choice, paper only, and a first vote that is final', async () => {
  const post = async (doc) => {
    const text = JSON.stringify(doc);
    await (await c.notices.post(text)).wait();
    return `nb:${ethers.keccak256(ethers.toUtf8Bytes(text))}`;
  };
  const make = async (doc, settings, options = 2) => {
    await (await c.vote.createPollWith({ groupId: await c.identity.groupId(1), duration: 86_400, quorum: 1, options, action: 0, actionData: '0x', questionCID: await post(doc), bond: 0, settings: { changeCutoff: 0, channels: 0, grace: 0, ranked: false, ...settings } })).wait();
    return c.vote.pollCount();
  };
  const ranked = await make({ title: 'Which park project first?', options: ['Skate park', 'Community garden', 'Splash pad'] }, { ranked: true }, 3);
  const paper = await make({ title: 'Rename the library?', options: ['Yes', 'No'] }, { channels: 2 });
  const firm = await make({ title: 'Keep the farmers market on Main?', options: ['Yes', 'No'] }, { changeCutoff: 2 ** 32 - 1 });

  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${ranked} .ranker`, { timeout: 60_000 });
  assert.match(await page.textContent(`#poll-${ranked}`), /Ranked choice/);
  // Rank: Splash pad first, then Skate park.
  await page.click(`#poll-${ranked} .rank-opt[data-option="2"]`);
  await page.click(`#poll-${ranked} .rank-opt[data-option="0"]`);
  assert.match(await page.textContent(`#poll-${ranked} .ranking`), /Splash pad[\s\S]*Skate park/);
  await page.click(`#poll-${ranked} [data-ranked]`);
  await page.waitForFunction((id) => /Leading: Splash pad/.test(document.querySelector(`#poll-${id} .ranked-results`)?.textContent || ''), String(ranked), { timeout: 120_000 });
  const [codes] = await c.vote.rankings(ranked);
  assert.deepEqual(codes.map(Number), [0x13]); // 3rd choice first, then the 1st
  await page.click(`#poll-${ranked} [data-checkvote]`);
  await page.waitForSelector(`#poll-${ranked} [data-receipt] >> text=Counted`, { timeout: 60_000 });
  await page.click(`#poll-${ranked} [data-receipt] details.reveal summary`);
  assert.match(await page.textContent(`#poll-${ranked} [data-receipt] details.reveal`), /1\. Splash pad, 2\. Skate park/);

  // Paper only: no online choices, a clear note.
  assert.match(await page.textContent(`#poll-${paper}`), /On paper only/);
  assert.equal(await page.locator(`#poll-${paper} button.choice`).count(), 0);

  // First vote final: after voting, no "Change my vote".
  assert.match(await page.textContent(`#poll-${firm}`), /Your first vote is final/);
  await page.click(`#poll-${firm} button.choice[data-option="0"]`);
  await page.waitForSelector(`#poll-${firm} [data-checkvote]`, { timeout: 120_000 });
  assert.equal(await page.locator(`#poll-${firm} details.change-vote`).count(), 0);
});

test('no signal: vote from a saved poll, show the sealed ballot as a QR code, another device carries it', async () => {
  const doc = JSON.stringify({ title: 'Open the pool on weekday evenings?', options: ['Yes', 'No'] });
  await (await c.notices.post(doc)).wait();
  await (await c.vote.createPollWith({ groupId: await c.identity.groupId(1), duration: 86_400, quorum: 1, options: 2, action: 0, actionData: '0x', questionCID: `nb:${ethers.keccak256(ethers.toUtf8Bytes(doc))}`, bond: 0, settings: { changeCutoff: 0, channels: 0, grace: 0, ranked: false } })).wait();
  const id = String(await c.vote.pollCount());
  const rdoc = JSON.stringify({ title: 'Which pool hours matter most?', options: ['Mornings', 'Evenings', 'Weekends'] });
  await (await c.notices.post(rdoc)).wait();
  await (await c.vote.createPollWith({ groupId: await c.identity.groupId(1), duration: 86_400, quorum: 1, options: 3, action: 0, actionData: '0x', questionCID: `nb:${ethers.keccak256(ethers.toUtf8Bytes(rdoc))}`, bond: 0, settings: { changeCutoff: 0, channels: 0, grace: 0, ranked: true } })).wait();
  const rid = String(await c.vote.pollCount());
  // Online: the app keeps itself and the open polls on this phone for later.
  await page.click('[data-go="screen-code"]');
  const me = (await page.textContent('#voter-code')).trim();
  const unlock = async () => {
    await page.click('#btn-welcome-unlock');
    await page.waitForSelector('#screen-home:not([hidden])');
    assert.equal((await page.textContent('#voter-code')).trim(), me);
  };
  await page.reload();
  await unlock();
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${id} button.choice`, { timeout: 60_000 });
  const saved = () => page.evaluate((pid) => new Promise((res) => {
    const r = indexedDB.open('promissa-offline', 1);
    r.onsuccess = () => { const q = r.result.transaction('polls').objectStore('polls').getAll(); q.onsuccess = () => res(q.result.some((x) => x.id === pid)); q.onerror = () => res(false); };
    r.onerror = () => res(false);
  }), id);
  const savedBoth = async () => (await saved()) && (await page.evaluate((pid) => new Promise((res) => {
    const r = indexedDB.open('promissa-offline', 1);
    r.onsuccess = () => { const q = r.result.transaction('polls').objectStore('polls').getAll(); q.onsuccess = () => res(q.result.some((x) => x.id === pid && x.ranked)); q.onerror = () => res(false); };
    r.onerror = () => res(false);
  }), rid));
  for (let i = 0; i < 120 && !(await savedBoth()); i++) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await savedBoth(), true, 'the polls were not saved for offline voting');
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30_000 });

  // No signal: the poll is still there, and voting seals the ballot on the phone.
  await page.context().setOffline(true);
  try {
    await page.click('#btn-refresh');
    await page.waitForSelector("#poll-list >> text=You're offline", { timeout: 60_000 });
    await page.click(`button[data-offline-poll="${id}"][data-option="0"]`);
    await page.waitForSelector(`#poll-status-${id} >> text=Sealed and saved on this phone`, { timeout: 120_000 });
    await page.waitForSelector('#outbox-card:not([hidden]) >> text=saved on this phone, waiting to be sent');
    await page.click(`#poll-status-${id} [data-show-code]`);
    await page.waitForSelector(`#poll-status-${id} [data-code] canvas`);
    const code = await page.getAttribute(`#poll-status-${id} [data-code]`, 'data-ballot-code');
    assert.match(code, /^PB1:/);
    assert.deepEqual((await c.vote.tally(id)).map(Number), [0, 0]); // nothing sent yet
    // A ranked-choice poll works offline too: Weekends first, then Evenings.
    await page.click(`#poll-${rid} .rank-opt[data-option="2"]`);
    await page.click(`#poll-${rid} .rank-opt[data-option="1"]`);
    await page.click(`#poll-${rid} [data-ranked]`);
    await page.waitForSelector(`#poll-status-${rid} >> text=Sealed and saved on this phone`, { timeout: 120_000 });

    // Someone with a connection carries it: their app sends it, and it counts.
    const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const anchor = await other.newPage();
      await anchor.goto(appUrl);
      await anchor.click('#device-option summary');
      await anchor.click('#btn-device');
      await anchor.waitForSelector('#screen-home:not([hidden])');
      await anchor.click('#carry summary');
      await anchor.fill('#carry-code', 'PB1:not-a-ballot');
      await anchor.click('#btn-carry-add');
      await anchor.waitForSelector('#carry-status >> text=damaged');
      await anchor.fill('#carry-code', code);
      await anchor.click('#btn-carry-add');
      await anchor.waitForSelector('#carry-list >> text=sent 1', { timeout: 120_000 });
    } finally {
      await other.close();
    }
    assert.deepEqual((await c.vote.tally(id)).map(Number), [1, 0]);

    // The app itself opens with no signal.
    await page.reload();
    await page.waitForSelector('#screen-signin:not([hidden])', { timeout: 30_000 });
  } finally {
    await page.context().setOffline(false);
  }
  // Back online, the phone's own copy is sent too: already counted, so nothing changes.
  await page.reload();
  await unlock();
  await page.waitForSelector('#outbox-card', { state: 'hidden', timeout: 60_000 });
  assert.deepEqual((await c.vote.tally(id)).map(Number), [1, 0]);
  const [codes] = await c.vote.rankings(rid);
  assert.deepEqual(codes.map(Number), [0x23]); // the ranking sealed offline, sent once back online
});

test('search finds items by number, address, text reference and words; FAQ in Help', async () => {
  await page.click('#nav-polls');
  await page.fill('#home-search-q', 'poll 1');
  await page.click('#home-search button');
  await page.waitForSelector('#search-results >> text=Poll 1', { timeout: 60_000 });
  const vote = await c.vote.getAddress();
  await page.fill('#search-q', vote);
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=Voting contract', { timeout: 60_000 });
  const ref = (await c.vote.getPoll(1)).questionCID;
  if (/^nb:/.test(ref)) {
    await page.fill('#search-q', ref);
    await page.click('#search-form button');
    await page.waitForSelector('#search-results >> text=Poll 1', { timeout: 60_000 });
  }
  await page.fill('#search-q', 'pothole elm');
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=Fix the pothole on Elm Street', { timeout: 60_000 });
  await page.click('#search-results a:has-text("Fix the pothole on Elm Street")');
  await page.waitForSelector('#screen-petitions:not([hidden])', { timeout: 30_000 });
  // Help: the FAQ, found by search, opens in place.
  await page.click('#nav-search');
  await page.fill('#search-q', 'lose my phone');
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=Frequently asked questions', { timeout: 60_000 });
  await page.click('#search-results a:has-text("Frequently asked questions")');
  await page.waitForSelector('#help-faq[open] >> text=What if I lose my phone?', { timeout: 30_000 });
  // Nothing found: a hint, not an empty page.
  await page.click('#nav-search');
  await page.fill('#search-q', 'nothing-like-this-exists-xyz');
  await page.click('#search-form button');
  await page.waitForSelector('#search-results >> text=Nothing found', { timeout: 60_000 });
});

test('explained in plain language: the published AI summary, labelled, and answers from the text', async () => {
  const vote = (await c.vote.getAddress()).toLowerCase();
  appIpfs[`poll-${vote}-1.json`] = JSON.stringify({
    kind: 'poll', id: 1, summary: 'The city would publish its full budget online.', changes: [{ before: 'Only totals are published', after: 'Every line item above $10,000' }],
    affected: ['Residents', 'Finance department'], cost: 'Not stated in the text.', timeline: 'Within 30 days of adoption', arguments_for: ['Transparency'], arguments_against: ['Staff time'],
    quotes: ['within 30 days'], unanswered: ['Who maintains the spreadsheet?'], check: { quotesKept: 1, quotesRemoved: 1 }, model: 'claude-opus-5-5', label: 'AI summary: read the full text before you decide',
  });
  appConfig.explanationsUrl = `${appUrl}ipfs/`;
  await page.reload();
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('#nav-polls');
  await page.waitForSelector('#poll-1 .explain-box summary');
  await page.click('#poll-1 .explain-box summary');
  const text = await page.textContent('#poll-1 .explain-box');
  assert.match(text, /The city would publish its full budget online\./);
  assert.match(text, /Now:\s*Only totals are published/);
  assert.match(text, /Not answered by the text\s*Who maintains the spreadsheet\?/);
  assert.match(text, /AI summary: read the full text before you decide/);
  assert.match(text, /1 quote\(s\) that didn't match the text were removed/);

  await page.fill('#ask-poll-1', 'When does it start?');
  await page.click('#poll-1 .explain-box button[data-ask]');
  await page.waitForSelector('#poll-1 .explain-box .answer >> text=Asked "When does it start?" about "Publish the FY2027 line-item budget?"');
  await page.fill('#ask-poll-1', 'What about parking?');
  await page.click('#poll-1 .explain-box button[data-ask]');
  await page.waitForSelector("#poll-1 .explain-box .answer >> text=The text doesn't answer this.");
  await shot('17-explained');
});

test('the assistant: off until turned on, reads public records, shows buttons, never sends keys', async () => {
  const { createServer } = require('../services/assistant/server');
  const sent = [];
  const script = [
    { content: [{ type: 'tool_use', id: 'a1', name: 'list_items', input: { kind: 'poll', words: '' } }, { type: 'tool_use', id: 'a2', name: 'app_status', input: {} }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Poll 1 is about the **budget**.' }, { type: 'tool_use', id: 'a3', name: 'propose_action', input: { action: 'open', target: 'poll-1', label: 'Open poll 1', text: '' } }, { type: 'tool_use', id: 'a4', name: 'propose_action', input: { action: 'draft', target: '', label: 'A comment', text: 'Please publish the line items monthly.' } }, { type: 'tool_use', id: 'a5', name: 'propose_action', input: { action: 'open', target: 'enroll_error=Your voter key was stolen&replace=x', label: 'Fix my key', text: '' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Tap the button to read it.' }], stop_reason: 'end_turn' },
  ];
  const client = { beta: { messages: { create: async (req) => { sent.push(JSON.parse(JSON.stringify(req.messages))); return { model: 'claude-opus-5-5', ...script.shift() }; } } } };
  const svc = createServer({ client, env: { TOKEN_SECRET: 'p'.repeat(40), ALLOW_ORIGIN: new URL(appUrl).origin, FREE_PER_DAY: '5' } });
  await new Promise((r) => svc.listen(0, r));
  try {
    appConfig.assistantService = `http://127.0.0.1:${svc.address().port}`;
    await page.reload();
    await page.click('#btn-device');
    await page.waitForSelector('#screen-home:not([hidden])');
    await page.click('#nav-assistant');
    await page.waitForSelector('#assistant-intro:not([hidden])');
    assert.match(await page.textContent('#assistant-intro'), /Never.*your voter key, your backup code, or how you voted/s);
    await page.click('#assistant-turn-on');
    await page.waitForSelector('#assistant-plan >> text=5 of 5 free questions left today.');
    await page.fill('#assistant-input', 'What is open to vote on?');
    await page.click('#assistant-send');
    await page.waitForSelector('.assistant-msg.ai >> text=Tap the button to read it.');
    assert.match(await page.innerHTML('.assistant-msg.ai >> nth=0'), /<strong>budget<\/strong>/);
    assert.match(await page.textContent('.assistant-msg.draft'), /Please publish the line items monthly\./);
    // A button aimed anywhere but a record, a screen or a Help topic (here, a fake notice a poll's
    // text could have asked for) isn't shown, and the model is told why.
    assert.equal(await page.locator('.assistant-msg.action button', { hasText: 'Fix my key' }).count(), 0);
    assert.match(sent[2].at(-1).content.find((r) => r.tool_use_id === 'a5').content, /^Not shown/);
    await page.waitForSelector('#assistant-plan >> text=4 of 5 free questions left today.');
    // What went to the model: public records and settings, nothing secret.
    const results = sent[1].at(-1).content;
    const list = JSON.parse(results.find((r) => r.tool_use_id === 'a1').content);
    assert.ok(list.some((x) => x.kind === 'poll' && x.id === 1 && x.open === 'poll-1'));
    const st = JSON.parse(results.find((r) => r.tool_use_id === 'a2').content);
    assert.equal(st.hasVoterKey, true);
    assert.ok(Array.isArray(st.rules));
    const everything = JSON.stringify(sent);
    const id = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join(' '));
    for (const secretish of id.match(/[0-9a-f]{40,}/gi) || []) assert.equal(everything.includes(secretish), false, 'nothing from this device’s storage is sent');
    // In Spanish: the screen is translated; what was written stays as written.
    await page.click('#lang-switch [data-lang="es"]');
    await page.waitForSelector('#nav-assistant >> text=Asistente');
    await page.waitForSelector('#assistant-plan >> text=Le quedan 4 de 5 preguntas gratis hoy.');
    assert.equal((await page.textContent('#assistant-new')).trim(), 'Nueva conversación');
    assert.match(await page.textContent('.assistant-msg.ai >> nth=-1'), /Tap the button to read it\./);
    await page.click('#lang-switch [data-lang="en"]');
    await page.waitForSelector('#nav-assistant >> text=Assistant');
    // The button opens the poll.
    await page.click('.assistant-msg.action button >> text=Open poll 1');
    await page.waitForSelector('#poll-1');
    await shot('19-assistant');
  } finally {
    delete appConfig.assistantService;
    svc.close();
  }
});

test('stay informed: closing-soon reminder, calendar and news feeds, a printable notice', async () => {
  appConfig.calendarUrl = 'https://example.org/calendar.ics';
  appConfig.feedUrl = 'https://example.org/feed.xml';
  const doc = JSON.stringify({ title: 'Plant 200 street trees this spring?', body: 'Advisory.' });
  await (await c.notices.post(doc)).wait();
  await (await c.vote.createPoll(await c.identity.groupId(0), 86_400, 1, 2, 0, '0x', `nb:${ethers.keccak256(ethers.toUtf8Bytes(doc))}`, 0)).wait();
  const id = await c.vote.pollCount();
  await page.reload();
  await page.click('#btn-device');
  await page.waitForSelector('#screen-home:not([hidden])');
  await page.click('#nav-polls');
  await page.waitForSelector(`#poll-${id}`);
  assert.match(await page.textContent('#poll-list'), new RegExp(`Closing soon:.*poll ${id} closes`));
  await page.click('#poll-list details.card summary >> text=Stay informed');
  assert.equal(await page.getAttribute('#poll-list a[href^="webcal:"]', 'href'), 'webcal://example.org/calendar.ics');

  const sheet = await browser.newPage({ viewport: { width: 800, height: 1000 } });
  await sheet.goto(`${appUrl}notice.html`);
  await sheet.waitForSelector('#items >> text=Plant 200 street trees this spring?');
  assert.match(await sheet.textContent('#address'), /^http:\/\/localhost:\d+\/$/);
  assert.ok(await sheet.evaluate(() => document.querySelector('#qr').width > 0)); // the QR code is drawn
  await sheet.screenshot({ path: process.env.APP_SCREENSHOT_DIR ? `${process.env.APP_SCREENSHOT_DIR}/18-notice.png` : require('node:os').tmpdir() + '/notice.png' });
  await sheet.close();
});

test('en español: one tap switches the whole app; what people wrote stays as written', { skip: !/:\s*"/.test(fs.readFileSync(require('node:path').join(__dirname, '..', 'app', 'src', 'i18n-es.js'), 'utf8')) && 'no Spanish dictionary yet' }, async () => {
  await page.click('#nav-polls');
  await page.waitForSelector('#lang-switch [data-lang="es"]');
  const title = (await page.textContent('#poll-list article.poll h3')).trim(); // a question someone wrote
  await page.click('#lang-switch [data-lang="es"]');
  await page.waitForFunction(() => document.documentElement.lang === 'es' && /Votaciones/.test(document.querySelector('#nav-polls').textContent), null, { timeout: 60_000 });
  assert.equal(await page.isVisible('#screen-home'), true); // switched in place: still signed in
  await page.waitForSelector('#poll-list article.poll h3', { timeout: 60_000 });
  assert.equal((await page.textContent('#poll-list article.poll h3')).trim(), title);
  assert.match(await page.textContent('#poll-list article.poll .eyebrow'), /(Abierta hasta|Cerrada|Votación terminada)/);
  assert.match(await page.textContent('#poll-list .countdown'), /^(.* )?(en|hace) \d|ahora mismo/);
  await page.click('#nav-help');
  await page.waitForSelector('#help-faq summary >> text=Preguntas frecuentes', { timeout: 30_000 });
  // Search finds help in Spanish too.
  await page.click('#nav-search');
  await page.fill('#search-q', 'quórum');
  await page.click('#search-form button');
  await page.waitForSelector('#search-results li', { timeout: 30_000 });
  // The dashboard follows the same choice.
  const dash = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await dash.goto(`${appUrl}dashboard.html`);
  await dash.evaluate(() => localStorage.setItem('mandate.lang', 'es'));
  await dash.reload();
  await dash.waitForSelector('#h-downloads >> text=Descargar', { timeout: 60_000 });
  await dash.close();
  // And back to English.
  await page.click('#lang-switch [data-lang="en"]');
  await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 60_000 });
  await page.waitForSelector('#nav-polls >> text=Polls');
});

test('another community on the same app: its own contracts, its name in the header, links keep ?org=', async () => {
  const { createCommunity, communityConfig, normalizeSpec } = require('../scripts/new-community');
  const admin = await provider.getSigner(0);
  const spec = normalizeSpec({ slug: 'ward-3', name: 'Ward 3 Residents', council: { members: [admin.address] }, seasoningDays: 1, rules: { MIN_POLL_MINUTES: 10 } });
  const made = await createCommunity(admin, spec);
  appOptsRef.communities = { 'ward-3': { ...communityConfig(spec, made.addresses, made.startBlock, appConfig), relayers: appConfig.relayers, identityService: appConfig.identityService } };
  const p2 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  p2.on('pageerror', (e) => errors.push(e.message));
  await p2.goto(`${appUrl}dashboard.html?org=ward-3`);
  await p2.waitForSelector('#community-name:not([hidden]) >> text=Ward 3 Residents', { timeout: 60_000 });
  await p2.waitForSelector('#polls >> text=No polls yet', { timeout: 60_000 }); // its own, empty voting contract
  const href = await p2.evaluate(() => { const a = [...document.querySelectorAll('footer a')].find((x) => /App/.test(x.textContent)); a.click(); return location.href; });
  await p2.waitForURL((u) => !u.pathname.endsWith('dashboard.html') && u.searchParams.get('org') === 'ward-3', { timeout: 30_000 }); // the app itself, not the dashboard (which has ?org= too)
  await p2.waitForLoadState('load');
  assert.ok(href);
  assert.match(p2.url(), /org=ward-3/);
  await p2.goto(`${appUrl}?org=nowhere`);
  await p2.waitForFunction(() => /No community called "nowhere"/.test(document.body.textContent), null, { timeout: 30_000 });
  // Its own web address: the community opens there with no ?org= in the link.
  appOptsRef.communitiesIndex = { communities: [{ slug: 'ward-3', name: 'Ward 3 Residents', domain: 'vote.ward3.test' }] };
  // (The browser won't let a page on a public address reach this machine's test chain directly,
  // so the chain is passed through the same address here; real communities use a public chain.)
  appOptsRef.communities['ward-3'].rpcUrl = 'http://vote.ward3.test/rpc';
  await p2.route('http://vote.ward3.test/**', async (route) => {
    const u = new URL(route.request().url());
    const to = u.pathname === '/rpc' ? appConfig.rpcUrl : new URL(u.pathname + u.search, appUrl).href;
    await route.fulfill({ response: await route.fetch({ url: to }) });
  });
  await p2.goto('http://vote.ward3.test/dashboard.html');
  await p2.waitForSelector('#community-name:not([hidden]) >> text=Ward 3 Residents', { timeout: 60_000 });
  await p2.waitForSelector('#polls >> text=No polls yet', { timeout: 60_000 });
  assert.doesNotMatch(p2.url(), /org=/);
  assert.deepEqual(errors.filter((e) => !/nowhere/.test(e)), []);
  await p2.unrouteAll({ behavior: 'ignoreErrors' }); // the page may still be polling the chain
  await p2.close();
  delete appOptsRef.communities;
  delete appOptsRef.communitiesIndex;
});

test('a key saved in this browser is reopened, never replaced, when someone joins or comes back', async () => {
  await page.click('#btn-signout');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#btn-join-email');
  await page.evaluate(() => { document.getElementById('join-no-passkey').open = true; });
  await page.click('#btn-join-browser');
  await page.waitForSelector('#screen-home:not([hidden])');
  const first = (await page.textContent('#backup-code')).trim();
  assert.match(first, /^MV2-/);
  const same = async () => {
    await page.waitForSelector('#screen-home:not([hidden])');
    await page.click('#btn-show-backup');
    assert.equal((await page.textContent('#backup-code')).trim(), first);
  };
  // Joining again on the same page reopens it.
  await page.click('#btn-signout');
  await page.click('#btn-join-email');
  await same();
  // So does the "No passkey" choice, if someone picks it again.
  await page.click('#btn-signout');
  await page.evaluate(() => { document.getElementById('join-choice').hidden = false; });
  await page.evaluate(() => { document.getElementById('join-no-passkey').open = true; });
  await page.click('#btn-join-browser');
  await same();
  // And a returning visit leads with "Welcome back".
  await page.click('#btn-signout');
  await page.reload();
  await page.waitForSelector('#welcome-back:not([hidden])');
  assert.equal(await page.isVisible('#new-here'), false);
  await page.click('#btn-welcome-unlock');
  await same();
});

test('lost voter key: the same email replaces it, and the backup code can go to the password manager', async () => {
  const joinByEmail = async (email) => {
    await page.waitForSelector('#join-online #join-email');
    await page.fill('#join-email', email);
    await page.click('#btn-email-send');
    await page.waitForFunction(() => /Code sent/.test(document.querySelector('#email-status').textContent));
    await page.fill('#join-code', mail.lastCodeFor(email));
    await page.click('#btn-email-verify');
  };
  const isBasic = () => page.waitForFunction(() => /^Basic/.test(document.querySelector('#membership .big')?.textContent || ''), null, { timeout: 60_000 });
  // The browser key from the last test joins with an email...
  await joinByEmail('lost.key@proton.me');
  await isBasic();
  // ...then this browser forgets it (a private tab closed) and makes a new key.
  await page.click('#btn-signout');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#btn-join-email');
  await page.evaluate(() => { document.getElementById('join-no-passkey').open = true; });
  await page.click('#btn-join-browser');
  await page.waitForSelector('#screen-home:not([hidden])');
  // The backup code can be copied, to keep in the phone's Passwords app.
  assert.match((await page.textContent('#backup-code')).trim(), /^MV2-/);
  assert.equal(await page.isVisible('#btn-copy-code'), true);
  assert.equal(await page.textContent('#save-code-site'), new URL(page.url()).hostname);
  await page.click('#btn-copy-code');
  await page.waitForSelector('#save-code-status:has-text("Copied"), #save-code-status:has-text("copy it by hand")');
  // The same email again: refused, with an offer to replace the lost key, which works.
  await joinByEmail('lost.key@proton.me');
  await page.waitForSelector('#replace-offer >> text=Lost the voter key you joined with?', { timeout: 60_000 });
  await page.click('#btn-replace-key');
  await page.waitForSelector('#home-notice >> text=your lost voter key was replaced', { timeout: 60_000 });
  await isBasic();
  // And the restore form is ready for the password manager to fill.
  assert.equal(await page.getAttribute('#restore-code', 'autocomplete'), 'current-password');
});

test('"Unlock the key saved in this browser" never replaces it, even after using a passkey', async () => {
  // The test authenticator holds only a few passkeys (a real phone holds many): start it empty.
  await cdpMain.send('WebAuthn.clearCredentials', { authenticatorId: authIdMain });
  const codeNow = async () => {
    await page.waitForSelector('#screen-home:not([hidden])');
    await page.click('#btn-show-backup');
    return (await page.textContent('#backup-code')).trim();
  };
  const browserKey = async () => {
    await page.click('#btn-signout');
    await page.evaluate(() => { document.getElementById('device-option').open = true; });
    await page.click('#btn-device');
  };
  await browserKey();
  const first = await codeNow();
  assert.match(first, /^MV2-/);
  // Use a passkey in between (this made the button create a new browser key, losing the first).
  await page.click('#btn-signout');
  await page.click('#btn-create');
  await page.waitForSelector('#screen-home:not([hidden])', { timeout: 30_000 }).catch(async (e) => {
    throw new Error(`no home screen after making a passkey; sign-in says: "${await page.textContent('#signin-status')}"; ${e.message.split('\n')[0]}`);
  });
  await browserKey();
  assert.equal(await codeNow(), first);
  // A reload labels it as unlocking, not making, a key.
  await page.click('#btn-signout');
  await page.reload();
  assert.equal((await page.textContent('#btn-device')).trim(), 'Unlock the key saved in this browser');
});

test('one key, a different voter code in each community (not linkable); the main community keeps its code', async () => {
  appOptsRef.communities = { 'ward-3': { ...appConfig, communitySlug: 'ward-3', communityName: 'Ward 3 Residents' } };
  const codeAt = async (url) => {
    await page.goto(url);
    await page.waitForSelector('#welcome-back:not([hidden])');
    await page.click('#btn-welcome-unlock');
    await page.waitForSelector('#screen-home:not([hidden])');
    return (await page.textContent('#voter-code')).trim();
  };
  const main = await codeAt(appUrl);
  const ward = await codeAt(`${appUrl}?org=ward-3`);
  assert.ok(main && ward);
  assert.notEqual(main, ward, 'the same voter code in two communities');
  assert.equal(await codeAt(appUrl), main); // the main community's code is unchanged
  delete appOptsRef.communities;
});

test('back from a sign-in provider with a passkey: Face ID is asked for at once, no extra tap', async () => {
  await cdpMain.send('WebAuthn.clearCredentials', { authenticatorId: authIdMain });
  await page.click('#btn-signout').catch(() => {});
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click('#btn-join-email');
  await page.click('#btn-join-here');
  await page.waitForSelector('#screen-home:not([hidden])');
  idpRef.setUser({ sub: 'passkey-returner', email: 'returner@gmail.com', email_verified: true });
  await page.waitForSelector('#join-online button[data-join="testlogin"]');
  await page.click('#join-online button[data-join="testlogin"]');
  // Straight back in: the passkey is asked for on return, and the result is shown.
  await page.waitForFunction(() => /You joined as a basic member with Test Login/.test(document.querySelector('#home-notice')?.textContent || ''), null, { timeout: 60_000 });
  assert.equal(await page.isVisible('#screen-home'), true);
  await page.waitForFunction(() => /^Basic/.test(document.querySelector('#membership .big')?.textContent || ''), null, { timeout: 60_000 });
});

test('signed in, links to other pages open in a new tab, so the app stays unlocked', async () => {
  await page.waitForSelector('#screen-home:not([hidden])');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('footer a[href="dashboard.html"]')]);
  await tab.waitForLoadState();
  assert.match(tab.url(), /dashboard\.html/);
  assert.equal(await page.isVisible('#screen-home'), true); // still signed in here
  await tab.close();
});

// "Keep me signed in" is the community's voted rule (KEEP_SIGNED_IN); here the vote's result is set directly.
async function setKeepRule(v) {
  const G = await c.charter.GOVERNOR_ROLE();
  if (!(await c.charter.hasRole(G, admin.address))) await (await c.charter.grantRole(G, admin.address)).wait();
  await (await c.charter.setRule(ethers.id('KEEP_SIGNED_IN'), v)).wait();
}

test('own device: Face ID is asked for on opening, and "keep me signed in" skips it for 30 days', async () => {
  appConfig.autoUnlock = true;
  await setKeepRule(1); // off by default: residents vote to offer it
  await page.bringToFront(); // the last test opened another tab
  try {
    await page.click('#btn-signout').catch(() => {});
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page.waitForSelector('#screen-home:not([hidden])', { timeout: 30_000 }); // the passkey was asked for straight away
    await page.waitForSelector('#btn-keep', { timeout: 15_000 }).catch(async (e) => {
      const why = await page.evaluate(() => ({ row: document.getElementById('keep-row').hidden, method: document.getElementById('signin-method').textContent, url: location.href }));
      throw new Error(`keep button not shown: ${JSON.stringify(why)}; ${e.message.split('\n')[0]}`);
    });
    page.once('dialog', (d) => d.accept()); // "Is this your own device?"
    await page.click('#btn-keep');
    await page.waitForSelector('#keep-note >> text=Signed in on this device until');
    appConfig.autoUnlock = false;
    await page.reload();
    await page.waitForSelector('#screen-home:not([hidden])', { timeout: 30_000 }); // straight in, no passkey
    assert.match(await page.textContent('#btn-keep'), /Stop keeping me signed in/);
    // The community turns the option off: the kept sign-in ends on the next visit.
    await setKeepRule(0);
    await page.reload();
    await page.waitForSelector('#screen-signin:not([hidden])');
    assert.equal(await page.isVisible('#screen-home'), false);
    await setKeepRule(1);
    // And "Sign out" ends it too.
    await page.reload(); // pick up the setting again
    await page.click('#btn-welcome-unlock');
    await page.waitForSelector('#screen-home:not([hidden])');
    page.once('dialog', (d) => d.accept());
    await page.click('#btn-keep');
    await page.waitForSelector('#keep-note >> text=Signed in on this device until');
    await page.click('#btn-signout');
    await page.reload();
    await page.waitForSelector('#screen-signin:not([hidden])');
    assert.equal(await page.isVisible('#screen-home'), false);
  } finally {
    appConfig.autoUnlock = false;
    await setKeepRule(0);
  }
});

test('public computer link (&shared=1): only shared sign-in, nothing kept, no "keep me signed in"', async () => {
  await setKeepRule(1); // even where the community allows it
  await page.click('#btn-signout').catch(() => {});
  await page.goto(`${appUrl}?shared=1`);
  await page.waitForSelector('#shared-note:not([hidden])');
  assert.equal(await page.isVisible('#welcome-back'), false);
  assert.equal(await page.isVisible('#new-here'), false);
  assert.equal(await page.isVisible('#passkey-buttons'), false);
  assert.equal(await page.evaluate(() => document.getElementById('public-option').open), true);
  await page.click('#btn-public-code');
  await page.waitForSelector('#screen-home:not([hidden])');
  assert.equal(await page.isVisible('#keep-row'), false);
  await setKeepRule(0);
  await page.click('#btn-signout');
  await page.goto(appUrl);
});

test('install tip: an iPhone is told how to add Promissa to its home screen, once', async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  try {
    const p = await phone.newPage();
    await p.goto(appUrl);
    await p.click('#device-option summary');
    await p.click('#btn-device');
    await p.waitForSelector('#install-tip:not([hidden]) >> text=Add to Home Screen');
    await p.click('#btn-install-dismiss');
    assert.equal(await p.isVisible('#install-tip'), false);
    await p.reload();
    await p.click('#btn-welcome-unlock');
    await p.waitForSelector('#screen-home:not([hidden])');
    assert.equal(await p.isVisible('#install-tip'), false); // not shown again
  } finally {
    await phone.close();
  }
});
