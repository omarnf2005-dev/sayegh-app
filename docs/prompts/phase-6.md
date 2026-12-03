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

# PHASE 6 — Coupons, referrals and follow-up queue

Prerequisites: Phases 0–5 complete and green.

## Objective
Add controlled discounts and growth mechanics, and a manual follow-up queue for the owner to contact stores on WhatsApp (the platform does not send WhatsApp messages automatically in this phase).

## Scope
1. **Coupons:** codes with type percent or fixed IQD, plan restrictions, period restrictions, validity window (UTC), max total uses, max uses per store, minimum amount, first-payment-only option, stacking forbidden. Discount is computed by the same quote function used by payment orders, so the frozen amount and the receipt are exact. Rounding to the nearest 250 IQD, explicitly tested.
2. **Coupon redemption:** recorded on approval only (not on order creation), so a cancelled order does not consume a use; concurrent redemptions cannot exceed the max uses (transactional check).
3. **Referrals:** each store gets a referral code; a referred store that makes its first paid approval gives the referrer a credit (IQD or free days, configurable). Credits are recorded as ledger entries, never edited in place. Self-referral and reuse across the same owner identity are blocked.
4. **Follow-up queue (owner console):** automatic creation of follow-up items (trial ending without payment, failed payment, cancellation reason missing, long inactivity), with status open/done/snoozed, assignee (owner or support), notes, and a WhatsApp link built from the store's manager number (normalized, Iraqi format). The link opens a prepared Arabic template the owner can edit; the platform never stores the message content beyond the item note.
5. **Cancellation reasons:** required in the Phase 3 cancel wizard as an optional select with a free-text note; feeds the follow-up queue and analytics.

## Acceptance gate
- Server tests: discount rounding and boundaries, validity window using UTC, max uses under concurrency (two racing redemptions), restrictions, referral credit ledger, self-referral block, follow-up creation rules and deduplication, WhatsApp number normalization.
- jsdom tests for coupon entry on the subscription tab and the follow-up queue.
- All earlier suites green.
