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

# PHASE 3 — Store subscription experience (store-side UI) and entitlement enforcement

Prerequisites: Phases 0–2 complete and green.

## Objective
Give store owners a complete, honest subscription experience inside the store dashboard: see their status, compare plans, subscribe, renew, upgrade, downgrade (scheduled), cancel (with a safe wizard), pay through the Phase 2 flow, and read the terms. Enforce read-only mode and feature locks consistently on the server and reflect them in the UI, including offline behavior.

## Scope
1. **Server endpoints (owner role; reachable in read-only mode):**
   - `GET /subscription` — status, current plan, period end, grace end, trial remaining, limits (branches/users used vs allowed), capabilities (`subscribe, renew, upgrade, schedule, cancel_schedule, cancel, undo_cancel, pay`), and per-plan comparison with violations (a plan that cannot fit current branches/users is shown but not selectable).
   - `POST /subscription/cancel`, `POST /subscription/cancel/undo`, `POST /subscription/schedule`, `POST /subscription/schedule/cancel`, `GET /subscription/history`.
   - `GET /export/data` — full export of the store's data (JSON), always allowed, even in read-only mode.
   - Capabilities are computed by one function used both for the response and for guards, so UI and server cannot disagree.
2. **Subscription tab ("الاشتراك")** in the store dashboard, owner only:
   - Status card with a clear state label and the exact date/time (Baghdad display, UTC storage) of the next important event.
   - Plan comparison with a monthly/yearly switch; prices shown in IQD with the same numbers the server quotes.
   - Actions per state: subscribe, renew early (rules from settings), upgrade (show prorated amount from the server quote), downgrade (scheduled for period end), cancel (wizard: explain consequences, show the refund policy, require typing the store name, choose "now" or "end of period").
   - Payment flow: order creation → show payment method with copy button → submit proof (reference, paid date, amount, acknowledgement checkbox) → order status.
   - Orders, receipts (download), refund request form (only for own approved orders).
   - Read-only policy viewers for Terms and Privacy (current version, from the admin console data) and the refund policy with its numbers filled from settings.
   - Data export button.
3. **Global status banner** on every screen: trial remaining days, grace warning, read-only notice with the action button, and the offline indicator. The banner must never block data entry in an active subscription.
4. **Read-only UI:** every write control is disabled or hidden according to the capabilities returned by the server; any write attempt that still reaches the server returns `402 SUBSCRIPTION_READONLY` and the UI shows a clear Arabic message, never a generic error.
5. **Offline-aware entitlement:**
   - The signed entitlement (HMAC, TTL 7 days) is cached locally. Use the server's time when online; when offline, use the cached entitlement plus a monotonic local clock check so that changing the device clock backwards cannot extend access.
   - Offline operations are accepted only if created before the read-only cutoff (+5 minutes) and within `max_offline_days`; the server applies the same rule (`guardOp`) when syncing.
   - When a store comes back online with a queued op that is no longer allowed, the op is parked and shown to the owner with an explanation, never silently dropped.
6. **Legal re-acceptance dialog:** when a published legal document requires re-acceptance, the owner must accept it before continuing; acceptance is recorded per store with the version.

## Design requirements
- Arabic RTL, mobile-first, 16px side gutters, no horizontal scrolling, touch targets ≥ 44px, keyboard-accessible dialogs with focus trap and labels, color-independent status (icon + text).
- Plain JavaScript, no framework, no new dependencies.

## Acceptance gate
- `npm test` green, including `test8.js` (Phase 3 server: capabilities parity with guards, cancel/undo, schedule/cancel schedule, history, export allowed in read-only, plan violations shown but not selectable, legal re-acceptance enforcement).
- jsdom suite `e2e/smoke9.js`: the subscription tab renders each state (trial, active, grace, read-only, cancelled_pending) with the correct actions; the cancel wizard requires the typed store name; the payment dialog validates the acknowledgement; read-only banner shown; a 402 from the server shows the Arabic message; offline clock-rewind does not extend access; parked operations are visible to the owner.
- Update `e2e/run.sh` to include the new suite.
- Report what was not verified in a real browser or on a real device.
