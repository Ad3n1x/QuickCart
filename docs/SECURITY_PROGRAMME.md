# QuickCart Security Programme

## Objective

QuickCart uses defence in depth: prevent compromise where possible, limit the impact when a control fails, detect abuse, respond quickly, and recover verified data safely. No single control makes a system secure, and this programme is not a security certification.

## Implemented in the security branch

| Security area | Current control | Verification / limitation |
|---|---|---|
| Identity and sessions | Seller, buyer and admin JWT audience separation; pinned algorithm/issuer; live account checks; session-version revocation | Unit tests; legacy sessions require re-authentication after deployment |
| Authorization | Seller-owned tenant operations; database-backed administrator roles; owner-only staff invitations, restricted staff role assignment, suspension/reactivation, and session revocation on role/status changes | Unit tests cover role ceilings and staff authentication/suspension; route-by-route negative integration coverage remains |
| MCP / integrations | Read-only defaults, resource/action-specific seller scopes, separate buyer scopes, account revalidation and version-based revocation | Negative integration tests for every scope boundary and write confirmation remain |
| Abuse controls | MongoDB shared rate limits on authentication, recovery, checkout, payments, customer-order actions and MCP; administrator routes use explicit route-level rate limiting with stricter passkey-recovery, invitation and staff quotas plus a general admin API IP/credential quota | Additional non-admin endpoint coverage, trusted proxy validation, edge WAF/DDoS protection and production quota tuning remain |
| Transport / browser | HTTPS enforcement in production, HSTS, CSP, no-sniff, frame denial, referrer policy, no-store on API/MCP | Review CSP against every deployed frontend/API origin before production |
| Payment verification | ALATPay webhook verifies the exact raw body with HMAC-SHA256/Base64; server-to-server transaction identity, order reference, amount and NGN currency are checked; unsupported/non-terminal statuses are deferred; conditional transitions and deterministic payment-event IDs provide replay-safe processing | Automated regression coverage includes invalid signatures, provider failures, mismatched amounts/transaction IDs, non-terminal statuses and duplicate terminal callbacks; provider event-ID contract, settlement reconciliation, refunds/chargebacks and live provider validation remain |
| Database | Runtime application account observed with database-scoped readWrite role; unique tenant-scoped inventory movement IDs; stock changes reserve a pending ledger entry before applying quantity and mark it applied afterward; selected unique/TTL indexes | Collection-level runtime permissions and separate migration/backup identities remain; pending inventory entries after interrupted writes require reconciliation; network allowlist, encryption-at-rest configuration and restore drills require deployment verification |
| Admin access | Primary owner plus invited staff identities; single-use hashed invitations, fixed role ceilings, session revocation, WebAuthn passkey registration/login requiring authenticator user verification, and explicit route-level rate limits. Password-only first login receives a short-lived enrollment-only token that cannot access admin APIs. | One-time recovery codes are generated at enrollment, stored only as hashes, consumed atomically, and revoke old passkeys. A recovery-required state forces replacement enrollment even if cleanup is interrupted. Real browser/device ceremonies and recovery flows still need independent staging verification; separate operator break-glass remains outstanding |
| Developer audit | Existing admin MCP audit events | Centralized immutable audit pipeline and alerting remain |

## Full security control catalogue

The items below are requirements to assess and implement where applicable. They are not claims that every control is already active.

### 1. Identity, authentication and account lifecycle
- WebAuthn passkeys with required authenticator user verification are required for administrator access. Ten one-time recovery codes are generated at enrollment, stored as hashes, and each code can be consumed once with the administrator password to revoke old passkeys and force re-enrollment. Sellers and step-up verification for especially sensitive actions remain future work.
- Secure password hashing, breached-password checks, recovery-token hashing, one-time use and expiry.
- Session rotation, revocation, device/session management and suspicious-login notifications.
- Account enumeration resistance, login throttling and credential-stuffing detection.
- Secure account creation, email/phone verification, role changes and account deletion.
- Service-to-service identities and short-lived credentials.

### 2. Authorization and tenant isolation
- Deny-by-default authorization on every API route and MCP tool.
- Object-level authorization on every store, product, order, discount, customer and media record.
- Seller/customer/admin separation; least privilege and scoped integration grants.
- Prevent IDOR/BOLA, mass assignment, privilege escalation and cross-tenant data leakage.
- Re-check authorization after ownership changes and on background jobs.
- Negative tests for every resource and role combination.

