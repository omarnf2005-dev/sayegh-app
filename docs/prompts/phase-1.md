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

# PHASE 1 — Platform owner console (/admin)

Prerequisite: Phase 0 is complete and green.

## Objective
A completely separate, secure web console for the platform owner to manage plans, subscribers, trials, manual extensions and platform settings, plus the legal documents (terms, privacy, refund policy). Store users must never see or reach it.

## Authentication and authorization
- Table `platform_admins` (id, name, scrypt password, role `owner|support|finance`, mandatory TOTP secret, active, last_login, created_at). The first admin is created ONLY by the CLI `npm run admin:create` (prompts or arguments); there is no public sign-up. TOTP enrollment is part of creation (print the otpauth URI/secret once).
- Login endpoint `/admin/api/login` issues a token with a distinct audience (`aud: "admin"`) that store routes reject, and store tokens are rejected by admin routes. 5 failed attempts → 60 s lock. Short session (8 h). Constant-time comparisons.
- Roles: `owner` everything; `support` read everything, extend ≤ 30 days, add notes/tags; `finance` payments/refunds and revenue (read-only on subscribers). Enforce per route on the server.
- Append-only `platform_audit` (DB triggers) recording actor, role, action, target store, before/after, reason, IP, timestamp for EVERY write.

## Console UI (`/admin`, standalone RTL page, no dependency on the store UI)
- Sections: Home (today's action items: subscriptions expiring, trials ending, pending payments placeholder), Subscribers, Plans, Settings, Legal documents, Admins (owner only), Audit log.
- Subscribers: server-side paginated table with search and filters (status, plan, expiring within N days, governorate if known), CSV export. Store profile: subscription card, event timeline (`subscription_events`), usage counters ONLY (branches, users, invoices in last 30 days, last activity, item count) — never financial figures, customer names or inventory values (privacy principle). Actions: extend (days or date; reason mandatory), change trial length for one store, change plan (limits validation with clear error), suspend/unsuspend, notes and tags.
- Plans: create/edit/disable/reorder; per period prices (month/quarter/year); max branches/users (empty = unlimited); feature toggles; visible/hidden; trial eligibility. Price changes create a new price version and affect new subscriptions only. A plan with subscribers can be disabled but never deleted. Validate everything on the server (non-negative integers, unique code).
- Settings: trial days, grace days, read-only retention, expiry notice days, offline window, USD rate, refund-policy numbers, trial plan.
- Legal documents: `legal_documents` (kind `terms|privacy|refund`, version, title, body, status `draft|published`, requires_reacceptance, published_at, created_by) and `legal_acceptances` (store, user, kind, version, accepted_at, ip). Editor with draft/publish, version history, preview. Variables `{trial_days} {outage_hours} {review_days_min} {review_days_max} {payout_days_min} {payout_days_max} {last_updated}` are substituted from settings/publish date at render time. Seed the refund policy text (see project document) as the first published version.
- Responsive, keyboard accessible, confirmation dialogs for destructive actions, clear Arabic errors.

## Acceptance gate
Automated tests for: admin creation CLI and TOTP enforcement, login lockout, token audience isolation in both directions, role matrix per route, mandatory reasons, every plan-editing rule (price versioning, disable vs delete, limits validation, unique code), subscriber list pagination/filter/search, that no financial or customer data appears in subscriber responses, audit completeness and immutability, legal document versioning/publish/variable substitution/re-acceptance flag, plus jsdom UI tests of the main console flows and a non-regression run of all earlier tests.
