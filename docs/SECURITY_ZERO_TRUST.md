# QuickCart Zero Trust Security

## Security model

QuickCart follows a verify-explicitly, least-privilege, assume-breach model. A valid login or signed token is not, by itself, sufficient authorization to access a protected resource.

## Current implementation in the Zero Trust foundation branch

- Seller, customer and administrator JWTs use distinct audiences.
- JWT verification pins the accepted algorithm and validates issuer and audience.
- Seller and customer sessions re-check the current account in MongoDB on protected requests.
- Account status and email-verification state are checked during authentication.
- Seller and customer session versions support immediate revocation after password resets.
- Administrator sessions are checked against the current primary-admin credential and its session version.
- Customer order changes validate the customer token against the current customer record and order email.
- Store selection scopes the requested store to the authenticated seller.
- Store and product update responses re-read records using the same seller/tenant ownership predicate used for the write; discount deletion fails closed when no owned store exists.
- Customer order completion uses a conditional update bound to the order ID, tenant, previously observed status and confirmation-token hash, preventing a stale confirmation from overwriting a concurrent state change.
- Product, order, discount and Business OS operations use the selected seller-owned store as their tenant boundary.
- Guest checkout remains available; an invalid supplied customer token is rejected rather than silently downgraded to guest checkout.
- Regression tests cover role separation, account suspension, session revocation, administrator revocation and cross-seller store selection.
- Seller and buyer MCP credentials are revalidated against current account state and authVersion; password resets revoke previously issued MCP connections.
- Seller and buyer MCP credentials default to read-only permissions. Seller tools use resource/action-specific scopes, while buyer permissions remain separately scoped. Write-capable tools retain per-action confirmation checks. Broad legacy seller grants (`quickcart:read` and `quickcart:write`) are no longer accepted or honored; existing integrations using them must be reissued with explicit scopes.
- Legacy buyer MCP credentials using a broad read scope are rejected rather than treated as implicit grants to every permission.
- Sensitive authentication, recovery, checkout, payment-initiation, customer order-action and MCP endpoints use shared MongoDB-backed fixed-window rate limits with atomic counters and TTL cleanup. API credential identifiers are reduced to stable HMAC-SHA-256-derived, secret-keyed fingerprints; raw credentials are never stored in rate-limit records.
- ALATPay callbacks capture the exact raw JSON request body and verify the provider's documented HMAC-SHA256/Base64 signature from the `x-signature` header using a dedicated `ALATPAY_WEBHOOK_SECRET`; invalid signatures are rejected before any transaction lookup. Payment state still requires a server-to-server transaction verification.
- Verified ALATPay notifications write a minimal durable receipt to `payment_events`, keyed by a deterministic provider/transaction/status identifier backed by MongoDB's unique `_id`. Repeated notifications do not reapply state changes; receipts retain transaction status, order, amount, currency and receipt time, not the raw webhook body or customer details.

## Least privilege

QuickCart's least-privilege requirements are defined in [LEAST_PRIVILEGE_STANDARD.md](./LEAST_PRIVILEGE_STANDARD.md). Existing foundations include distinct seller/customer/admin token audiences, seller-owned store selection, tenant-scoped core resource operations, and read-only-by-default MCP grants with explicit write scopes and per-action confirmation.

A granular administrator permission model is implemented for fixed staff roles, including case-scoped support access: support case list/detail/reply queries are constrained to cases assigned to the calling administrator, buyer contact data is masked in the support projection, and linked orders are only returned when they belong to the case's linked buyer.

These foundations are not full compliance. Complete route-by-route object authorization tests, request-tampering tests, per-service and collection-level database permissions, and negative MCP tool-scope integration tests remain required. Every endpoint and background job must deny by default and enforce ownership in the actual resource query or write predicate.

## Deployment compatibility

The new issuer and audience requirements intentionally invalidate previously issued seller, customer and administrator access tokens. Users must sign in again after the change is deployed.

## Remaining work before production security sign-off

- Run and pass all CI checks and the complete backend test suite.
- Add end-to-end negative tests for cross-tenant access across every seller resource and MCP tool.
- Configure `ALATPAY_WEBHOOK_SECRET` in the deployment environment using the merchant-specific webhook secret from the ALATPay dashboard; never commit or share this value. Exercise provider retry/replay scenarios and verify operational alerting.
- Extend rate-limit coverage to additional public endpoints using observed traffic and abuse patterns.
- Complete tool-by-tool MCP authorization integration tests, including every write operation and its confirmation guard.
- Confirm MongoDB credentials use least privilege and network access restrictions.
- Confirm backups, restore drills, alerting and incident-response procedures.
- Perform an independent security review or penetration test.

## Important

This document describes the branch implementation and outstanding verification. It is not a claim that QuickCart has completed an independent penetration test or received a security certification.


## Administrator passkeys and recovery

Administrator login requires a registered WebAuthn passkey with authenticator user verification. Enrollment issues ten one-time recovery codes; only their SHA-256 hashes are stored. Recovery requires both the administrator password and an unused code, consumes that code atomically, revokes registered passkeys and outstanding WebAuthn challenges, increments the administrator session version, and issues only a short-lived passkey-enrollment session. The administrator must register a new passkey before accessing privileged routes. Recovery codes are shown once and must be stored offline. This does not replace a separately tested operator break-glass procedure or independent staging validation.