### 3. API and application security
- Input schemas, type/range/length limits and strict content-type handling.
- Output encoding and safe rendering; XSS, CSRF and clickjacking protection.
- SQL/NoSQL injection protection, safe query construction and prototype-pollution defenses.
- SSRF protections for URL importers, webhooks and external fetches.
- CORS allowlists, request-size limits, method allowlists and security headers.
- Idempotency for checkout, payment and other state-changing operations.
- Safe errors that never reveal secrets, stack traces or internal records.

### 4. Payments, fraud and commerce integrity
- Server-side provider verification; never trust browser or callback payment status.
- Signed webhook verification when supported, timestamp/replay controls and idempotent event processing.
- Amount, currency, merchant, order and transaction-reference matching.
- Atomic payment state transitions; duplicate callback and concurrent payment tests.
- Refund, reversal, chargeback and settlement reconciliation.
- Fraud signals for velocity, repeated failures, unusual order patterns and account takeover.
- Do not store raw card data; use the payment provider's compliant hosted/tokenized flow.

### 5. Data protection and privacy
- Data inventory and classification; collect only what the service needs.
- Encryption in transit and at rest, with managed key rotation and restricted key access.
- Secret management outside source code and build logs; rotation and revocation procedures.
- Retention/deletion schedules, export controls, privacy-safe analytics and access logging.
- Redaction of personal/payment data from logs, support tools and error reports.
- Privacy notices, consent/legal basis and data-subject request workflows appropriate to operating jurisdictions.

### 6. Infrastructure and cloud security
- Least-privilege Vercel, Render, MongoDB, GitHub and payment-provider permissions.
- Separate production, preview and development credentials and databases.
- Network allowlists, private connectivity where available, secure TLS and hardened runtime settings.
- Secure environment-variable handling, no secrets in preview builds, and periodic credential rotation.
- Resource limits, availability monitoring, DDoS protection and safe failure behavior.
- Verify platform backups, encryption, restore procedures and regional/data-residency settings.

### 7. Database and storage security
- Least-privilege MongoDB roles, restricted network access and TLS.
- Tenant-scoped queries and indexes; safe migrations and schema validation.
- Encrypted backups, point-in-time recovery where available, and tested restores.
- Media MIME sniffing prevention, file size limits, content validation and malware scanning where uploads permit.
- Private-by-default storage for sensitive files; signed, expiring access for non-public objects.
- TTL cleanup for ephemeral tokens, reset records, rate-limit counters and temporary artifacts.

### 8. Frontend and browser security
- Strict CSP without broad unsafe script allowances where feasible.
- Safe token storage; avoid long-lived bearer tokens in localStorage where architecture permits.
- Secure cookie flags if cookie sessions are used; CSRF tokens for cookie-authenticated writes.
- Dependency and supply-chain controls for frontend packages.
- Avoid exposing admin data, internal API details or secrets in bundles and source maps.
- Accessibility and abuse-resistant UX for verification and recovery flows.

### 9. MCP and third-party integrations
- Negative tests proving each MCP tool is unavailable without its resource/action scope and that every write path still requires confirmation.
- Read-only by default; explicit consent and confirmation for consequential writes.
- Short-lived/revocable tokens, rotation, audit trails and rate limits.
- Validate tool inputs and treat all external content as untrusted data.
- Restrict outbound network destinations and prevent prompt/tool injection from causing unauthorized actions.
- Revalidate user, tenant and resource ownership for each tool call.

### 10. Secure development and software supply chain
- CodeQL/static analysis, dependency vulnerability scanning and automated dependency updates.
- Secret scanning and push protection; rotate any exposed credential immediately.
- Dependency review, lockfile integrity, provenance and pinned GitHub Actions.
- Protected main branch, required reviews/checks and least-privilege CI tokens.
- Separate build/test credentials from production secrets.
- Reproducible release process, signed artifacts where supported and rollback plan.

### 11. Monitoring, detection and incident response
- Centralized structured security logs with actor, tenant, action, result and correlation ID.
- Alert on repeated login failures, account changes, permission grants, payment anomalies and admin activity.
- Tamper-resistant audit retention and restricted log access.
- Incident severity, owner, containment, evidence preservation, notification and recovery runbooks.
- Tabletop exercises and post-incident remediation tracking.

