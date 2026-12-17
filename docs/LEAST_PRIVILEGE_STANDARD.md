# QuickCart Least-Privilege Security Standard

## Policy

QuickCart follows least privilege and deny-by-default authorization. Every human identity, application component, integration, credential and operational role must receive only the permissions required for its documented purpose. Grants must be scoped to the smallest practical resource boundary, reviewed, logged where sensitive, and revoked when no longer needed.

A valid JWT, API key, MCP connection or administrator login establishes identity; it does not automatically authorize access to every object or action.

## Authorization requirements

### Buyers and customers
- Read and change only their own account data.
- Read only their own orders and permitted order-status information.
- Never gain seller or platform-administration permissions from customer identity or request-supplied role fields.
- Guest checkout remains limited to the specific order and proof/confirmation mechanism.

### Sellers and store staff
- Scope store, product, discount, order, customer, media and analytics queries to a store the authenticated principal is authorized to manage.
- Never trust a client-supplied store ID as proof of ownership.
- Do not expose another store's customer records, order data, payment details, private media or configuration.
- Separate store-owner permissions from future staff roles; staff roles must be explicit, narrow and store-bound.
- Destructive and sensitive changes require ownership checks and auditable events.

### Platform administrators and support
- Keep platform-wide administration separate from seller and customer sessions.
- Use distinct permissions for routine support, account moderation, financial operations, security administration and platform configuration.
- Support access is read-only by default and must be limited to the minimum customer/store data needed for a case.
- Require passkey authentication for administrator sessions. Ten one-time recovery codes are issued at enrollment, stored only as hashes, and require the administrator password; using one revokes existing passkeys and forces re-enrollment. Additional step-up authentication or explicit approval for high-impact actions remains a separate control to implement.
- Record who performed sensitive actions, what resource was affected, when it occurred and the result; avoid logging secrets or unnecessary personal data.
- Provide a controlled, monitored break-glass process rather than shared permanent superuser accounts.

### MCP and other integrations
- Grant no write permission by default.
- Use per-user and per-store scopes, and bind each tool call to the authenticated principal and authorized tenant.
- Separate read scopes by resource type; do not treat a broad read grant as permission to access all data.
- Require explicit per-action confirmation for consequential writes.
- Use short-lived, revocable credentials and re-check current account status and authorization on each operation.
- Never let an integration inherit the full permissions of the account that connected it.

### Services, APIs and credentials
- Give each service a distinct identity and narrowly scoped credentials; avoid shared service superusers.
- Separate development, preview, staging and production identities and secrets.
- Restrict tokens by audience, scope, lifetime and resource where supported; rotate and revoke them on exposure or role change.
- Do not allow client-supplied fields such as role, ownerId, userId, storeId or permission lists to elevate privileges.
- Background jobs must revalidate the resource owner/tenant at execution time rather than relying on stale enqueue-time authorization.

## Database and infrastructure requirements

- Replace broad database roles with separate application identities for runtime, migrations, backup/restore and operational administration where practical.
- Runtime identities must have only the collection-level actions required by the application; migration and backup credentials must not be available to normal request handlers.
- Review every collection and operation before narrowing privileges. Verify indexes, TTL cleanup, transactions, background jobs and deployment migrations against the proposed role.
- Keep database network access restricted to verified stable network paths. Do not apply an allowlist that would lock out a hosting service with changing egress addresses.
- Restrict GitHub, Vercel, Render, MongoDB and payment-provider project access by named operator role; require MFA and review access periodically.
- Keep production secrets unavailable to preview builds and unrelated services.

## Required enforcement pattern

1. Authenticate the principal and validate current account/session state.
2. Resolve the action and resource from server-side data.
3. Verify the principal has the required action permission on that exact resource and tenant.
4. Reject by default when identity, permission, ownership or tenant context is missing or ambiguous.
5. Perform the database write with the ownership/tenant predicate included in the operation where possible.
6. Record a privacy-safe audit event for sensitive actions.
7. Revoke or re-evaluate permissions after ownership, role, account or integration changes.

## Verification matrix

