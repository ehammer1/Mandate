# Mandate audit report

Generated 2026-12-02T00:00:24.000Z · last 24 hours · 1 high, 0 medium, 0 info

**Daily Audit Note**

One item needs attention today: a credential used by the system's automated watchdog is about to expire.

**Watchdog access key expiring soon (high severity)**
The watchdog's GitHub access token, which runs on the Render hosting service, expires on 10 December 2026. The alert recorded this as 7 days away. If the token is not renewed before then, the watchdog may lose its access and stop working as intended. The system's maintainers need to replace the token before it expires.

**Other alerts**
There were no other alerts today.

## All alerts

- **high** Watchdog GitHub token (Render) expires on 2026-12-10, in 7 days: GitHub (ehammer1) > Settings > Developer settings > Fine-grained tokens > regenerate the watchdog token (only ehammer1/Mandate, Contents read and write), then paste it into GITHUB_TOKEN on Render's mandate-watchdog

Summary written by: AI (claude-opus-5-5); the alerts themselves come from fixed rules.