### 12. Resilience and recovery
- Automated backups and documented RPO/RTO targets.
- Regular restore tests and disaster-recovery exercises.
- Queue/job retry safety, dead-letter handling and idempotent background work.
- Graceful degradation without bypassing authorization or payment verification.
- Availability and dependency health monitoring.

### 13. Security assurance
- Threat modelling for account takeover, seller-to-seller access, buyer privacy, payment fraud and MCP misuse.
- Unit, integration, end-to-end and negative authorization tests.
- SAST, SCA, secret scanning, DAST and API fuzzing in non-production environments.
- External penetration test before broad production rollout and after major architecture changes.
- Track findings by severity, owner, due date and verified remediation.

## Immediate deployment gates

Do not describe QuickCart as fully secured or deploy this branch as a finished security programme until:
1. All CI checks pass on the exact release commit.
2. MongoDB production credentials and network restrictions are reviewed.
3. Vercel/Render environment secrets are verified and rotated if necessary.
4. Payment callback replay, concurrency, mismatch, duplicate and failure tests pass.
5. Cross-tenant negative tests cover every seller resource and MCP tool.
6. Backups are restored successfully in a test environment.
7. Secret scanning, CodeQL and dependency audit are enabled and reviewed.
8. A security review/penetration test findings are resolved or formally accepted.

## Deployment note

The current security work is on a feature branch and an open pull request. These controls are not active in production until reviewed, merged and deployed. Some controls require provider dashboard configuration and cannot be enabled by source-code changes alone.


## Inventory integrity hardening — 15 December 2026

- Stock adjustment and purchase-order receipt now reserve a tenant-scoped inventory movement before changing product quantity.
- A unique compound index on `stockMovements(storeId, id)` makes the reservation atomic across concurrent requests.
- A duplicate request replays only an already-applied movement. A pending movement returns a conflict and cannot apply the quantity a second time.
- If a process stops after reserving a movement, or after changing stock but before marking the movement applied, the pending record intentionally blocks automatic retry. An operator must reconcile the product quantity against the movement before resolving it; the application does not guess whether the stock write completed.
- Regression tests cover simultaneous requests with the same movement ID and pending-movement replay blocking.

## Implementation update — security foundation branch

The following additional controls and regression tests are now present in this branch:

- Authentication and password-recovery requests have both IP and normalized account-identifier quotas. The identifier itself is not stored in the rate-limit key; it is hashed.
- MCP endpoints also have a credential-level quota so distributing one leaked token across multiple IP addresses does not bypass the per-token allowance.
- MongoDB duplicate-key races during first creation of a shared rate-limit bucket are retried against the bucket created by the competing request.
- Seller, customer and administrator authentication distinguish an invalid token from an unavailable account-verification database. Database outages fail closed with HTTP 503.
- An unexpired ALATPay virtual-account instruction is reused on a payment retry instead of automatically creating another instruction.
- A payment initialization update cannot overwrite a paid order. Callback state changes are now conditional on the order remaining unsettled (`awaiting_transfer`, `pending` or `unpaid`), so replayed success/failure notifications cannot reapply a terminal state; regression tests cover duplicate success and failure notifications, amount mismatch and provider-verification failure.
- An administrator permission policy now defines separate owner, security-admin, operations-admin, support-agent and auditor permission ceilings. Owner-only staff invitations and account lifecycle are implemented with fixed non-owner roles, session revocation and audit events. WebAuthn passkey login and one-time recovery codes are implemented in source; staging browser/device validation and a separate operator break-glass process remain outstanding.
- GitHub Actions now use Node 24-compatible action major versions, CodeQL v4, dependency review, Gitleaks and an npm audit lockfile generated in the workflow because this repository currently has no committed npm lockfile.
- `SECURITY.md`, `.github/CODEOWNERS`, `docs/SECURITY_OPERATIONS.md` and `docs/SECURITY_STANDARDS_MAPPING.md` document private reporting, source ownership, incident response and standards mapping.

These changes are source-level additions on the feature branch. They are not evidence that the workflows have passed, that production provider settings have been checked, or that QuickCart has completed an independent security assessment.

## Remaining limitations

The rate limiter still protects selected routes rather than every endpoint. The current implementation does not replace edge WAF/DDoS services, and proxy trust must match the actual hosting topology. Concurrent payment initialization now uses an atomic expiring application-level claim; a provider-supported idempotency key remains desirable to cover uncertain external outcomes and retries after lock expiry. Independent passkey/recovery-flow staging validation, central security alerting, full route-by-route tenant tests, provider-specific webhook event-ID/reconciliation validation and live backup restoration remain incomplete.


