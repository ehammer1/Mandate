# Mandate audit report

Generated 2026-12-10T00:01:24.000Z · last 24 hours · 1 high, 0 medium, 0 info

**Daily Audit Note**

One item needs attention today: a credential used by the system's watchdog service has expired.

**Watchdog access token expired (high severity)**
The GitHub access token used by the watchdog service, which is hosted on Render, expired on 10 December 2026. The automated check recorded this at 00:01 UTC that day and found it was one day past expiry. Until the token is renewed, the watchdog's access to the project repository may not work as expected. The alert marks this for immediate renewal by the system's maintainers.

**Other alerts**
There were no other alerts today.

## All alerts

- **high** Watchdog GitHub token (Render) expired on 2026-12-10: renew it now (GitHub (ehammer1) > Settings > Developer settings > Fine-grained tokens > regenerate the watchdog token (only ehammer1/Mandate, Contents read and write), then paste it into GITHUB_TOKEN on Render's mandate-watchdog)

Summary written by: AI (claude-opus-5-5); the alerts themselves come from fixed rules.
