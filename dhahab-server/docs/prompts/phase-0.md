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

# PHASE 0 — Subscription domain engine (no UI)

## Objective
Build the data model and a pure, thoroughly tested domain engine for plans, subscriptions, trial/grace/read-only states, plan changes, cancellation and entitlements, plus server-side enforcement. Everything later depends on this being exact.

## Data model (additive migration)
- `plans`: id, code (unique), name, description, active, visible, internal, sort, trial_eligible, max_branches, max_users (NULL = unlimited), features JSON (keys: workshop, suppliers, analytics, amanat, customers, api), created_at.
- `plan_prices`: plan_id, period (`month|quarter|year`), price_iqd (>=0), active, version, created_at. The latest active version applies to new subscriptions; existing subscriptions keep a snapshot.
- `subscriptions` (one row per store): plan_id, kind (`trial|paid|partner`), period, price_snapshot JSON, started_at, trial_ends_at, period_start, period_end, grace_ends_at, suspended(+at/reason), cancel_at_period_end(+reason/note/requested_at), pending_plan_id, pending_period, last_status, notes, updated_at.
- `subscription_events`: append-only (DB triggers), type, actor, reason, before/after JSON.
- `platform_settings` (key/value JSON) with defaults: trial_days=14, grace_days=7, readonly_retention_days=90, expiry_notice_days=[7,3,1,0], usd_rate, max_offline_days=7, entitlement_ttl_days=7, outage_hours=48, review_days_min/max=3/5, payout_days_min/max=5/10, trial_plan_code='trial'. Validate ranges on write.
- Seed (only when empty): hidden internal plans `trial` (all features, 10 branches/20 users) and `partner` (all features, unlimited), and three public plans `basic`, `pro`, `advanced` with placeholder prices that the owner will edit.

## Domain engine (pure functions where possible)
- `computeStatus(sub, settings, now)` → `trial | active | grace | readonly | expired | suspended | cancelled_pending`, with `can_write`, `readonly_since`, `access_ends_at`, `days_left`. Rules: trial ends at `trial_ends_at` then read-only; paid ends at `period_end`, then grace (unless cancellation was requested), then read-only; `expired` = read-only beyond retention; suspended and read-only never allow writes; `partner` never expires.
- Calendar-month arithmetic in UTC with end-of-month clamping (Jan 31 + 1 month = Feb 28/29).
- `activate` (subscribe/renew): trial or lapsed → starts now; active → extends from `period_end`; clears cancellation/pending; re-validates plan limits against current usage (`LIMITS_EXCEEDED` with details); rejects internal plans, missing prices, early renewal on a different plan (must use upgrade or scheduled change) and early renewal while a scheduled change exists.
- `extend` (days or exact date, mandatory reason ≥3 chars), `setTrialDays`, admin `changePlan`, `suspend/unsuspend`.
- `quoteUpgrade/applyUpgrade`: immediate, same period, amount = (new daily rate − old daily rate) × remaining days, daily rate = price / {30, 90, 365}, rounded to 250 IQD; downgrades are never "upgrades".
- `scheduleChange/cancelScheduled` (validates limits), `requestCancel/undoCancel` (access continues until period end; undo only before it ends).
- `entitlement(store)` → status, plan, features, limits, dates, `server_time`, `valid_until`; plus HMAC-signed token (`signEntitlement/verifyEntitlement`, tamper/expiry safe).
- `tick(now)`: records each status transition exactly once as an event and returns the transitions (used later for notifications).
- `bootstrap/migrate`: seed settings/plans; every pre-existing store without a subscription becomes a free `partner` subscription (never lock out existing customers). New stores start a trial at registration.

## Server enforcement
- Central guard for authenticated requests: in read-only/suspended states reject every non-GET route except an allowlist (`/auth/`, `/subscription`, `/payments`, `/refunds`, `/legal`, `/messages`, `/assistant`) with HTTP 402 `SUBSCRIPTION_READONLY`; feature-gated routes (analytics, API keys, workshop/suppliers overview, customers) return `FEATURE_LOCKED` when the plan lacks the feature; the public API key endpoints respect the `api` feature.
- Offline-safe operation guard inside `applyOp`: a queued operation created **before** the read-only cutoff (+5 min tolerance) and no older than `max_offline_days` is still accepted; later or older ones are rejected with `SUBSCRIPTION_READONLY`. Also enforce op-level features (workshop.*, workorder.*, supplier.*, po.*, amanah.*, customer.*) and the active-branch limit on `branch.set`.
- User limit enforced on user creation/reactivation.
- Expose the signed entitlement in `/state` and `GET /subscription/entitlement`.

## Acceptance gate
Automated tests (with exact numbers) for: every state boundary (one millisecond before/after), month arithmetic, activation/renewal/early/late/limit/price errors, extension rules, upgrade quote arithmetic and rounding, scheduled downgrade and its renewal, cancel/undo windows, token tamper/expiry, tick idempotency, event immutability, legacy migration, read-only enforcement (HTTP and operation level incl. backdated-op abuse), feature gates, branch/user limits, and all pre-existing tests still green.