### Rate-limit identifier protection

Rate-limit bucket identifiers use HMAC-SHA-256 with a server-side secret. Configure `RATE_LIMIT_HASH_SECRET` as a random secret of at least 32 characters in every API environment. If it is omitted, the application may use the existing `JWT_SECRET` or `ADMIN_JWT_SECRET` as a compatibility fallback; if no sufficiently long secret is available, protected rate-limited routes fail closed with HTTP 503. Do not reuse this secret outside the application or expose it in logs. The HMAC key should be rotated as a coordinated deployment because rotation resets the ability to address existing rate-limit buckets.

### Follow-up hardening — 16 December 2026

- Administrator, order checkout/customer-update, payment initiation/webhook, and seller/buyer/developer MCP routes now declare an explicit `express-rate-limit` guard ahead of their authentication middleware. The guard is a coarse in-process ceiling; the MongoDB-backed distributed limiter and per-route administrator/MCP quotas remain the authoritative operational limits. Guard ordering is covered by regression tests that assert the guard is installed before the handler and before authentication.
- Order checkout and customer order changes verify a presented customer bearer token unconditionally instead of only inside a user-controlled conditional branch, so a malformed or expired customer credential is rejected rather than silently downgraded to a guest action. A valid per-order confirmation token still authorizes the same actions.
- Support case management endpoints (`/api/admin/support/cases`) require `support:cases:read`/`support:cases:reply`, scope case reads and writes to the assignee in the database query, mask buyer email in detail projections, refuse buyer/order links that do not belong to the case's buyer, and audit case creation and replies. `/api/admin/auth/me` now returns the caller's own role and effective permissions so role-appropriate workspaces can render without exposing platform data.
- Manual order phone validation counts digits after stripping formatting characters, and accepts formatted international numbers.
- Negative authorization matrices classify every administrator route (public, enrollment-credential, self-identity or permission-gated) and every seller and buyer route, and assert the classification against the real middleware chain. A structural check fails when a route is registered without being classified.
- Refunds are recorded, not executed. `POST /api/admin/orders/:id/refunds` appends an operator-confirmed record (amount, provider reference, reason, actor, timestamp) behind `refunds:manage`, which only the owner role holds. The provider dashboard remains the system of record for the money movement. Recording requires a paid order, refuses to exceed the remaining refundable balance, rejects a duplicate provider reference, rolls the record back if a concurrent operator loses the balance race, and audits every accepted record. `paymentStatus` is deliberately left untouched so the settlement state machine is not overloaded with refund state; refund totals live in `refundedTotal`/`refundStatus`.
- Database backup is automated weekly and verified before upload: the job fails when its secret is missing, parses the dump with `mongorestore --dryRun`, encrypts the artifact when a passphrase is configured, and retains it for 90 days. A scheduled uptime probe checks the API healthcheck and the storefront, opens a single tracking issue on failure and closes it on recovery. Neither is a substitute for a completed restore drill.
- Per-tool MCP scope enforcement is verified end to end over the real transport: for every seller scope the exposed tool list equals exactly the tools requiring it, an under-scoped `tools/call` is rejected as an unknown tool with no handler execution or database write, a read-only token exposes no mutating tool, and a mutating tool may not be mapped to a read grant. The buyer matrix is derived from the server's own registration conditions.
- The OWASP ZAP passive baseline now runs weekly and on changes to the API, server routes and deployment configuration, resolves its target from an explicit input or the `DAST_TARGET_URL` repository variable, and verifies the origin serves traffic before scanning. It remains a reporting gate: findings are triaged from the uploaded report, a run that produces no report is flagged as an incomplete gate, and it never blocks a release on its own.

### Follow-up hardening — 15 December 2026

- Administrator recovery sets a durable passkeyEnrollmentRequired state in the same conditional credential update that consumes a recovery code and increments authVersion. Password login issues only an enrollment session while this state is set, even if stale passkey records remain after interrupted cleanup.
- Replacement enrollment checks the current database authVersion; when recovery is pending, old passkeys are cleared before the new credential is accepted. Successful enrollment clears the recovery-required state and rotates one-time recovery-code hashes.
- Administrator routes receive the shared distributed limiter as explicit route middleware. Passkey recovery and invitation acceptance have stricter quotas; passkey operations and staff management have dedicated limits; remaining administrator APIs have shared IP and credential quotas.
- Administrator invitation email validation uses a bounded character parser rather than a backtracking regular expression.
- Regression coverage verifies forced re-enrollment after recovery, bounded email validation, administrator route middleware coverage and shared IP/credential quotas.

