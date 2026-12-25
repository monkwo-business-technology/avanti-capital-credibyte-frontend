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

## Data and sign-in

The app always runs against the NestJS API (`../backend`): the read model is the user's snapshot (`GET /snapshot`),
refreshed after each command and when `/snapshot/version` changes (`NEXT_PUBLIC_SNAPSHOT_POLL_MS`). Screens call
commands by name — `await run("postRepayment", [loanId, input])` (`useRun` / `useRunStrict` in `src/lib/store/hooks.ts`) —
and the backend runs the same registry entry (`src/lib/domain/registry.ts`) as the signed-in user (`POST /commands/:name`).
The bearer token lives in sessionStorage (per tab); a 401 ends the session and returns to `/login`.

There are no built-in or demo accounts. The backend seeds one system administrator during migration; that account
creates every other user (Administration → Roles → Users).

### Signing in

- **Email and password** — `POST /auth/login`. If two-factor authentication is on for the account, the response asks for
  a second step and `/login` shows a 6-digit code entry (`POST /auth/mfa/verify`; a recovery code also works).
- **First sign-in** — an administrator-issued password sends the user to `/change-password` (checklist from the
  `auth.password.*` rules); if two-factor authentication is required and not set up yet, `/mfa-setup` follows (QR code for
  an authenticator app, confirm with a code, save the one-time recovery codes).
- **Account security** (`/account/security`, user menu) — two-factor status, new recovery codes, turn off (only when the
  `auth.mfa.enforced` rule allows it), change password. Administrators can reset a user's two-factor from the Users screen.
- **Forgotten password** — `/forgot-password` emails a one-time reset link (`POST /auth/password/forgot`; the answer never
  reveals whether the address has an account); `/reset-password?token=…` sets the new password (`POST /auth/password/reset`).
