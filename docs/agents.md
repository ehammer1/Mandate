# AI agents working on a mandate

The party responsible for a mandate may use an AI agent to do part of the work: booking crews,
answering residents, filing paperwork. Residents should know, so Promissa lets the responsible
party say so plainly, on the mandate itself.

**Declaring an agent** (the responsible party, under "Report progress" → "An AI agent works on
this mandate"):

- the agent's name and who runs it (a company or person);
- what it may do for this mandate, and what it may not;
- optionally, a link to the agent's own signed records, so anyone can check them. For an agent
  with a Testimonia identity, that's its records opened on Testimonia (a
  `https://testimonia.dev/#proof=…` link).

The mandate then shows an **AI agent** box, marked as the responsible party's statement, with
**Check this agent on Testimonia** (or "The agent's records" for another link). Updates reporting
work the agent did carry the label "AI agent's work, as reported by the responsible party". The
responsible party can change the declaration, or say the agent has stopped.

**What it isn't:**

- Promissa shows the statement and links out; it doesn't check, rate or block agents.
- An agent never votes, signs petitions or counts as a resident, and its work is never a
  resident's sign-off.
- The responsible party answers for the agent's work. Residents who object start a petition to
  revise the mandate or remove a power; the vote decides, and the responsible party acts on it.

Code: `client/agents.js`, `app/src/progress.js`. Declarations are progress updates on the notice
board (`agent`, `byAgent`, `agentStopped` fields); no new contract.
