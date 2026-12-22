# City pilots: a guided walkthrough

Two links open a checklist at the bottom of the app that walks someone through what Promissa
does, step by step:

| Link | For |
| --- | --- |
| `https://promissa.org/#demo` | Anyone: runs on the demo community. Progress stays on that device. |
| `https://promissa.org/#pilot=<code>` | A city team (for example a clerk's office). The same checklist, and the pilot's organizer sees where people got stuck. |

The steps:

1. **Run a poll**: open one, vote from another phone, watch the count.
2. **Enroll someone at a clerk desk**: scan a voter code, check ID in person.
3. **Sign a petition**: anonymous but verified, one per resident.
4. **File sealed evidence**: a photo or document on a mandate, with a Testimonia seal.
5. **Check a viral claim**: on Testimonia, before sharing it.
6. **Read the watchdog feed**: the public dashboard's alerts.

Each step has **Show me** (opens the right screen), **Done** and **I'm stuck** (with an optional
short note).

## What the organizer sees

For a pilot link, "Done" and "I'm stuck" are counted per step, with the short notes people type.
Nothing else is sent: no voter code, name, address or IP address. Notes are cut to 200
characters and links are removed.

Each morning (around 8 am US Eastern), the organizer gets an email with the counts, the step
people got stuck on most, and the new notes, plus a link to the full summary. No email is sent
on days nothing changed.

## Setting up a pilot

On the sign-up service (Render, `mandate-identity`, Environment):

- `PILOTS`: one entry per pilot, `code=organizer email`, separated by `;`. For example
  `springfield=clerk@springfield.gov;metro=it@metro.example`. Codes are lowercase letters,
  digits and dashes.
- Email sending must be set up (`EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM`), as for email
  sign-up.
- Optional `PILOT_STATE_FILE`: a file on a persistent disk, so counts survive restarts.

Then send the team `https://promissa.org/#pilot=<code>`.

Code: `client/pilot.js` (the steps), `app/src/pilot.js` (the checklist),
`services/identity/pilot.js` (counts, summary, morning email).
