# Hosting a copy of Promissa, and checking one

Promissa's app is a set of plain files: no server of its own is needed to vote. So it can be
hosted in more than one place: its main address (promissa.org), GitHub Pages, a community's own
web host, or IPFS. If one host goes down or is blocked, people can use another copy.

A copy is only useful if people can tell it hasn't been changed. Each release therefore carries
**release.json**: the SHA-256 fingerprint of every file, and one *root* fingerprint over all of
them. The same release.json is also kept on the repository's
[`releases` branch](https://github.com/ehammer1/Mandate/tree/releases) (with every past release in
`history/`), a record on GitHub that a website's host can't change.

## Check a copy

- **In the browser:** open the copy's *Is this real?* page (`verify.html`) and tap **Check this
  copy**. Your device fetches each file of the copy, fingerprints it, and compares it with the
  release, and the release with the GitHub record.
- **From a computer:**

  ```
  node scripts/check-copy.js https://promissa.org/
  ```

  It prints whether every file matches and whether the release is the one recorded on GitHub, and
  exits non-zero if not.

A copy that matches runs exactly the published code, with the same contract addresses (they are
in `config.json`, which is fingerprinted too).

## Host a copy

1. Download a checked copy of the current release:

   ```
   node scripts/check-copy.js https://promissa.org/ --save ./promissa-copy
   ```

   Files are saved only if their fingerprints match.
2. Upload the folder to any static web host, as it is. All links in the app are relative, so it
   works from any address or sub-folder.
   - **IPFS:** `ipfs add -r ./promissa-copy` and share the folder's address (CID). Through a
     gateway, the copy is at `https://<gateway>/ipfs/<CID>/`.
3. Check your copy from its own address with `check-copy.js` or *Check this copy*.

When a new release comes out, repeat; old copies keep matching their own release in `history/`,
not the latest one.

## Limits

- Voter keys saved in a browser belong to the address they were made on: a copy at another
  address starts empty, so people sign in with their passkey, written code or email there.
- Sign-up services, relayers and the watchdog are separate services; a copy uses the ones named
  in `config.json`. If those are down, people can still vote through any working relayer or with
  their own wallet.
- The check shows a copy matches the published release. It doesn't by itself show the release is
  free of mistakes: that's what the open source code, its tests and audits are for.
