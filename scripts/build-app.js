// Bundles the voter web app (app/src) into app/dist/app.js for browsers.
'use strict';
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
esbuild
  .build({
    entryPoints: [path.join(root, 'app', 'src', 'main.js'), path.join(root, 'app', 'src', 'dashboard.js'), path.join(root, 'app', 'src', 'notice.js'), path.join(root, 'app', 'src', 'proposal.js'), path.join(root, 'app', 'src', 'one-pager.js'), path.join(root, 'app', 'src', 'verify.js'), path.join(root, 'app', 'src', 'nyc-demo.js')],
    bundle: true,
    format: 'esm',
    splitting: true, // wallet libraries load only when someone opens "Use a wallet"
    chunkNames: 'chunks/[name]-[hash]',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    sourcemap: true,
    outdir: path.join(root, 'app', 'dist'),
    define: { 'process.env.NODE_DEBUG': 'false', global: 'globalThis' },
    logLevel: 'warning',
  })
  .then((r) => {
    // The contracts an admin can deploy from the Admin screen (client/deployables.js), as compiled
    // from this repository (scripts/compile.js): published with the app so anyone can compare.
    const fs = require('fs');
    const out = path.join(root, 'app', 'dist', 'contracts');
    fs.mkdirSync(out, { recursive: true });
    for (const d of Object.values(require('../client/deployables').DEPLOYABLES)) {
      const src = path.join(root, 'build', `${d.artifact}.json`);
      if (!fs.existsSync(src)) continue; // not compiled here: the Admin screen says it isn't published
      const { abi, bytecode } = JSON.parse(fs.readFileSync(src, 'utf8'));
      fs.writeFileSync(path.join(out, `${d.artifact}.json`), JSON.stringify({ abi, bytecode }));
    }
    console.log(`built app/dist/${r.warnings.length ? ` (${r.warnings.length} warnings)` : ''}`);
  })
  .catch(() => process.exit(1));
