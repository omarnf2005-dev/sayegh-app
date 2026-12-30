# SHARED CONTEXT (paste before every phase prompt)

You are a senior engineering team (backend, frontend, UI/UX, QA) extending an existing, working product. Work like a professional team: design first, then implement, then verify with tests, then report honestly.

## Product
"Dhahab" (ذَهَب) is an Arabic, RTL, offline-first SaaS for gold and jewelry stores in Iraq (inventory by weight/karat/origin, layered pricing, POS, Sharia-compliance engine, workshop, suppliers, analytics). It is now gaining a **subscription and billing layer** operated by the platform owner (the person who sells the SaaS to jewelry stores).

## Existing architecture (do not rewrite; extend)
- Server: Node 22 with ZERO runtime dependencies (`node:sqlite`). Files: `server.js` (router, auth, JWT/scrypt, TOTP, static), `routes.js`, `ops.js` + `ext.js` (idempotent operation handlers applied from an offline outbox), `db.js` (SCHEMA + additive migrations via `addCols`, append-only triggers), `engine.js`, `analytics.js`, `prices.js`, `google.js`.
- Client: plain JavaScript, Arabic RTL, assembled into one page from `public/shell.html`, `core.js`, `mods1-4.js`, `boot.js`; offline-first via a local outbox (`/sync/push`), real connectivity detection (`/health`), per-store outbox.
- Tests: `npm test` (node --test: test.js … test4.js) and jsdom UI suites in `e2e/` (smoke, keep, smoke2-5). Every existing test must keep passing.

## Business decisions already made
- Plan prices, branch limits, user limits and feature flags are **edited by the platform owner from an in-app admin console**, never hard-coded. A price change affects new subscriptions only.
- Free trial: **14 days, full features** (configurable globally and per store).
- Grace period 7 days after a paid period ends, then **read-only** mode (data is never deleted; export always available).
- Until the product proves itself, payments are received on the owner's **personal Mastercard/Visa card** (manual confirmation); a payment-gateway adapter must be possible later without redesign.
- Terms of Service / Privacy text will be added and edited later from the admin console (versioned, with per-store acceptance). The refund policy text is already defined (see the project document) and its numeric values are settings.

## Hard constraints
1. No new runtime dependencies. 2. Database changes only through backward-compatible migrations that preserve existing data. 3. Audit logs are append-only (DB triggers). 4. Never store card numbers/CVV entered by customers; secrets are encrypted at rest and never sent to browsers. 5. All user-facing text is Arabic, RTL, mobile-friendly, accessible. 6. Sharia compliance rules and offline behavior must not be weakened. 7. Server time (UTC) is the only time authority. 8. Every authorization check happens on the server; the UI only reflects it. 9. Money is integer IQD; amounts are rounded explicitly and tested.

## Delivery rules
- Write automated tests for every business rule (boundaries included) before declaring done; run the FULL suite (server + UI).
- Do not add features that were not requested; if requirements conflict, state the conflict and decide explicitly.
- Finish with: what was built, test results, what could NOT be verified in a real environment, and the exact upgrade steps for the user.

---

# PHASE 8 — Hardening, migration of existing stores and launch readiness

Prerequisites: Phases 0–7 complete and green.

## Objective
Prepare the platform for real customers: security review, safe migration of stores that already use the app, operational documentation, and a launch checklist. No new business features.

## Scope
1. **Security review** of every route added in Phases 0–7: authorization matrix test (every route × every role × every state), input validation, body size limits, rate limits on auth and payment routes, CSRF posture for state-changing routes, token audiences (store vs admin) never mixed, TOTP enforcement, secret rotation procedure, `nosniff` and CSP headers, file upload handling, no stack traces in responses. Record findings and fixes in `docs/security-review.md`.
2. **Migration of existing stores:** a dry-run migration on a copy of a real pre-billing database: each existing store gets a free `partner` subscription starting at the migration time, as phase 0 specifies (never lock out an existing store; owner decision 2026-12-30: «2أ», was "a trial") (state documented), no data loss, backward-compatible schema, and a rollback note. Include a migration test that loads a fixture from the old schema.
3. **Backups and recovery:** documented backup of the SQLite database (online backup via `VACUUM INTO` or copy with checkpoint), restore procedure, and a test that a restored backup passes integrity check and reproduces the last snapshot.
4. **Operational docs:** `docs/operations.md` (install, configure, environment variables, upgrade steps, admin account creation, payment method setup, Google OAuth setup, IQWealth key rotation), `docs/user-guide-ar.md` for store owners covering subscription, payments and refunds.
5. **Launch checklist** `docs/launch-checklist.md`: every item marked done with the verification evidence, or explicitly open with the owner who must act.
6. **Performance check:** load test scripts (no dependency: a Node script) for login, sync push with 1,000 operations and the analytics page; record numbers.

## Acceptance gate
- Full suite green (`npm test` and every jsdom suite in `e2e/run.sh`).
- The authorization matrix test fails if a new route is added without a role/state rule.
- Migration fixture test and backup restore test pass.
- Final report: what was built across Phases 3–8, test counts, what could NOT be verified in a real environment (real browsers, real Google sign-in, real IQWealth, real payment gateway, owner's real data), and the exact upgrade steps for the owner.