| Test family | Required negative cases |
|---|---|
| Buyer isolation | Buyer A cannot read or modify Buyer B profile, addresses, orders or confirmation data |
| Seller isolation | Seller A cannot read, update or delete Seller B stores, products, discounts, orders, media or customer records |
| Role separation | Buyer or seller tokens cannot invoke administrator operations; administrator tokens cannot be substituted for seller/customer sessions |
| Request tampering | Changing storeId, ownerId, userId, role, resource IDs or permission fields never grants access |
| MCP | Read-only grants cannot write; one store's grant cannot access another store; expired/revoked grants fail; each write requires its confirmation |
| Support/admin | Support permissions cannot perform financial, credential, role-management or platform-configuration actions unless separately granted |
| Background jobs | Stale or forged job payloads cannot cross tenant boundaries after ownership or role changes |
| Database identities | Runtime credentials cannot perform migrations, manage users/roles, or access unrelated collections |
| Lifecycle | Role removal, account suspension, ownership transfer and token revocation take effect without waiting for a long-lived session to expire |

## Current implementation status

### Existing foundations in the security branch
- Seller, customer and administrator sessions use separate token audiences and role checks.
- Seller and customer accounts are revalidated against current database state; session versions support revocation.
- Store selection and core product/order/discount operations use seller-owned store boundaries.
- Seller MCP tools are gated by resource/action scopes; new seller tokens default to store, product and order reads only. Buyer MCP uses separate buyer-specific scopes. Write tools retain per-action confirmation checks.
- The database application account was observed with database-scoped `readWrite`, rather than Atlas project-owner privileges.
- Payment reconciliation is gated by a dedicated `payments:reconcile` permission. It is the only payment endpoint that is read-only end to end: no provider call, no write, no cache. The owner role holds the wildcard permission, so `payments:reconcile` is currently owner-only; it is declared explicitly rather than inferred from the wildcard so that a future read-only finance role can be granted it without also granting `refunds:manage`. Operations, support, auditor and security-administrator roles are all denied, and a passkey-enrollment session is denied before the permission check.
- Refund records are gated by a dedicated `refunds:manage` permission held only by the owner role, so money-adjacent records are not writable by operations or support staff. Each record names the operator, requires the provider's refund reference, and is written to `admin_audit_events`.
- Administrator staff invitations use single-use 256-bit tokens stored only as SHA-256 hashes, expire after 24 hours, cannot assign owner access, and require a 14-character minimum password. Role changes and suspension increment `authVersion` to revoke existing sessions.
- Administrator login requires WebAuthn passkeys with required authenticator user verification. Password-only first login receives a 10-minute enrollment-only token that is accepted solely by passkey registration endpoints; successful registration increments `authVersion` and invalidates that token. Challenges expire after five minutes and are single-use.

