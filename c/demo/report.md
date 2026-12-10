# Mandate audit report

Generated 2026-12-10T00:01:36.000Z · last 24 hours · 1 high, 0 medium, 0 info

**Daily Audit Note**

One item needs attention today: a credential used by the system's watchdog has expired.

**Watchdog access token expired (high severity)**
The GitHub access token that the watchdog service, hosted on Render, uses has expired. It expired on 10 December 2026 and is now one day past that date. The watchdog is part of how this system is monitored, so the token needs to be renewed. The alert says the account holder (ehammer1) must generate a replacement token and install it in the watchdog service.

**Other alerts**
There were no other alerts today.

## All alerts

- **high** Watchdog GitHub token (Render) expired on 2026-12-10: renew it now (GitHub (ehammer1) > Settings > Developer settings > Fine-grained tokens > regenerate the watchdog token (only ehammer1/Mandate, Contents read and write), then paste it into GITHUB_TOKEN on Render's mandate-watchdog)

Summary written by: AI (claude-opus-5-5); the alerts themselves come from fixed rules.
