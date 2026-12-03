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

# PHASE 5 — Subscriber analytics and business intelligence (owner console)

Prerequisites: Phases 0–4 complete and green.

## Objective
Give the platform owner a clear picture of the business: revenue, growth, churn, trial conversion, retention and at-risk stores, plus action lists (who to contact and why). Every figure must be reproducible from stored data and tested.

## Scope
1. **Daily snapshots (job, idempotent per UTC day):** for each store — subscription state, plan, MRR contribution, branches, users, last activity date, open payment orders. Snapshots are append-only; corrections create a new snapshot with a reason.
2. **Metrics (all in integer IQD, with explicit rounding rules documented):**
   - MRR and ARR (annualized plan prices, yearly plans divided by 12, rounded half-up).
   - Active, trial, grace, read-only, cancelled-pending, expired, suspended counts.
   - New subscribers, activations, churned (paid → expired or cancelled effective), reactivated, per period.
   - Trial funnel: started → paid within trial → paid within 30 days → never paid; conversion rates.
   - Upgrade/downgrade counts and net revenue effect.
   - Retention: cohort by activation month, retained after 1, 3, 6 months.
   - Churn rate = churned in period ÷ active at start of period (state the denominator).
   - Refund totals and refund rate.
3. **Health score per store** (0–100) from documented, weighted signals: login recency, number of transactions, inventory activity, failed/parked sync operations, payment delays. Weights are settings; the score explains its components.
4. **Action lists (executive view):** at-risk paying stores, trials expiring without payment, stores in grace, large-branch stores on small plans (upgrade candidates), unpaid orders. Each row links to the subscriber record.
5. **Charts:** use the built-in chart primitives (SVG, no dependency); accessible tables alongside every chart.
6. **Export:** CSV of each table with the Phase 1 formula-injection protection and BOM.
7. **Performance:** queries are indexed; the page loads from snapshots, not full scans.

## Acceptance gate
- Server tests with a fixed clock: each metric on hand-computed fixtures (including rounding boundaries, yearly plans, mid-period upgrades, refunds, cancellations effective at period end), snapshot idempotency, health score bounds and components, action list filters, CSV escaping.
- jsdom tests for the analytics screens and the export button.
- All earlier suites green.