### Not yet verified or complete
- Full route-by-route object-level authorization and cross-tenant negative integration tests.
- Fixed staff roles, owner-only invitation, role changes, suspension and reactivation are implemented. The support role now has dedicated `support:cases:read`/`support:cases:reply` permissions plus `buyers:read_limited`/`orders:read_limited`; support case queries are scoped in the database predicate to cases assigned to the calling administrator (owner role excepted), buyer email is masked, and linked orders are returned only when the order belongs to the case's buyer. Support case create/read/reply actions are written to `admin_audit_events`.
- Route-by-route negative authorization matrices now cover the administrator surface (every route classified as public, enrollment-credential, self-identity or permission-gated, and asserted against the real middleware chain) and the seller and buyer surface (every route must reject a missing credential, a malformed token and a cross-audience token, using the production authentication middleware rather than a stub). Each matrix is paired with a structural check that fails when a module registers a route the matrix has not classified.
- Route-by-route negative authorization integration tests remain incomplete. Automated coverage exists for the support case scope (assignee isolation, masked buyer projection, buyer/order linking checks, permission denial), administrator route guard ordering, checkout/customer-update session handling, MCP guard ordering, and order cross-tenant isolation (a seller lists and deletes only their own store's orders, and a buyer reads or confirms only their own). Product, discount and business-operations tenant scoping have targeted coverage. The remaining seller and administrator resources still need equivalent negative tests before this control is verified.
- Per-service database identities and collection-level runtime permissions.
- Negative credential handling is covered for all three MCP transports: a missing credential, an unknown or revoked token, an oversized credential header, a seller-shaped credential presented to the buyer transport, a token minted before the account auth version changed, and a session-less call to every MCP token and administrator route all fail closed with 401.
- Per-tool scope enforcement is verified over the real transport, not just the mapping. For every seller scope, the exposed tool list must equal exactly the tools that require it; a token without a tool's scope receives a JSON-RPC "tool not found" error and the handler never runs; a token holding every read scope exposes no mutating tool; and a mutating tool may never be mapped to a `":read"` grant. The same matrix is derived from the buyer server's registration conditions so it cannot drift from the source.
- Residual gap: the negative tests prove under-scoped calls are rejected at the transport boundary and that no handler runs. They do not independently prove each handler re-checks ownership of the specific record it touches; that relies on the tenant-scoped queries reviewed per handler.
- Production provider IAM review and periodic access recertification.
- Production network restrictions, backup/restore evidence and hosting access review.

Do not describe QuickCart as fully least-privilege compliant until the outstanding controls are implemented and verified. This standard is an engineering requirement, not a certification.


## QuickCart MongoDB identity separation

The following identities are required in Atlas → Database Access. They are separate credentials, not three roles assigned to one shared user.

| Identity | Atlas role and database scope | Where the credential may exist |
|---|---|---|
| Runtime application | Built-in `readWrite` on `quickcart` only | Render API service as `MONGODB_URI`; never expose to browser code or Vercel frontend builds |
| Backup reader | Built-in `read` on `quickcart` only | GitHub Actions backup workflow as `MONGODB_BACKUP_URI`; never available to request handlers |
| Restore drill | Temporary `readWrite` on `quickcart_restore_test` only | Operator's local environment as `MONGODB_RESTORE_URI` for the drill only; revoke after verification |

Atlas project-owner and database-administrator credentials stay with human operators in Atlas. They must not be stored in Render, Vercel, GitHub Actions, application configuration or source code. The runtime identity remains shared by the API's internal modules for the MVP; the backup identity is never shared with it.

## Atlas network access

- Identify the actual Atlas client paths before changing Network Access. The production API is hosted on Render; allow its verified outbound IP addresses. Paid Render plans can provide static outbound IPs; confirm the exact values in the Render service dashboard before allowlisting.
- The Vercel frontend does not connect directly to MongoDB. Vercel serverless egress is not inherently static, so do not allowlist a guessed Vercel range or use `0.0.0.0/0` to make database access work.
- The current backup workflow runs on a GitHub-hosted runner, whose egress is also not a single fixed address. A strict Atlas allowlist therefore needs a trusted runner egress path for backups (for example, move the backup job to a Render Cron Job with the same verified static outbound IP, or use an approved static-egress runner). Do not silently broaden the Atlas allowlist for GitHub Actions.
- Keep temporary operator access narrow and remove it after use. Re-test API health, backup connectivity and restore connectivity after every allowlist change.


## Observed production configuration — 17 December 2026

- Atlas currently has the `quickcart_app` database user with `readWrite` on `quickcart`, scoped to the `Cluster0` cluster. This is the intended runtime role.
- Atlas also has a human operator account with the `atlasAdmin` role. That identity must remain human/operator-only and must never be used as the application's `MONGODB_URI`.
- No dedicated QuickCart backup database user was present during the audit. Create it in Atlas and configure `MONGODB_BACKUP_URI` in GitHub Actions before the updated backup workflow runs.
- The Render environment-variable name inventory shows `MONGODB_URI` but no separate `MONGODB_ADMIN_URI`. Render does not reveal secret values through the audit connector, so the actual username inside `MONGODB_URI` still needs owner verification: it must be `quickcart_app`, not the Atlas administrator.
- Atlas Network Access currently contains `0.0.0.0/0` from automatic setup. QuickCart's Render API service is on the Free plan, which does not provide the static outbound IP needed for a narrow IP allowlist. Do not remove the current entry until a replacement connection path has been provisioned and tested; upgrading Render or arranging private connectivity is an owner-approved infrastructure decision, not an automatic code change.
- The Vercel frontend is not a MongoDB client. The GitHub-hosted backup runner is a separate client with dynamic egress, so it also needs a trusted static-egress path if Atlas Network Access is narrowed.
