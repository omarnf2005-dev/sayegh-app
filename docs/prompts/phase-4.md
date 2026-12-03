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

# PHASE 4 — Messages, notifications and renewal communication

Prerequisites: Phases 0–3 complete and green.

## Objective
Let the platform owner communicate with stores in a controlled way: warnings about upcoming expiry, promotional notices, maintenance and important alerts, delivered in-app (banner and bell) and tracked. The system sends automatic lifecycle messages (trial ending, renewal due, grace started, read-only started, payment received, payment rejected, refund decided) without spamming.

## Scope
1. **Data model (additive):** `platform_messages` (id, title, body (Arabic, sanitized plain text with safe bold/line breaks only), kind info|warning|promo|maintenance|critical, target: all | plan codes | subscription states | explicit store ids, starts_at, ends_at, dismissible, status draft|scheduled|active|expired|cancelled, created_by, created_at), `message_reads` (message, store, user, read_at), `message_deliveries` (message, store, channel in_app, delivered_at). Append-only audit for every send/cancel.
2. **Owner console:** compose, preview exactly as a store sees it (RTL, same component), choose targeting with a live count of matched stores, schedule (UTC stored, Baghdad displayed), duplicate, cancel, list with delivery and read counts.
3. **Store UI:** bell icon with unread count; banner for critical/warning messages until dismissed or expired; message list page; a message is marked read only when shown in the list or dismissed.
4. **Automatic lifecycle messages:** templates in Arabic, editable from the console; each trigger fires once per subscription period (idempotency key = store + event + period); triggers: trial ends in 3 and 1 day, renewal due in 3 days, grace started, read-only started, payment approved, payment rejected, refund decided. Lifecycle messages are created by the same `tick` job used for billing, never by request handlers.
5. **Rate and safety:** a store receives at most one promo message per day; critical messages bypass this limit; message bodies are escaped on render; no HTML is accepted from the console.
6. **Statistics:** per message — targeted, delivered, read, dismissed counts.

## Acceptance gate
- Server tests: targeting rules (plan, state, explicit ids), scheduling boundaries using UTC, expiry, idempotency of lifecycle messages per period, daily promo limit, read/dismiss rules, audit completeness, role matrix (decide explicitly which admin roles may compose messages, document the decision in the prompt's report, and test it; stores never see the console).
- jsdom tests: composing and previewing, store banner and bell count, dismissal persistence, escaping of injected markup.
- All earlier suites green. Report what could not be verified in a real browser.
