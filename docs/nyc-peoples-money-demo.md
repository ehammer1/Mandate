# NYC participatory budget: demo tracker

An independent demo of what Promissa adds after a vote: accountability. It takes the winning
projects of New York City's citywide participatory budget, **The People's Money** (run by the NYC
Civic Engagement Commission, CEC), and shows each one as a mandate: what was decided, who is
responsible, the amount, a deadline with milestones, success criteria, an evidence log and an
N-of-M verifier panel.

> Independent demo, not affiliated with or endorsed by the City of New York or the Civic
> Engagement Commission. Project data from public sources as of 27 Dec 2026; statuses are
> illustrative until the responsible agencies submit evidence.

- Page: `app/nyc-demo.html` (on the site: `https://promissa.org/nyc-demo.html` once deployed).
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

Deadlines are illustrative (30 Jun 2027, the end of City fiscal year 2027): no official delivery
dates were found. The verifier panel names are placeholders.

## Data sources (checked 27 Dec 2026)

Cycle 4 of The People's Money: $4,000,000 of the City's expense budget, 20 winning projects,
over 130,000 voters; winners announced 27 Aug 2026. Voters by borough: Queens 35,585, Bronx
35,067, Brooklyn 31,952, Manhattan 18,626, Staten Island 13,188. Projects are carried out by
community organizations that apply to the CEC (applications were due 28 Oct 2026); the selected
organizations were not published in the sources reached.

| Source | Used for |
|---|---|
| https://www.nyc.gov/site/civicengagement/news/nyc-cec-winning-projects-082726.page | Cycle totals; health winners (Bronx Mobile Health Clinic, Brooklyn family wellness program, Staten Island food recovery); Manhattan foster-care housing project |
| https://www.participate.nyc.gov/processes/Citywidepb2025/f/113/ | Winning Ideas by borough, voter counts, per-borough amounts |
| https://www.participate.nyc.gov/processes/Citywidepb2025/f/105/ | Implementation by community organizations |
| https://www.nyc.gov/assets/civicengagement/newsletters/NYCCivicEngagement_2026_09_11.html | Implementation application deadline |

**Gaps, stated plainly.** From the environment this was built in, `www.nyc.gov` and
`www.participate.nyc.gov` could not be opened (blocked by its network settings), and NYC Open
Data was not tried for the same reason. Every field comes from web-search excerpts of the official
pages, not from the pages themselves:

- 9 of the 20 winners could be identified (Bronx 4, Brooklyn 2, Manhattan 1, Queens 1, Staten
  Island 1). The other 11 are not shown; the page says so.
- 4 titles are descriptions, not official titles (marked on the page).
- Amounts: Bronx projects $200,000 each and the Staten Island project $190,000, each marked
  *unconfirmed*; the others are shown as "not published in the sources reached" because the
  excerpts conflicted or were silent.
- Implementing agency: the CEC funds the program; no implementing organization was published.

Before showing this to anyone at the City, load the official list (next section).

## How to update

1. Make a CSV of the winners from the CEC's Winning Ideas page or press release, with the header
   `borough,title,description,amount_usd,agency,implementer,deadline,source` (empty means not
   published; `deadline` as YYYY-MM-DD).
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
> done the hard part: getting over 130,000 residents to decide together. The question residents
> ask next is "what happened to the project I voted for?" Promissa is an open-source tool that
> answers it in public: each winning project gets a page with the organization responsible, the
> amount, its milestones and what counts as done; the organization posts evidence as it goes,
> independent reviewers check it, and residents can follow progress and flag problems from their
> phone. We built an independent demo with this cycle's winners
> (clearly marked as unofficial, with every status shown as "not started") at
> promissa.org/nyc-demo.html, and would welcome 20 minutes to hear whether a free pilot on the
> next cycle would help the Commission report results back to voters.
