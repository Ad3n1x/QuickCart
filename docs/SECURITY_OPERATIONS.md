# QuickCart Security Operations Runbook

This runbook is the initial incident-response operating procedure. It does not replace legal advice, provider incident procedures or a tested disaster-recovery plan.

## 1. Incident priorities

| Priority | Example | Immediate objective |
|---|---|---|
| Critical | Confirmed administrator compromise, broad data exposure, payment-state manipulation | Contain access and prevent further harm |
| High | Confirmed seller account takeover, cross-tenant access, leaked production credential | Revoke affected access and determine scope |
| Moderate | Repeated abuse, isolated vulnerability without confirmed exploitation | Reduce exposure and verify remediation |
| Low | Hardening recommendation or non-exploitable finding | Track and schedule a fix |

Assign an incident owner and record all times in UTC. Do not put passwords, payment secrets or unnecessary customer data in the incident record.

## 2. First-response checklist

1. Record the first known time, detection source, affected service, current symptoms and incident owner.
2. Preserve relevant deployment, application, database and provider audit records before routine retention removes them.
3. Identify affected accounts, stores, tokens, API keys, payment references and data categories without copying unnecessary personal data.
4. Contain the affected pathway. Prefer revoking a specific credential or token over disabling unrelated customer access.
5. Rotate exposed credentials at their source, then update the relevant deployment environment. Never paste new secrets into issues, chat logs or commits.
6. Check for persistence, unauthorized role changes, new integration tokens, unexpected payment state changes and suspicious data exports.
7. Restore service only after the vulnerable path is contained and the release has passed the required checks.

## 3. QuickCart-specific containment

### Seller or buyer account compromise
- Disable or suspend the affected account using the supported account-management process.
- Reset the account credential and increment its `authVersion` so existing JWT and MCP sessions become invalid.
- Revoke individual integration tokens where possible.
- Review recent store, customer, order, address and account-change activity for unauthorized changes.
- Re-enable access only after ownership is re-established.

### Administrator compromise
- Restrict administrator access while preserving evidence.
- Rotate the administrator password and relevant signing secret if exposure is suspected.
- Increment the administrator credential `authVersion` to invalidate existing administrator sessions.
- Review administrative changes, MCP actions, recovery events and new credentials.

### Payment anomaly
- Do not manually mark an order paid based on a browser message or unverified callback.
- Compare the stored order and transaction reference with a fresh server-to-server provider verification.
- If provider verification is unavailable or inconsistent, keep the order unpaid/pending and escalate for reconciliation.
- Preserve the provider transaction reference and relevant timestamps. Do not store card numbers or payment credentials in the incident record.

### Database or cloud credential exposure
- Restrict network access to the affected database or service where operationally safe.
- Revoke and rotate the exposed credential at the source.
- Review database access logs, cloud audit events and deployment history for unexpected access.
- Verify that production, preview and development environments do not share credentials.
- Assess which data could have been accessed and follow the applicable legal and contractual notification process.

## 4. Recovery and backup verification

Backups are not considered reliable until a restore has been completed and checked in an isolated environment.

For each restore exercise, record:
- Backup source, timestamp and retention period.
- Restore environment and operator.
- Integrity checks and application-level smoke-test results.
- Missing or inconsistent records.
- Actual recovery point and elapsed recovery time.

QuickCart's Recovery Point Objective (RPO) and Recovery Time Objective (RTO) must be agreed based on business requirements and provider capabilities. Do not publish assumed targets as achieved service commitments.

## Inventory movement reconciliation

Stock adjustments and purchase-order receipts use a unique tenant-scoped movement ID. The application writes a `pending` movement reservation before changing product quantity and changes it to `applied` only after the quantity update succeeds.

If an endpoint returns a reconciliation error, or a movement remains `pending` after an interrupted request:

1. Do not retry using a new movement ID and do not manually repeat the stock adjustment.
2. Identify the movement by store ID and movement ID, then inspect its product ID, quantity, reason, reference and creation time.
3. Compare the current product stock with the last verified stock count and any related purchase-order receipt.
4. Determine from database/deployment evidence whether the quantity update happened before the interruption.
5. Reconcile the stock count and movement ledger under an authorized operator review. Preserve the original record and document the correction as a separate movement; do not silently rewrite history.
6. Mark the original movement resolved only after the quantity and ledger agree. If the evidence is inconclusive, keep it blocked and escalate.