### Follow-up hardening — 16 December 2026 (payment integrity)

- Payment reconciliation is available to the owner at `GET /api/admin/reconciliation/payments` behind `payments:reconcile` and is strictly read-only: it performs no provider call and writes nothing, so it is safe to run at any time, including during an incident. It compares the provider-verified receipts in `payment_events` — records that are only written after the provider lookup matches reference, amount and currency — against the settlement state on each order in a bounded window (`windowDays`, clamped to 1–365, default 90, at most 5000 orders per run, with a `truncated` flag when the cap is hit).
- Findings are ranked: `paid_without_receipt` is critical because an order claims settled money with no provider evidence behind it; `receipt_without_paid_order`, `orphan_receipt` and `amount_mismatch` are high; `paid_without_transaction_id` is medium; `stale_awaiting_transfer` is low and explicitly does not unbalance the report, because an abandoned transfer attempt is an operator signal rather than a loss. Output is deterministic so two runs can be diffed, and the response is `Cache-Control: no-store`.
- The dashboard surfaces the report to owners only, with a one-click read-only run and per-finding severity, so drift between the provider and the database is found by the operator instead of by a customer.

- Reconciliation findings are ranked strictly worst-first (critical, high, medium, low) before their stable identity keys, so an operator reads the worst drift first and two runs can still be diffed line by line; a regression test asserts the ordering rather than the discovery order.
- Administrator permission strings are checked against the grants that actually exist. Every guard — the route-level permission factory and the inline scope checks — must name a permission some role holds, unless it is explicitly owner-only; every delegated grant must gate a route, unless it is explicitly reserved. Adding a mistyped permission, granting a delegated role a money or staff-management permission, or letting an exception list rot now fails the suite instead of silently narrowing or widening access.
- Seller writes are counted where they happen. Every non-administrator `POST`, `PUT`, `PATCH` and `DELETE` under `/api` now shares a distributed policy (120 requests per minute per address, 240 per credential) instead of falling through to the per-instance ceiling. The policy is evaluated last so the tighter checkout (15 per 10 minutes), payment-initiation, webhook and authentication quotas still apply, and it deliberately covers writes only: a dashboard polls reads constantly, and throttling those would punish normal use without changing the cost of abuse. Regression tests assert the write quota, the untouched read path, and that checkout and administrator quotas still win.
## Accepted risk register (reviewed 16 December 2026)

The controls below are known, owned and compensated for rather than missing. Each entry names the residual risk, why it is accepted for launch, the compensating control, the owner action that would close it and the date it is re-reviewed. Anything not listed here is treated as a defect, not as accepted risk.

