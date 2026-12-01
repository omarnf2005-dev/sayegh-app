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