- **Microsoft (Entra ID) SSO** — shown together with the email form when `GET /auth/config` reports it enabled. The browser
  opens a Microsoft popup (MSAL), sends the ID token to `POST /auth/microsoft`, and the backend matches it to an active
  user by email. Setup:
  1. Register an app in Microsoft Entra ID → *Single-page application* platform with redirect URI
     `http://localhost:3000/auth/microsoft/callback` (and the test environment's equivalent).
  2. Set `MS_TENANT_ID` and `MS_CLIENT_ID` in the **backend** environment; the frontend reads them from `/auth/config`.
  3. Make sure each user's email in Avanti Lending matches their Microsoft account.

Public routes (no session): `/login`, `/forgot-password`, `/reset-password`, `/auth/microsoft/callback`. The panel icon in
the header (or user menu → **Switch to top menu**) toggles the navigation between the left sidebar and a top bar; the
choice is remembered per browser (`/login?layout=top`).

## Environments

| Env | File | Scripts | Pipeline |
|---|---|---|---|
| local | `env/local.env` | `dev`, `build`, `start` | — |
| test | `env/test.env` | `dev:test`, `build:test`, `start:test` | `.github/workflows/frontend-test.yml` (push / PR to `test`) |

`scripts/run-env.mjs <env> <next args>` loads `env/<env>.env`; variables already set in the shell/CI win.
Only non-secret values live in the env files. Run the backend (`../backend`, `npm run start:dev`) alongside the app.

## Design system dependency

`@credigit/web-ui` is installed from a packed tarball in `vendor/` (so the app and CI build without the sibling repo,
and the library shares this app's React). After changing the library run `npm run ui:refresh`.
Rule: no app-level controls, hex colours or font names — compose library components and theme tokens only.

## Structure

```text
src/app/                 routes (login, password recovery, MFA setup, account security, (app)/… and portal/… guarded by AppFrame)
src/components/          app frame + page views (compositions of @credigit/web-ui)
src/lib/domain/          domain model and rules: schedule, ledger/waterfall, eligibility, commands, portfolio
src/lib/mock/            reference configuration and seed data used by the backend seed and the domain tests (not shipped to the browser)
src/lib/store/           client read model (API snapshot), hooks for session, formatting, commands
src/config/tenant.json   tenant branding
```

### Zero hardcoding

Every business value is a configuration record (Administration screens): products and their rules, lookups
(document types, payment methods, reason codes, frequencies, interest methods…), aging buckets, maker-checker
policies, KYC requirements, role permissions and approval limits, credit bureau connector profiles, and system
parameters (currency, minor units, rounding mode, business date). Loans snapshot the product terms at application
time so later product edits never change contracted loans.

### Drill-down, due repayments and reminders

- **Drill-down.** Clicking a figure on the dashboard or on Reports → Portfolio summary opens the records behind it
  (`src/lib/domain/drilldown.ts`, served by `GET /reports/{dashboard|portfolio}/drilldown/:widget`). Each widget has
  its own permission per page (`dashboard.drilldown.*`, `reports.drilldown.*`), held by default by the System
  Administrator only; grant them to other roles in Roles & limits.
- **WhatsApp.** Borrowers have an optional WhatsApp number; it shows as a link that opens the installed WhatsApp app
  (rules `borrowers.whatsapp.linkTemplate`, `borrowers.whatsapp.countryCode`; `src/lib/domain/whatsapp.ts`).
- **Due & overdue** (`/repayments/due`, permission `repayments.due.view`): unpaid installments overdue, due today
  and in the look-ahead windows of rule `repayments.due.windowsDays`, with the days difference.
- **Repayment reminders** (`src/lib/domain/reminders.ts`): officers with `repayments.reminders.send` send one by
  e-mail and/or SMS from the Due & overdue page; automatic reminders follow the "Repayment reminders" business
  rules (on/off, channels, days before the due date, on the due date, every N days while overdue, stop after N days)
  and run when the business date moves and on the API timer (`REMINDERS_POLL_MS`), at most once per loan per
  business date. Messages use the "Repayment reminder" templates under Administration → Notifications.

### User manual

- **In the app:** Help → User manual (`/help`, also for borrowers), in its own frame: no application menu, a "Back" button and a side menu of chapters (or roles). For signed-in users holding
  `help.manual.view` (every shipped role; migration 015 grants it to existing roles). Tutorials can be filtered by
  role, chapter and search, and grouped by chapter or by role. "Download PDF" builds the selected role's manual in the
  browser.
- **Content:** `src/lib/manual/topics.ts`, typed by `src/lib/manual/types.ts`. Each tutorial lists the permissions
  that unlock it, never role names. The roles it appears under follow the live role configuration. Keep tutorials in
  step with the screens when a feature changes. `manual.test.ts` checks ids, chapters, permission keys and links.
- **PDF files for sharing:** `npm run manual:pdf [-- <dir>]` writes one PDF per shipped role plus "All roles" to
  `manual-pdf/` (git-ignored).

### Notifications

- **Bell and inbox:** the header bell shows the user's stored in-app notifications (`src/components/inbox.tsx`). The full
  list is at `/notifications`. Both need `notifications.inbox.view`.
- **Administration → Notifications** has three tabs:
  - *Message templates:* e-mail, SMS and in-app, per event and audience, with a live HTML preview for e-mail.
  - *WhatsApp messages:* pre-filled text per outreach context.
  - *Outbox:* e-mail and SMS delivery status, message preview and "Send again now".
- **WhatsApp links:** `WhatsAppLink` (`src/components/whatsapp-link.tsx`) opens `wa.me` with the message for the context
  (borrower page, loan page, Due & overdue).

### Money

All amounts are integers in the currency minor unit; rounding uses the configured mode and the last installment
absorbs residuals so scheduled principal always equals the disbursed principal.

## Push gate

Every push to `origin` goes through `.githooks/pre-push` (enabled by `npm install`, which sets `core.hooksPath`):

- Only the local **`develop`** branch may be pushed, to `origin/develop`, at the checked-out commit. Other branches, tags and deletes are refused.
- The working tree must be clean, so the gate tests exactly what is pushed.
- `scripts/push-gate.mjs` then runs, stopping at the first failure: lint → typecheck → unit tests → backend domain copy in sync (`../backend`) → `build:test` → start the built app and check `/login` and `/portal` answer 200 → backend build → migrations on the test database → API integration/e2e (`../backend`, `test:e2e`).

The frontend and backend repos must be checked out side by side (`../backend`), with the backend's test database available (see the backend README).

Run it without pushing: `npm run gate`. See the plan: `node scripts/push-gate.mjs --list`. `PUSH_GATE_DRY_RUN=1` runs only the hook's branch/ref checks and always refuses the push (it exists for testing the hook); never use it, or `--no-verify`, to push.
