# Joining with a passport (ZKPassport) — experimental

A community can let people join as verified members with their passport, without sharing it. The
free ZKPassport app reads the passport's chip on the person's phone and proves, with zero-knowledge
proofs, only what the community asks:

- that the holder is over 18 (or the community's minimum age), and
- optionally, that their nationality is one the community lists.

The name, passport number, photo and birth date never leave the phone. Each passport can join a
community **once**: the proof carries a code that is unique to that passport within that community
(ZKPassport's "unique identifier", made with a fixed scope per community), and two communities can't
link it. Only a scrambled fingerprint of that code is kept.

**Experimental, not audited:** ZKPassport's proofs and circuits are new and not yet independently
audited. Only passports and ID cards read from their chip are accepted. What is proven about the chip
is that its issuing country signed its data ("passive authentication"); a cloned chip isn't ruled
out. The check relies on ZKPassport's registry on Ethereum of the countries' certificates and of its
proof circuits, and on its circuit host for the circuits' keys.

## How it works

1. In Promissa, the person taps **Join with my passport**. Promissa shows a QR code (or, on a phone,
   a link that opens the ZKPassport app).
2. The ZKPassport app asks to read the passport's chip and shows exactly what will be proven, for
   which website (promissa.org) and for which community.
3. The proof, bound to the person's voter code, goes to Promissa's sign-up service, which rebuilds
   the question itself from the community's settings (never trusting the browser's copy) and checks
   the proof with ZKPassport's open-source library (`@zkpassport/sdk`, Apache-2.0):
   `services/identity/passport.js`, `client/passport.js`.
4. If it checks, the voter code joins the list as a verified member, once per passport.

## Setting it up

**For every community at once:** set `PASSPORT_FOR_ALL=true` on the sign-up service. Every community
then offers it, from 18 and with any nationality, unless its spec says otherwise. A community turns
it off with `"passport": false`.

**For one community, or with its own settings:** in the community's spec (`communities/<slug>.json`),
or its app config:

```json
"passport": { "minAge": 18, "nationalities": ["USA"] }
```

`nationalities` is optional (ISO 3166 three-letter codes). The council approves the sign-up service
for verified members (as for mobile ID).

**The sign-up service (Render):** checking proofs on Promissa's own server (`PASSPORT_VERIFIER=local`,
the default) needs about 400 MB more memory: the Standard plan (2 GB). The first check after a
restart also downloads a 53 MB public setup file from Aztec (`crs.aztec-cdn.foundation` or
`crs.aztec-labs.com`), then keeps it. `PASSPORT_VERIFIER=api` uses ZKPassport's online checker
instead (no extra memory, but it trusts ZKPassport's server): a stopgap only.

Measured on ZKPassport's recorded proof: each check takes about 25–40 ms once started, and the
checker uses about 340–420 MB of memory.
