# Mandate audit report

Generated 2026-12-02T00:00:37.000Z · last 24 hours · 1 high, 0 medium, 0 info

**One item needs attention today: an access credential used by the watchdog system expires soon.**

**Watchdog credential expiring (high severity).** The GitHub access token used by the watchdog service, which runs on Render, expires on 10 December 2026. The alert recorded this as 7 days away. If the token is not renewed before then, the watchdog may lose access to the public records repository it reads from and writes to, which could interrupt the automated checks behind these audit notes. The alert says the system operator needs to issue a new token, limited to the Mandate repository, and update it in the watchdog service.

**Other alerts:** There were no other alerts today.

## All alerts

- **high** Watchdog GitHub token (Render) expires on 2026-12-10, in 7 days: GitHub (ehammer1) > Settings > Developer settings > Fine-grained tokens > regenerate the watchdog token (only ehammer1/Mandate, Contents read and write), then paste it into GITHUB_TOKEN on Render's mandate-watchdog

Summary written by: AI (claude-opus-5-5); the alerts themselves come from fixed rules.
