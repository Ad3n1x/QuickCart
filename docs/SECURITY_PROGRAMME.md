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

The rate limiter still protects selected routes rather than every endpoint. The current implementation does not replace edge WAF/DDoS services, and proxy trust must match the actual hosting topology. Concurrent payment initialization now uses an atomic expiring application-level claim; a provider-supported idempotency key remains desirable to cover uncertain external outcomes and retries after lock expiry. Independent passkey/recovery-flow staging validation, central security alerting, full route-by-route tenant tests, provider-specific webhook event-ID validation and live backup restoration remain incomplete. A bounded, owner-only provider reconciliation endpoint and a Render Cron-compatible job entry point are now implemented; the hosted 15-minute schedule still requires Render configuration, and live ALATPay behavior requires production verification.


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


## MVP risk acceptance — 17 December 2026

The following constraints are accepted for the MVP, not represented as completed controls. The owner must review them by **17 March 2027**, or earlier after a material security incident, a major architecture change, or a significant increase in transaction volume.

| Accepted risk | MVP boundary and compensating control | Review trigger |
|---|---|---|
| One shared runtime database identity across API components | The API components share one least-privilege runtime identity scoped to the `quickcart` database. This does **not** include backup jobs: backups use a separate read-only identity. No Atlas project-owner, database-admin or other administrative credential may be placed in application or deployment runtime configuration. | Split runtime identities by service when independent scaling, trust boundaries or operational volume justify it; review by 17 March 2027. |
| In-memory ceiling for public storefront reads (36 routes) | The existing bounded in-process ceiling is accepted for these public read paths; a database round-trip on every hot read is not required for the MVP. This is not a tenant authorization control and does not replace endpoint-specific limits or edge protections. | Reassess if traffic distribution, abuse, multi-instance scaling or resource exhaustion shows the per-process ceiling is insufficient. |
| Single owner administrator, no second break-glass approver | One owner account remains the sole highest-privilege administrator for the MVP. Passkey-only admin access, required authenticator user verification, recovery-code controls and audit events remain mandatory. Recovery must be tested and owner contact/recovery procedures documented. | Add an independently controlled second approver before multiple operators, staff access expansion or material payment volume. |
| No WAF or dedicated bot-management service | The MVP relies on application rate limits, platform protections, monitoring and provider controls. This leaves residual exposure to distributed automation and volumetric abuse; it is not claimed to be equivalent to a WAF. | Reassess before a public traffic campaign, sustained abuse, or meaningful growth in public checkout volume. |

Acceptance is time-bounded and does not waive legal, privacy, payment-provider or platform requirements. Record the reviewer, evidence and any changed decision at the next review.

## External production verification — operator-owned gates

These checks require the relevant provider consoles or production authenticator and cannot be proven by repository tests:

1. **Atlas identities:** create a runtime user with only `readWrite` on `quickcart`; create a distinct backup user with only read access to `quickcart`; ensure no database-admin/project-owner credential is present in Render, Vercel, GitHub Actions or application configuration. The backup workflow consumes `MONGODB_BACKUP_URI`, not the runtime URI.
2. **Atlas network access:** allow only actual API egress and required operator/CI sources. The Render API's outbound path is the relevant application egress; paid Render static outbound IPs can be allowlisted. Vercel serverless egress is not inherently static, so do not add a broad Vercel range merely because the frontend is hosted there. Confirm every real connector before removing existing entries.
3. **Production passkeys:** set `ADMIN_WEBAUTHN_RP_ID` to the exact production frontend hostname (hostname only) and `ADMIN_WEBAUTHN_ORIGIN` to the exact HTTPS origin (scheme plus hostname, no path). Complete a real production login with the enrolled authenticator and confirm its user-verification flag satisfies the server's required policy. A passing unit test is not production evidence.
4. **Secret rotation:** rotate `JWT_SECRET`, `ADMIN_JWT_SECRET`, `RATE_LIMIT_HASH_SECRET` (random, at least 32 characters) and `ALATPAY_WEBHOOK_SECRET` at their issuing/configuration points, then update all relevant environments as one coordinated rollout. Verify old values are no longer accepted; never paste secret values into issues or chat.
5. **Brevo sender DNS:** publish and verify the exact SPF and DKIM records Brevo supplies for the configured sender domain, then publish a DMARC policy aligned with that domain. Send test verification messages to multiple mailbox providers and inspect authentication results and spam placement.
6. **DAST:** download the latest OWASP ZAP artifact from Actions, read the complete report, classify findings, fix or formally accept each actionable injection, transport and information-disclosure finding, and rerun against the same production-like target. A green workflow only means the scan ran; it is not a triaged pass.
7. **Restore drill:** execute the scratch-database procedure in `docs/BACKUP_AND_RESTORE.md`, record collection counts and elapsed recovery time, and confirm the scratch database is dropped. Until this is recorded, restore readiness remains unverified.

Do not mark these gates complete based on documentation alone.


### DAST triage record — 17 December 2026

The latest OWASP ZAP passive baseline (workflow run `50014444860`, main commit `c18fc3f`) has been reviewed and classified in `docs/DAST_TRIAGE_2026-12-17.md`. It reported zero High findings, four Medium alert types, four Low alert types and nine Informational alert types. The security branch narrows the frontend CSP, removes the broad static-site CORS response and adds COOP. The DAST gate remains **triaged, remediation in progress — not yet a verified pass** until a new deployed scan confirms the changes and HSTS on the root and service-worker responses.
