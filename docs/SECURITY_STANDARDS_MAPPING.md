# QuickCart Security Standards Mapping

This document maps security work to recognised frameworks. It is an implementation roadmap and evidence index, not a certification, audit opinion or claim that every control is complete.

## Standards and how QuickCart uses them

| Standard or guidance | QuickCart use | Current position |
|---|---|---|
| NIST Cybersecurity Framework 2.0 | Overall governance, risk identification, protection, detection, response and recovery programme | Security catalogue and response runbook exist; provider evidence, risk owners, metrics and recurring reviews still need operating ownership |
| NIST SP 800-207 | Zero Trust architecture | Seller, buyer and administrator roles have separate JWT audiences, current-account checks and session-version revocation in the security branch; MFA and complete resource-level verification remain |
| Least privilege / deny by default | Minimise authority for users, services, integrations, database identities and operators | Requirements are defined in LEAST_PRIVILEGE_STANDARD.md; current role and tenant foundations exist, but full route-level tests, granular support/admin roles and collection-level database grants remain |
| NIST SP 800-63B-4 | Authentication and authenticator assurance | Administrator WebAuthn passkeys with required user verification and one-time recovery codes are implemented in source; staging validation, operator break-glass, seller passkeys and broader step-up coverage remain |
| OWASP ASVS 5.0.0 | Application security verification baseline | Target Level 2 for the application, with selected Level 3 requirements for admin, payment and integration boundaries; no formal ASVS assessment has been completed |
| OWASP API Security Top 10:2023 | API abuse, object-level authorization and data exposure review | Zero Trust checks and focused tests exist; a route-by-route BOLA/IDOR test inventory is still required |
| OWASP Top 10:2025 | Application risk awareness | Used as a threat checklist; not a substitute for ASVS verification |
| NIST SSDF 1.1 | Secure software development lifecycle | Source checks, dependency audit, secret scanning and dependency update automation are configured in the security branch; release provenance and full developer policy enforcement remain |
| SLSA 1.2 | Build and artifact supply-chain integrity | Planned for a release pipeline; no SLSA provenance claim is made |
| CIS Controls v8.1 | Prioritised operational safeguards | Used as an infrastructure and operating checklist; requires evidence from GitHub, hosting and database settings |
| CSA Cloud Controls Matrix 4.1 | Cloud service and shared-responsibility assessment | Used to assess Vercel, Render, MongoDB and other service responsibilities; provider configuration is not verified by repository code |
| ISO/IEC 27001:2022 | Organisation-wide information security management | Long-term governance target; QuickCart has not established or certified an ISO 27001 ISMS |
| PCI DSS 4.0.1 | Payment-card data security, where in scope | Applicability must be confirmed from the final payment data flow and provider/acquirer responsibilities; no PCI DSS compliance claim is made |
| NIST SP 800-61 Rev. 3 | Incident response | Initial QuickCart incident runbook exists; exercises, notification decisions and tested recovery remain |
| CISA Secure by Design | Secure defaults and vendor responsibility | Used as a product engineering principle; requires ongoing product and operational evidence |

## Controls implemented in the current security branch

- Separate seller, buyer and administrator token audiences, accepted algorithm and issuer validation, live account revalidation and session-version revocation.
- Shared database-backed limits for selected authentication, recovery, checkout, payment, customer-order and MCP paths.
- Additional account-identifier limits for authentication and recovery requests, and credential-based limits for MCP connections. Identifiers and credentials are hashed before becoming rate-limit keys.
- Recovery from a concurrent first-write collision in the shared rate-limit bucket.
- Fail-closed authentication when the account-verification database is unavailable, with a service-unavailable response rather than an incorrect invalid-password response.
- Server-to-server payment verification, amount/reference/currency checks and conditional paid-state updates.
- Reuse of an existing unexpired ALATPay virtual-account instruction on payment retries, plus a guard against overwriting an order that became paid while payment initialization was in progress.
- Atomic, expiring payment-initialization claims prevent concurrent retries from creating multiple provider virtual accounts; provider requests have bounded timeouts and release the claim on failure.
- Payment references use cryptographically secure random bytes rather than `Math.random()`.
- Automated CodeQL, dependency review, dependency vulnerability audit and Gitleaks scanning in GitHub Actions.
- Private vulnerability reporting guidance, code ownership and initial incident response/recovery procedures.
- Regression tests for rate-limit quotas, shared-bucket races, account-verification outages and provider-verified payment callbacks.

## Controls that still require implementation or external evidence

### Product engineering
- Extend phishing-resistant passkeys to seller accounts and add step-up authentication for high-impact actions; validate administrator recovery codes and operator break-glass procedures in staging.
- Complete route-by-route negative authorization tests for every seller, customer, admin and MCP operation.
- Comprehensive MCP per-tool scope and write-confirmation integration tests.
- Verified payment-provider webhook signing support if the provider offers it, plus replay, concurrency, refunds, reversals, chargebacks and settlement reconciliation.
- Centralized security event collection and alerting with retention and access controls.
- A documented SSRF review for all URL import, image fetch, webhook and outbound-request features.
- DAST and fuzz testing against an isolated staging environment.

### Provider and operational configuration
- GitHub secret scanning and push protection, branch protection/rulesets, required reviews and required CI checks.
- Verify that the CodeQL, dependency review and secret-scan workflows run successfully on the current commit.
- Vercel and Render project/member permissions, environment separation, secret access and deployment protections.
- MongoDB least-privilege database roles, network access restrictions, encryption/backup settings and point-in-time recovery.
- Successful backup restoration in an isolated environment, with approved RPO/RTO targets.
- Payment-provider production configuration and reconciliation procedures.
- Independent security review or penetration testing before treating the programme as production-assured.

## Evidence rules

A control is only marked **implemented** when the code or configuration exists. It is marked **tested** only when an identified test or verification run passes on the exact commit. It is marked **operationally verified** only when the live provider setting, runbook exercise or external evidence has been inspected. An item is not considered certified unless an authorised independent certification process has been completed.


### Rate-limit identifier protection

Rate-limit bucket identifiers use HMAC-SHA-256 with a server-side secret. Configure `RATE_LIMIT_HASH_SECRET` as a random secret of at least 32 characters in every API environment. If it is omitted, the application may use the existing `JWT_SECRET` or `ADMIN_JWT_SECRET` as a compatibility fallback; if no sufficiently long secret is available, protected rate-limited routes fail closed with HTTP 503. Do not reuse this secret outside the application or expose it in logs. The HMAC key should be rotated as a coordinated deployment because rotation resets the ability to address existing rate-limit buckets.


### Dependency review availability

The GitHub Dependency Review action is not enabled in this repository because GitHub's Dependency Graph feature is currently unavailable to the connected repository configuration. The workflow therefore runs a full `npm audit --audit-level=high` against an ephemeral lockfile on every push and pull request instead of reporting a guaranteed configuration failure. Enable Dependency Graph in repository security settings and restore the Dependency Review job when the feature is available. The npm audit does not claim to provide every capability of GitHub Dependency Review.
