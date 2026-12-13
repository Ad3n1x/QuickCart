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
- Product, order, discount and Business OS operations use the selected seller-owned store as their tenant boundary.
- Guest checkout remains available; an invalid supplied customer token is rejected rather than silently downgraded to guest checkout.
- Regression tests cover role separation, account suspension, session revocation, administrator revocation and cross-seller store selection.

## Deployment compatibility

The new issuer and audience requirements intentionally invalidate previously issued seller, customer and administrator access tokens. Users must sign in again after the change is deployed.

## Remaining work before production security sign-off

- Run and pass all CI checks and the complete backend test suite.
- Add end-to-end negative tests for cross-tenant access across every seller resource and MCP tool.
- Verify ALATPay callback handling against provider documentation and replay scenarios.
- Add distributed rate limiting for authentication, OTP, checkout and public endpoints.
- Review all MCP token scopes, expiry, revocation and write-confirmation flows.
- Confirm MongoDB credentials use least privilege and network access restrictions.
- Confirm backups, restore drills, alerting and incident-response procedures.
- Perform an independent security review or penetration test.

## Important

This document describes the branch implementation and outstanding verification. It is not a claim that QuickCart has completed an independent penetration test or received a security certification.
