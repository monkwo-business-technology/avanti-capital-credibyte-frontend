# Avanti Lending — frontend

Next.js 16 (App Router, Turbopack) web application for the Loan Management PRD (`../README.md`).
UI is composed only from the Credigit design system `@credigit/web-ui` (Bolt design language, `../credibit--web-component`),
branded for Avanti Capital Limited through tenant configuration (`src/config/tenant.json`).

## Quick start

```bash
npm install
npm run dev          # local environment  → http://localhost:3000
npm run dev:test     # same app with env/test.env
npm test             # PRD Gherkin scenarios as executable tests (node:test)
npm run lint && npm run typecheck
npm run build:test   # production build for the test environment
```

## Data source modes

| `NEXT_PUBLIC_DATA_SOURCE` | Data | Commands | Sign-in |
|---|---|---|---|
| `api` (default for local and test) | Snapshot from the NestJS API (`GET /snapshot`), refreshed after each command and when `/snapshot/version` changes (`NEXT_PUBLIC_SNAPSHOT_POLL_MS`) | `POST /commands/:name` — the backend runs the same registry entry (`src/lib/domain/registry.ts`) as the signed-in user | Email + password and Microsoft SSO (see below); demo personas only when the backend runs with `AUTH_MODE=demo` |
| `mock` | In-browser store seeded from `src/lib/mock`, kept in localStorage | Run in the browser | Demo persona picker |

Screens call commands by name — `await run("postRepayment", [loanId, input])` (`useRun` / `useRunStrict` in `src/lib/store/hooks.ts`) — so they work unchanged in both modes.
In API mode the bearer token lives in sessionStorage (per tab); a 401 ends the session and returns to `/login`.

### Signing in (API mode)

- **Email and password** — `POST /auth/login`. Users with an administrator-issued password are sent to `/change-password`
  first; the checklist there is built from the `auth.password.*` business rules.
- **Microsoft (Entra ID) SSO** — shown together with the email form when `GET /auth/config` reports it enabled. The browser
  opens a Microsoft popup (MSAL), sends the ID token to `POST /auth/microsoft`, and the backend matches it to an active
  user by email. Setup:
  1. Register an app in Microsoft Entra ID → *Single-page application* platform with redirect URI
     `http://localhost:3000/auth/microsoft/callback` (and the test environment's equivalent).
  2. Set `MS_TENANT_ID` and `MS_CLIENT_ID` in the **backend** environment; the frontend reads them from `/auth/config`.
  3. Make sure each user's email in Avanti Lending matches their Microsoft account.

Mock mode deep link: `/login?as=u_ca&next=/applications`. In mock mode the user menu also offers **Reset demo data** and
**Switch demo user**. The panel icon in the header (or user menu → **Switch to top menu**) toggles the navigation between the
left sidebar and a top bar; the choice is remembered per browser (`/login?layout=top`).

## Environments

| Env | File | Scripts | Pipeline |
|---|---|---|---|
| local | `env/local.env` | `dev`, `build`, `start` | — |
| test | `env/test.env` | `dev:test`, `build:test`, `start:test` | `.github/workflows/frontend-test.yml` (push / PR to `test`) |

`scripts/run-env.mjs <env> <next args>` loads `env/<env>.env`; variables already set in the shell/CI win.
Only non-secret values live in the env files. Run the backend (`../backend`, `npm run start:dev`) for API mode, or set
`NEXT_PUBLIC_DATA_SOURCE=mock` to run without it.

## Design system dependency

`@credigit/web-ui` is installed from a packed tarball in `vendor/` (so the app and CI build without the sibling repo,
and the library shares this app's React). After changing the library run `npm run ui:refresh`.
Rule: no app-level controls, hex colours or font names — compose library components and theme tokens only.

## Structure

```text
src/app/                 routes (login, (app)/… guarded by AppFrame)
src/components/          app frame + page views (compositions of @credigit/web-ui)
src/lib/domain/          domain model and rules: schedule, ledger/waterfall, eligibility, commands, portfolio
src/lib/mock/            seed configuration and demo portfolio (built by replaying real commands)
src/lib/store/           client store (mock data source), hooks for session, formatting, commands
src/config/tenant.json   tenant branding
```

### Zero hardcoding

Every business value is a configuration record (Administration screens): products and their rules, lookups
(document types, payment methods, reason codes, frequencies, interest methods…), aging buckets, maker-checker
policies, KYC requirements, role permissions and approval limits, credit bureau connector profiles, and system
parameters (currency, minor units, rounding mode, business date). Loans snapshot the product terms at application
time so later product edits never change contracted loans.

### Money

All amounts are integers in the currency minor unit; rounding uses the configured mode and the last installment
absorbs residuals so scheduled principal always equals the disbursed principal.
