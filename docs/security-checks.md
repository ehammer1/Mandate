# Automatic security checks

What runs, and where to see the results. None of this replaces an independent audit
(`docs/audit/`), which hasn't been done yet.

| Check | What it finds | When | Results |
|---|---|---|---|
| Full test suite (`.github/workflows/tests.yml`) | Broken behavior, including accessibility (WCAG 2.2 AA) | Every change to main and every pull request | Actions tab, "Tests" |
| Dependency check (`scripts/audit-deps.js`) | Known vulnerabilities (published advisories) in libraries the live app and services use. Fails on any high or critical one not accepted in `security/accepted-advisories.json` with a reason and review date | Every change, and weekly | Actions tab, "Tests" and "Security checks" |
| CodeQL (GitHub default setup) | Known kinds of code mistakes in JavaScript, TypeScript, Python and workflows | Every change | Security tab, Code scanning |
| Slither (`.github/workflows/security.yml`) | Known kinds of Solidity bugs in the contracts (reentrancy, unchecked calls, access mistakes…) | Weekly, and when contracts change | Security tab, Code scanning (category "slither") |
| OWASP ZAP baseline | A **passive** scan of the live site and services: missing security headers, cookie settings, information leaks. It reads responses; it does not attack | Weekly | Actions tab, "Security checks": a report file per site |
| Secret scanning with push protection (GitHub) | Keys or passwords committed by mistake; blocks the push | Every push | Security tab |
| Watchdog (`docs/watchdog.md`) | On the live contracts: overdue mandates, balances running low, unusual activity | Every 15–30 minutes | The `watchdog` branch and the public dashboard |

Not covered yet: fuzzing of the contracts, active scanning of the live services, and a bug
bounty. Dependabot alerts and security updates are switched on by the repository owner in
Settings → Code security.
