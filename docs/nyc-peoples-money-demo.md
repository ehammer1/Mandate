# NYC participatory budget: demo tracker

An independent demo of what Promissa adds after a vote: accountability. It takes the winning
projects of New York City's citywide participatory budget, **The People's Money** (run by the NYC
Civic Engagement Commission, CEC), and shows each one as a mandate: what was decided, who is
responsible, the amount, a deadline with milestones, success criteria, an evidence log and an
N-of-M verifier panel.

> Independent demo, not affiliated with or endorsed by the City of New York or the Civic
> Engagement Commission. Project data from public sources as of 28 Dec 2026; statuses are
> illustrative until the responsible agencies submit evidence.

- Page: `app/nyc-demo.html` (on the site: `https://ehammer1.github.io/Mandate/nyc-demo.html` once deployed).
  Mobile-first, keyboard and screen-reader friendly, no cookies, no tracking or third-party
  scripts, no network requests: the data is bundled at build time. Marked `noindex`.
- Data: `communities/nyc-peoples-money-demo.json` (`"kind": "mandate-tracker-demo"`).
- Logic: `app/src/tracker.js` (status, filters, simulation); page script `app/src/nyc-demo.js`.
- Tests: `test/nyc-demo.test.js`.

## What it shows, and what it does not

Every project starts as **Not started (demo)**. No real project is shown as late or done. A
visitor can open one project and use **Try the flow (simulation)** to see the steps: the agency
posts evidence, verifiers approve or reject one by one (2 of 3 needed), a rejection sends it back,
a passed deadline shows as overdue. The simulation is labelled on every status chip, runs only in
that page and is forgotten on reload. **Flag a problem** shows how residents would report an issue;
in the demo nothing is sent.

The deadline shown on every project is **31 Dec 2027, the end of the CEC's Project
Implementation period** for cycle 4 (2 Dec 2026 to 31 Dec 2027). It is a program date, not a
per-project delivery date: none has been published. The verifier panel names are placeholders.

## Data sources (checked 28 Dec 2026)

Cycle 4 of The People's Money: $4,000,000 of the City's expense budget, 20 winning projects,
134,418 voters (122,380 in person on paper ballots, 12,038 online), voting 6 May to 21 Jun 2026;
winners announced 25 Aug 2026 (press release dated 27 Aug 2026). Voters by borough: Queens
35,585, Bronx 35,067, Brooklyn 31,952, Manhattan 18,626, Staten Island 13,188 (these add up to
134,418).

All 20 winners are loaded, copied from the official Winning Ideas page: official title, its
description, borough and amount. Amounts per idea, by borough: Bronx 5 × $200,000, Brooklyn
5 × $235,000, Manhattan 4 × $165,000, Queens 5 × $195,000, Staten Island 1 × $190,000. Total
**$4,000,000**, exactly the announced budget.

| Source | Used for |
|---|---|
| https://www.participate.nyc.gov/processes/Citywidepb2025/f/113/ | All 20 official titles and descriptions, per-borough amounts and voter counts, in-person/online split (source of every project) |
| https://www.nyc.gov/site/civicengagement/news/nyc-cec-winning-projects-082726.page | 20 winners, $4 million, 134,418 voters; cross-check of 10 named projects |
| https://www.participate.nyc.gov/processes/Citywidepb2025/f/105/ | Implementing-organization timeline (applications closed 28 Oct 2026, notified 25 Nov 2026, onboarding 2 Dec 2026), implementation period to 31 Dec 2027 |
| https://www.nyc.gov/assets/civicengagement/newsletters/NYCCivicEngagement_2026_09_11.html | Partners receive $165,000 to $235,000; the Brooklyn pantry project gets extra Designed by Community (DxC) support |
| https://www.nyc.gov/site/civicengagement/news/cec-launches-fifth-cycle-of-citywide-participatory-budgeting.page | Cycle 4 implementation under way (15 Oct 2026) |