A pending movement is deliberately fail-closed: it prevents duplicate stock application, but it is not proof that the quantity update did or did not happen. This workflow is an operator procedure; automated reconciliation is not yet implemented.

## 5. Closure and learning

Before closing an incident:
- Confirm containment and recovery with evidence.
- Identify the root cause and contributing control failures.
- Add regression tests for the failure mode.
- Track corrective actions with an owner and due date.
- Review whether customer, payment-provider, legal or regulatory notifications are required.
- Record a short post-incident review without including credentials or unnecessary personal information.

## 6. Operational controls still requiring verification

The repository cannot prove provider-side configuration. An authorized operator must separately verify GitHub branch protection and secret scanning, Vercel/Render access and environment secrets, MongoDB least-privilege roles and network restrictions, provider backup settings, and a successful restore drill.


### Global API ceiling

Named rate-limit policies cover authentication, recovery, checkout, payment, administrator and MCP paths. Paths without a named policy are bounded by one coarse in-process ceiling of 1200 requests per minute per client address that runs ahead of every `/api` route. It is deliberately approval-free to tune: set `API_GLOBAL_RATE_LIMIT` to an integer of at least 120 to change it per deployment, for example when a shared egress address such as a mobile carrier NAT legitimately carries more traffic than the default permits.

Because the ceiling is held in process memory, it is enforced per instance, not globally. It bounds unauthenticated work and abuse bursts; it is not a substitute for the MongoDB-backed distributed limits, which remain the authoritative quotas on the paths that carry them. If a deployment scales out behind a load balancer and the ceiling proves too loose or too tight in practice, the correct response is to add a named distributed policy for the offending path rather than to raise the global ceiling.

### Rate-limit identifier protection

Rate-limit bucket identifiers use HMAC-SHA-256 with a server-side secret. Configure `RATE_LIMIT_HASH_SECRET` as a random secret of at least 32 characters in every API environment. If it is omitted, the application may use the existing `JWT_SECRET` or `ADMIN_JWT_SECRET` as a compatibility fallback; if no sufficiently long secret is available, protected rate-limited routes fail closed with HTTP 503. Do not reuse this secret outside the application or expose it in logs. The HMAC key should be rotated as a coordinated deployment because rotation resets the ability to address existing rate-limit buckets.


## Payment reconciliation

An owner can request a bounded reconciliation sweep with `POST /api/admin/payments/reconcile`. The endpoint accepts an optional integer `limit` from 1 to 100 (default 50), obtains each unsettled ALATPay transaction directly from the provider, and compares transaction identity, order reference, amount and NGN currency before attempting a conditional payment-state transition. It never trusts callback status, initializes payments, issues refunds or changes fulfilment status. Outcomes distinguish reconciled, already-settled, mismatch, deferred and provider-verification errors. Run it after a provider incident or as an approved operational check; investigate every mismatch and verification error rather than manually marking an order paid. A successful HTTP response is not proof that every order reconciled.


## Scheduled payment reconciliation

The recurring job entry point is `npm run payments:reconcile` (script: `scripts/reconcile-payments.mjs`). Configure it as a Render Cron Job for the QuickCart API environment:

- **Command:** `npm run payments:reconcile`
- **Schedule:** every 15 minutes (UTC).
- **Environment:** the runtime `MONGODB_URI`, `ALATPAY_SECRET_KEY`, `ALATPAY_BUSINESS_ID`, optional `ALATPAY_BASE_URL`, and optional `PAYMENT_RECONCILIATION_BATCH_SIZE` (default 50, maximum 100).
- **Database permissions:** use the least-privilege runtime account scoped to `quickcart`; no Atlas administrator or project-owner credential is required.
- **Exit codes:** 0 means the batch completed without mismatches or provider-verification errors; 2 means one or more orders need operator review; 1 means the job could not run. Keep the Render job's run history and alert on non-zero exit codes.

The job logs order IDs and reconciliation outcomes only; it does not log customer details or provider credentials. The owner-only API endpoint remains available for an approved manual sweep. Configure the Cron Job in Render after the branch is merged/deployed; a source commit alone does not create the hosted schedule.
