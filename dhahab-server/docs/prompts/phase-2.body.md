# PHASE 2 — Manual payments, receipts, refunds and the payment-provider seam

Prerequisites: Phases 0 and 1 complete and green.

## Objective
Receive subscription payments manually (customers pay the owner's personal Visa/Mastercard or other configured method OUTSIDE the system, then submit proof), review and approve them in the admin console, and activate/renew/upgrade the subscription atomically. Build a `PaymentProvider` seam so a real Iraqi gateway can replace manual confirmation later without touching subscription logic.

## Data model (additive)
- `payment_methods` (kind zaincash|visa|mastercard|bank|other, label, instructions, account_holder, account_ref ENCRYPTED, active, sort). Only the platform owner edits it from the console; the account reference is shown masked (last 4) in the console and in full ONLY to a signed-in store owner on the payment screen with a copy button. Never log it. Never store anything a customer types about their own card.
- `payment_orders` (store, kind subscribe|renew|upgrade, plan, period, amount_iqd frozen for 48 h, price snapshot, status pending|submitted|approved|rejected|expired|cancelled, provider, provider_ref, idempotency_key, decision fields, receipt_no, timestamps).
- `payment_submissions` (order, method, reference_no, paid_at, amount_claimed, proof path + SHA-256, refund-policy version acknowledged, flags). `UNIQUE(method, reference_no)` (normalized).
- `receipts` (gapless sequential `SUB-YYYY-0001`, immutable, snapshot JSON) with a per-year counter that increments inside the approval transaction.
- `refund_requests` (store, order, reason duplicate|wrong_amount|outage, details, status new|approved|rejected, decision data, refunded amount/method/reference, subscription action, automatic flags).

## Store-side API (owner role; reachable even in read-only mode)
Methods list; quote (dry-run through the same domain validation as the real action: limits, prices, early-renewal rules, upgrade proration); create order (idempotent: identical open order is returned, max 3 open orders); list/get orders; cancel pending order; submit proof (method, reference, paid-at, claimed amount, refund-policy acknowledgement mandatory, proof image/PDF ≤ 2 MB validated by magic bytes — JPEG/PNG/WEBP/PDF — stored under a random name OUTSIDE any public folder); receipt retrieval; refund request creation/listing (only for the store's own approved orders, one open request per order).

## Admin API and console (owner + finance; support has no access)
- Payment inbox (filters, counts) and detail: store, order, claimed vs expected amount, auto-flags (`amount_mismatch` ≥ 1 %, `duplicate_proof`, order about to expire), inline proof viewer served with `nosniff`.
- Approve: single transaction that re-checks status, applies activation/renewal/upgrade through the Phase 0 engine, issues the receipt, records events and audit; double approval and concurrent approval are impossible; if the domain rejects (e.g. plan limits exceeded) nothing changes and the error is shown. Reject: mandatory reason shown to the store.
- Expiry job for unpaid orders (48 h); submitted orders never expire.
- Refund inbox: auto-checks (duplicate candidate, price mismatch), decision approve (amount ≤ paid, method, reference, subscription action `cancel_now|stop_renewal|none`) or reject with reason; everything audited.
- Payment-methods editor (owner only) with a visible warning never to enter card PINs/CVV.
- `PaymentProvider` interface `{createOrder, verify, inquiry, refund}` with the `manual` provider; approval logic lives in one provider-independent function that any provider can call.

## Acceptance gate
Automated tests for: method visibility and masking, quote parity with real actions, order idempotency/limits/expiry, every submission validation (magic bytes, size, reference format, duplicates, dates, mandatory acknowledgement), flags, approve/reject paths per kind (subscribe, renew, upgrade), atomicity and double-approval races, gapless receipt numbering including rollback, read-only stores can pay, refund eligibility and decisions with subscription effects, role matrix, audit completeness, and a fake provider that settles an order through the shared approval function. jsdom tests for the admin payment/refund/method screens. All earlier tests stay green.
