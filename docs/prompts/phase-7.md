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

# PHASE 7 — Iraqi payment gateway adapter (ZainCash / FIB), mock-tested

Prerequisites: Phases 0–6 complete and green.

## Objective
Add an automatic payment provider beside the manual one, behind the existing `PaymentProvider` seam, so approval can happen by verified callback instead of manual review, while manual review remains as fallback. No gateway is called in tests; all provider behavior is tested with a fake HTTP server and recorded fixtures.

## Important constraint
Real gateway integration requires the owner's merchant credentials and the provider's official, current API documentation. Do NOT invent endpoints, field names, signatures or response shapes. Before coding, fetch and read the official documentation for the chosen provider (ZainCash v2 and/or FIB) and list the exact contract in `docs/gateways/<provider>.md` with the source URL and date. If the documentation cannot be reached, stop at the design step and report that.

## Scope
1. **Provider adapter** implementing `{createOrder, verify, inquiry, refund}` with: request signing per the official spec, timeouts, retries with backoff for idempotent calls only, strict response validation, secrets from encrypted settings (never in the browser, never logged).
2. **Flow:** order created → provider payment created → user redirected/shown provider link → provider callback (signed) and an inquiry job both call `verify` → the shared approval function from Phase 2 settles the order. A callback can never approve an order whose amount, currency or merchant reference differs from the frozen order.
3. **Webhook/callback security:** signature verification, replay protection (stored transaction ids, unique constraint), rate limiting, raw-body size limit, responses that reveal nothing.
4. **Reconciliation job:** pending provider orders are inquired periodically; mismatched or unknown payments go to the manual review inbox with a flag.
5. **Refunds through the provider** only when the provider supports them per its documentation; otherwise the refund stays manual.
6. **Owner console:** provider settings (enabled, environment sandbox|production, credentials stored encrypted, masked display, test connection button that never displays secrets), and the provider's transaction list.
7. **Failure modes:** provider down → orders remain pending and visible; manual fallback remains available; every provider call and result is audited.

## Acceptance gate
- Automated tests against a local fake provider: signature valid/invalid, replay rejected, amount mismatch rejected, timeout and retry behavior, idempotent double callback, reconciliation of pending orders, failure fallback, secrets never in responses or logs (test by scanning outputs), refund path enabled or disabled per documentation.
- jsdom tests for provider settings.
- All earlier suites green.
- Report explicitly: NOT tested against the real gateway; list the credentials and sandbox steps the owner must complete.