The participation site's open-data download (`https://www.participate.nyc.gov/open-data/download`)
was also checked: its results and projects tables are empty, so it adds nothing for cycle 4.

**Discrepancies and gaps, stated plainly.**

- **Brooklyn pantry amount.** The Winning Ideas page gives $235,000 for each Brooklyn idea and
  says the Community Choice Food and Supplies Pantry Pop-up project's funding "includes $88K in
  additional funding and facilitation support" for the DxC Fellowship. Whether the $88K is
  inside or on top of the $235,000 is not stated; the tracker shows $235,000 with that note.
  The 20 amounts add up to exactly $4,000,000, which suggests the $88K is not extra to the total.
- **Wording.** The press release says "Bronx Mobile Health Clinic" and "Job Training Programs for
  Immigrants"; the Winning Ideas page says "The Bronx Mobile Health Clinic" and "Job Training
  Program for Immigrants". The tracker uses the Winning Ideas page.
- **Dates.** The press release says winners were announced on Tuesday 25 Aug 2026; it is dated
  27 Aug 2026, the date the tracker uses.
- **Vote counts per project: not available here.** The Winning Ideas page links its detailed
  results breakdown to a separate site (cec.blueberrypop.com) that this build environment could
  not open; no per-project counts appear on nyc.gov or participate.nyc.gov.
- **Implementing organizations: unknown.** The CEC notified the selected organizations on
  25 Nov 2026 but had not published them on the pages checked; each project shows "implementing
  organization not yet published".
- **NYC Open Data** (data.cityofnewyork.us) is not among the hosts this build environment may
  open, so it was not tried.

## How to update

1. Make a CSV of the winners from the CEC's Winning Ideas page or press release, with the header
   `borough,title,description,amount_usd,amount_note,agency,implementer,deadline,source` (empty
   means not published; `amount_note` optional; `deadline` as YYYY-MM-DD).
2. `node scripts/nyc-demo-data.js winners.csv --checked YYYY-MM-DD` (rewrites the projects, the
   "as of" date in the disclaimer and the not-loaded count; statuses are never imported).
3. `node scripts/build-app.js`, then check `nyc-demo.html` locally (below) and run `npm test`.

View locally: `npm ci && node scripts/build-app.js && node scripts/serve-app.js`, then open
`http://localhost:8080/nyc-demo.html`.

### On the test network (optional)

`scripts/load-nyc-demo.js` puts the projects on a **test network** as real `MandateRegistry`
mandates, so the app's Mandates screen and the public dashboard show them. It refuses any network
not marked `testnet` in `scripts/networks.js`, so it never spends real funds. The signer needs
`GOVERNOR_ROLE` on the community's registry, and the registry at least one verifier. Each spec is
posted on the notice board, labelled `sample`, titled "Demo: …" and carrying the disclaimer; the
responsible party is a placeholder address nobody holds (set `RESPONSIBLE=0x…` for a test account
that can practise submitting evidence). Running it twice adds nothing.

```bash
NETWORK=base-sepolia NODE_USE_ENV_PROXY=1 node scripts/load-nyc-demo.js demo
```

It has been run only on a local chain in `test/nyc-demo.test.js`, not on Base Sepolia.

## Pitch for the CEC (draft, for the owner to send)

> New Yorkers have now chosen 20 projects through The People's Money, and the Commission has
> done the hard part: getting 134,418 residents to decide together. The question residents
> ask next is "what happened to the project I voted for?" Promissa is an open-source tool that
> answers it in public: each winning project gets a page with the organization responsible, the
> amount, its milestones and what counts as done; the organization posts evidence as it goes,
> independent reviewers check it, and residents can follow progress and flag problems from their
> phone. We built an independent demo with this cycle's winners
> (clearly marked as unofficial, with every status shown as "not started") at
> ehammer1.github.io/Mandate/nyc-demo.html, and would welcome 20 minutes to hear whether a free pilot on the
> next cycle would help the Commission report results back to voters.
