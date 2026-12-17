# QuickCart Security Evidence

**What this is:** an index of every claimed control, the file that implements it, and the test or workflow that proves it — plus an explicit list of what is *not* covered. It exists so a reviewer can check the claim instead of trusting it. It is not a certification, an audit opinion, or a pen-test report.

**What this is not:** a dashboard, a score, or a promise. Where evidence does not exist, the row says so.

Last regenerated: 2026-12-17. Every row marked **Verified** can be re-run with the command in [Re-running the evidence](#re-running-the-evidence).

Legend — **Verified**: an automated check fails if this regresses. **Unproven**: implemented, but needs an owner action (a secret, a cluster, a real authenticator) before anyone can call it done. **Open**: not implemented.

---

## 1. Identity and administrator protection

| Control | Status | Evidence |
|---|---|---|
| Administrator sign-in requires a passkey, not just a password | Verified | `server/src/routes/admin.js` (password step returns `passkeySetupRequired` / `passkeyRequired`), `tests/unit/admin-auth.test.js` |
| Recovery forces re-enrolment and invalidates old passkeys | Verified | `authVersion` rotation + `passkeyEnrollmentRequired`; `tests/unit/admin-auth.test.js` |
| Sessions are invalidated on password change and suspension | Verified | `tests/unit/zero-trust-auth.test.js` ("admin access is invalidated after the stored password-change time") |
| Administrator tokens are short-lived and audience-separated | Verified | `server/src/middleware/auth.js`: admin 4h, seller 7d, customer 14d, distinct issuers/audiences; `tests/unit/zero-trust-auth.test.js` |
| Granular permission enforcement per administrator role | Verified | `server/src/middleware/admin-permissions.js` + `tests/unit/admin-permission-integrity.test.js` (every guard must name a permission a role holds, or be declared owner-only) |
| Negative authorization matrix for every administrator route | Verified | `tests/unit/admin-route-authorization.test.js` |
| Account lockout and abuse controls on credential endpoints | Verified | Auth policy 10/window per address, 30 per account; `tests/unit/rate-limit.test.js` |
| Production WebAuthn relying party matches the storefront | **Verified live** | `/api/_healthcheck` → `webauthn` block; `webauthn-relying-party` job in `.github/workflows/uptime.yml` (green against production) |
| A real authenticator enrols against production | **Unproven** | Needs one passkey enrolment by the owner. Automation cannot hold the credential. |
| Re-authentication for sensitive administrator actions | **Open** | Not implemented. Refunds and staff changes rely on the session alone. |

## 2. Tenant isolation and authorization

| Control | Status | Evidence |
|---|---|---|
| A seller only touches their own store's records | Verified | `tests/unit/order-tenant-isolation.test.js`, `tests/unit/least-privilege.test.js` (read-back inside the authenticated boundary) |
| A buyer cannot read or act on another buyer's order | Verified | `tests/unit/order-tenant-isolation.test.js` ("cannot read another buyer's order status", "cannot confirm another buyer's order") |
| Seller and buyer route authorization matrices | Verified | `tests/unit/seller-route-authorization.test.js`, buyer matrix in the same suites |
| MCP credentials are scoped per tool, with negative tests | Verified | `tests/unit/mcp-tool-scope-negative.test.js`, `tests/unit/mcp-credential-negative.test.js` |
| A store with no owner store sees nothing (fail closed) | Verified | `tests/unit/least-privilege.test.js` ("discount deletion fails closed when the authenticated seller has no store") |

## 3. API and infrastructure protection

| Control | Status | Evidence |
|---|---|---|
| Distributed rate limits on credential, payment, admin, MCP paths | Verified | `server/src/middleware/rate-limit.js`, 13 named policies, `tests/unit/rate-limit.test.js` |
| Distributed limits hold under concurrency | Verified | `tests/unit/rate-limit.test.js` ("parallel requests cannot slip past a quota between reads", "recovers from a concurrent first-insert duplicate-key race") |
| Seller writes share a distributed quota | Verified | `seller-writes` policy, evaluated last so tighter quotas win |
| CSRF | Verified (structurally N/A) | There are **no cookies anywhere** (`grep -r "res.cookie\|req.cookies"` → none) and no ambient credentials: every request carries an explicit bearer token or API key, so there is no cross-site request to forge. |
| SSRF | Verified (no user-controlled egress) | Outbound calls go to fixed provider endpoints: `ALATPAY_BASE_URL` (env) and `api.brevo.com`. No code path fetches a URL supplied by a request. |
| Upload security | Verified (no uploads) | No multipart/form-data handling exists (`multer`/`formidable` absent); bodies are JSON capped at 8 MB, and payment receipts are validated string fields. |
| CORS and preview-origin restrictions | Verified | `server/src/middleware/origin.js` (anchored allowlist, lookalike hosts rejected) + `tests/unit/origin-policy.test.js`. **Defect found and fixed:** the previous pattern matched neither real preview host shape (`quick-cart-<ref>-ad3n1x.vercel.app`), so preview builds were silently blocked by CORS. |
| Security headers (CSP, HSTS, nosniff, frame-deny) | Verified | `api/index.js` header middleware |
| HTTPS enforced in production | Verified | `api/index.js` rejects non-TLS forwarded requests when `NODE_ENV=production` |

## 4. Data security and recovery

| Control | Status | Evidence |
|---|---|---|
| Backups are encrypted and verified before upload | Verified (implementation) | `.github/workflows/backup.yml`: refuses to run without `BACKUP_PASSPHRASE`, parses the dump with `--dryRun`, encrypts, retains 90 days |
| A backup has actually been taken | **Unproven** | The workflow has **0 runs**. Needs `MONGODB_URI` + `BACKUP_PASSPHRASE` secrets, then one green run. |
| A backup has actually been restored | **Unproven** | `QuickCart Restore Drill` restores into a scratch cluster and fails on a missing/empty required collection — but it needs `RESTORE_DRILL_URI` and has not been executed. |
| Secrets are audited and rotated | **Open** | Two development tokens were exposed in chat and must be revoked. No rotation schedule exists; there is no rotation procedure to point at. |
| Least-privilege database identities | **Open** | One connection identity for API, jobs and backup. Standard written in `docs/LEAST_PRIVILEGE_STANDARD.md`; Atlas work not done. |

## 5. Payment and transaction integrity

| Control | Status | Evidence |
|---|---|---|
| Webhook signature verified over the exact raw body | Verified | `tests/unit/payment-security.test.js` ("requires canonical Base64 HMAC and the exact raw body") |
| Webhook replay resistance | Verified | Receipt `_id` is `alatpay:<transaction>:<status>`, so a replayed callback is a no-op; "duplicate payment callbacks cannot downgrade or reapply a paid state" |
| Concurrent callbacks cannot double-apply | Verified | Same suite, duplicate + concurrency cases; `tests/unit/rate-limit-guards.test.js` |
| Order is marked paid only after provider verification matches | Verified | "marks an order paid only after matching provider verification", amount-mismatch and transaction-identity cases |
| Duplicate transaction prevention | Verified | Single virtual account reused per order; "retries reuse an unexpired virtual account", "concurrent payment initialization requests create only one provider account" |
| Payment state transitions cannot go backwards | Verified | "duplicate failed callbacks cannot repeatedly apply a terminal payment state" |
| Refunds are append-only, balance-checked and audited | Verified | `server/src/routes/admin-refunds.js`, `tests/unit/admin-refund-record.test.js` |
| Reconciliation report (records vs provider) | Verified | `server/src/services/reconciliation.js`, 17 tests |
| Reconciliation **alerts** when records disagree | Verified | `.github/workflows/reconciliation.yml` (daily) + `server/src/services/reconciliation-alert.js`, 8 tests: critical on money without a receipt, warning on disagreement or truncation, silence on clean days |

## 6. Threat detection and incident response

| Control | Status | Evidence |
|---|---|---|
| Administrator audit trail | Partial | `admin_audit_events` records refunds, staff changes, support replies. Not every sensitive action is covered, and the collection is mutable by anyone with database access. |
| Centralised security event collection | **Open** | Events live in the application database and workflow logs. There is no aggregation pipeline or retention policy. |
| Suspicious login detection | **Open** | Lockout and rate limits exist; nothing scores or detects patterns. |
| Administrator activity alerts | **Open** | Audit events are written, not watched. |
| MCP token abuse detection | **Open** | Scopes are enforced; usage is not monitored per token. |
| Transaction anomaly detection | Partial | Reconciliation detects *inconsistency*, not unusual volume or amount patterns. |
| Tamper-resistant audit logging | **Open** | Audit documents are ordinary records; an operator with database write access could alter them. Real WORM storage or hash-chaining is not implemented. |
| Incident response workflow | Partial | `docs/SECURITY_OPERATIONS.md` documents first response; the automated parts are uptime and reconciliation issues. No escalation rota. |
| Automated containment | **Open** | No automatic suspension or token revocation on a confirmed threat. |

## 7. Supply chain and deployment security

| Control | Status | Evidence |
|---|---|---|
| CodeQL static analysis | Verified | `.github/workflows/security-analysis.yml` (`security-extended`, PR + weekly); latest `main` run green |
| Dependency vulnerability gate at high severity | Verified | Same workflow: `npm audit --audit-level=high` fails the build |
| Secret scanning | Verified | Gitleaks job; latest `main` run green |
| Software bill of materials | Verified | `sbom` job generates CycloneDX from the lockfile, fails on an empty component list, uploads a 90-day artifact |
| GitHub Actions least privilege | Verified | `scripts/verify-project.mjs` fails when any workflow omits `permissions:`, requests `write-all`, or uses `pull_request_target` |
| Security regression tests are a release gate | Verified | `npm run check` (83 pinned invariants) and `npm test` run on every PR; `main` requires green checks with 0 approvals |
| DAST | Partial | OWASP ZAP baseline runs weekly and on API changes, but is a **reporting** gate; the latest artifact has not been triaged (the sandbox that wrote this cannot download artifact blobs). |
| Signed build artifacts / protected deployment environments | **Open** | Pages deploys from `main` with no environment protection or artifact signing. |

## 8. Independent verification

| Item | Status | Note |
|---|---|---|
| OWASP ASVS 5.0 assessment | **Not performed** | `docs/SECURITY_STANDARDS_MAPPING.md` maps work to frameworks; it is a roadmap, not an assessment. |
| OWASP Top 10 coverage | Partial | Covered in the same mapping document; no independent walkthrough. |
| Penetration test | **Not performed** | Cannot be self-issued. An authorised test against the production API and storefront is the only way to close this. |
| Database security assessment | **Open** | Depends on the identity split above. |
| Recovery and resilience testing | **Unproven** | Depends on executing the restore drill. |
| Production configuration review | Partial | Automated by the healthcheck (relying party, dependency readiness) and the uptime probes; not reviewed by a human. |

---

## Re-running the evidence

```bash
npm ci
npm test                     # 35 suites: tenant isolation, payments, permissions, rate limits, origins, recovery
npm run check                # 84 pinned invariants, including workflow permissions and the SBOM job
npm run check:email-auth -- --domain <your-domain>   # live SPF/DKIM/DMARC verdict
```

On GitHub: **Actions → QuickCart Security Analysis** (CodeQL, audit, secrets, SBOM, tests), **QuickCart Uptime Monitor** (availability + relying party), **QuickCart Payment Reconciliation** (daily records check), **QuickCart Database Backup** (weekly, encrypted), **QuickCart Restore Drill** (manual, proves recovery).

## The five things only the owner can do

1. Add `MONGODB_URI` and `BACKUP_PASSPHRASE`, then run the backup once.
2. Add `RESTORE_DRILL_URI` (scratch cluster) and run the drill once; paste the duration into `docs/BACKUP_AND_RESTORE.md`.
3. Enrol one passkey on the production domain.
4. Revoke the two tokens that leaked into chat, and rotate anything they touched.
5. Split the Atlas identities and restrict network access per `docs/LEAST_PRIVILEGE_STANDARD.md`.

Everything else on this page is either verified by an automated check that fails on regression, or listed as **Open** so nobody mistakes silence for safety.
