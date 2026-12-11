# Organizations: members join through their staff directory

A company, union, association or school can run its own Promissa community, where the people who
vote, sign and review are its members, recognized from the organization's own signed staff
directory. Nobody types an employee number and nobody uploads an ID.

## How it works

1. **The organization publishes its key** at its own web address, as a did:web document:
   `https://acme.com/.well-known/did.json`.
2. **It signs its staff directory** with that key: each person's name (and title) and the phone or
   passkey they sign with. It publishes the directory at
   `https://acme.com/.well-known/testimonia-directory.json`, or at an address on its own domain
   that the did:web document names. Directories expire (90 days by default) and are re-signed when
   people join or leave. The format is Testimonia's published `attest-dir/1`; Testimonia's tools
   make both files (`attest directory sign`, `attest directory did`).
3. **A member joins:** in Promissa they tap **Join as a member of Acme**, copy the words shown
   ("Join the Promissa community "acme" with voter code …"), sign them as a message in Testimonia
   with the phone or passkey the directory lists, and paste the signed message back.
4. **The sign-up service checks** (`services/identity/orgdir.js`, Promissa's own code):
   - the organization's key, fetched from its own domain, never from a key someone sent;
   - the directory: signed with that key, not expired, every member's key matching its ID;
   - the message: signed by a phone or passkey the directory lists, not changed since, under an
     hour old, and saying exactly this community and this person's voter code.

   It then adds the voter code to the community's list as a verified member.
5. **Once per person:** a person may be listed once per device; the same name counts once. Only a
   scrambled fingerprint of it is kept. Votes stay secret as in any community: the list shows a
   code per person, never who voted how.

## Setting up an organization's community

In the community's spec (`communities/<slug>.json`):

```json
"orgDirectory": { "domain": "acme.com", "name": "Acme" }
```

`scripts/new-community.js` copies it into the app config. The community's council approves the
sign-up service for verified members (as for mobile ID). For an existing community, add
`"orgDirectory"` to `app/communities/<slug>.json`.

## Limits

- **Leaving:** someone who leaves drops out of the next directory, but a voter code already on the
  list stays until the community's clerk removes it. A periodic re-check is planned.
- **Names** are as the organization's directory gives them.
- **Testimonia** is needed to sign the join message (on a phone, or with a passkey on
  testimonia.dev). Promissa never sees the person's Testimonia key, only the signed message.