| # | Residual risk | Why accepted at launch | Compensating control | Closing action | Re-review |
|---|---|---|---|---|---|
| R1 | The API and the jobs connect with one database identity, so a compromised API credential is not constrained by collection. | Splitting identities needs database-side users and network rules, which cannot be created from the repository. | Every query is scoped by seller, order or session in code; administrative routes require an administrator session plus a named permission; the standard is written down in `docs/LEAST_PRIVILEGE_STANDARD.md`. | Create the read-only, application and jobs identities shown in that document and set network restrictions. | 2027-01-15 |
| R2 | No restore has been executed against a real backup yet — backups are verified with `mongorestore --dryRun`, which proves the archive parses but not that a full recovery completes. | The drill writes real customer data, so it needs a human-confirmed target and a scratch cluster. | Weekly automated backup fails loudly when the secret is missing, encrypts when a passphrase is configured, retains 90 days, and is verified before upload. The **QuickCart Restore Drill** workflow now restores the latest archive into a scratch cluster, refuses to run unless the target differs from production, counts every collection, fails when a required collection is empty or absent, and drops the scratch databases afterwards — so the drill itself is automated and its verdict is not a human's optimism. | Add `RESTORE_DRILL_URI`, run the drill once (type RESTORE), and paste the duration into `docs/BACKUP_AND_RESTORE.md`. | 2026-12-24 |
| R3 | WebAuthn is exercised in tests with a local relying party; a real authenticator has never enrolled against the production domain. | The final step needs a physical authenticator and an administrator password, which automation cannot hold. | Origin and RP ID are configuration, not code; administrator sessions require an unexpired passkey and rotate `authVersion` on recovery, so a password alone cannot reach an administrator route. The API healthcheck now reports the relying party and its comparison with the storefront, and the uptime workflow asserts that comparison every fifteen minutes, opening a `config` issue when the API advertises a domain the storefront does not serve — the exact failure that otherwise appears only inside an administrator's browser. | Enroll a passkey against the production domain, then sign in and revoke one. | 2026-12-31 |
| R4 | The OWASP ZAP baseline is a reporting gate: a run is not blocked on its output, and the latest artifact has not been triaged. | A blocking DAST gate on a reporting tool creates noise and false urgency. | The scan runs weekly and on API and deployment changes, verifies the origin answers before scanning, and flags a run with no report as an incomplete gate. | Read the latest uploaded report, file each real finding, and record accepted false positives. | 2026-12-31 |
| R5 | `MONGODB_URI` must exist as a repository secret or the weekly backup fails red. | Secrets are owner-held and cannot be provisioned from the repository. | The job fails loudly instead of silently skipping, and the uptime monitor reports a non-green workflow. | Add the secret and confirm one green backup run. | 2026-12-22 |
| R6 | Seller read traffic (product and storefront browsing, dashboard polling) is bounded only by the per-instance ceiling, so a second instance would double the effective read budget. | Distributed counting on every read adds a database round trip to the hot path for little benefit while the deployment is single-region and single-instance. | Every credential, payment, administrator, recovery, MCP **and now seller-write** path is counted in MongoDB by a named policy: mutations on any non-administrator `/api` route (products, stores, discounts, inventory, business OS) share a 120-per-minute IP quota and 240-per-minute credential quota, with the tighter checkout, payment and authentication quotas still winning because the catch-all is evaluated last. Reads keep the in-process ceiling of 1200 per minute per address. | Add distributed read quotas when a second region or instance is added, starting with the storefront listing endpoints. | 2027-03-01 |
| R7 | Refunds are recorded but not executed from the product; money movement is manual in the provider dashboard. | Automating payouts needs provider payout credentials and a reconciliation of failures that is out of scope for launch. | Recording requires a paid order, refuses to exceed the remaining refundable balance, rejects a duplicate provider reference, rolls back on a lost balance race and audits every accepted record. | Automate payout once the provider exposes a refund API with idempotency keys. | 2027-03-01 |
| R8 | Email authentication (SPF, DKIM, DMARC) is configured at the provider but unverified from this side, so transactional mail can be spoofed or land in spam. | The DNS zone is owner-held, so the records cannot be published from the repository. | Mail is sent through a single provider over an authenticated transactional API; administrator invitations and recovery codes are single-use and expire. The **QuickCart Email Authentication** workflow resolves the live SPF, DKIM and DMARC records weekly for the domain named in the `EMAIL_DOMAIN` variable. It fails — and opens an `email` issue naming the exact record — on a missing record, a `+all` SPF, a second SPF record, an over-limit lookup count, a revoked DKIM key or `p=none`. It distinguishes a zone we control from a platform or freemail sender (`*.vercel.app`, `github.io`, `gmail.com` and friends): those domains cannot be authenticated by us, so the run reports the sender decision rather than failing weekly on a record nobody can publish. The verdict is computed from DNS answers by a tested parser, so it cannot report a domain as configured because a setting exists in a dashboard. | Set `EMAIL_DOMAIN` to a domain the owner controls, send from it, and publish the records the check asks for. | 2026-12-24 |
| R9 | Two personal access tokens were exposed in plaintext during development chat and must be treated as compromised. | Rotation is owner-held. | Nothing in the repository or the deployment depends on a personal token; all runtime secrets live in the hosting environment. | Revoke both tokens in GitHub settings and confirm no workflow uses a personal token. | Immediate |
| R10 | Alerting is limited to workflow failures and the uptime monitor; there is no 24/7 on-call rotation. | A launch-stage product cannot staff a rotation. | The uptime probe runs on a schedule and opens a tracking issue on failure, closing it on recovery; reconciliation surfaces silent payment drift. | Add an on-call rota and page a human once traffic justifies it. | 2027-03-01 |

Accepted risk is re-reviewed at each date above, and any entry whose closing action is complete is deleted rather than kept as history. A new finding that is not in this table must be fixed or added here with an owner and a date before release.
