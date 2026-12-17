# Security Policy

## Reporting a vulnerability

Please report suspected security vulnerabilities privately by emailing **adenix271@gmail.com** with the subject line `QuickCart Security Report`.

Do not publish an unpatched vulnerability in a public issue, pull request, social post or discussion. Do not include passwords, live access tokens, payment credentials, customer records or other real user data in the report.

Useful reports include:
- The affected QuickCart component and version or commit.
- A concise description of the security impact.
- Reproduction steps using accounts and data you own or have permission to test.
- Relevant request/response excerpts with credentials and personal information removed.
- Any safe mitigation already identified.

Please avoid actions that disrupt service, access another person's account or data, alter real orders or payments, or perform destructive testing against production.

## Scope and response

The primary scope is the QuickCart application, its official APIs and the security-sensitive integrations maintained in this repository. Provider dashboards and third-party systems should be reported to their respective owners.

Reports are reviewed for validity, impact and affected versions. A fix, disclosure timeline and any user notification are determined after triage. A report is not a guarantee of a bounty or a particular response time.

## Supported security expectations

- Authentication and authorization must be checked on the server for every protected operation.
- Tenant-owned resources must remain scoped to their owner.
- Payment state must be derived from verified provider data, never from browser-supplied status.
- Secrets must not be committed to the repository or copied into public issues and logs.
