# QuickCart DAST triage — 17 December 2026

## Scan provenance

- Scanner: OWASP ZAP Baseline (passive).
- Workflow run: `50014444860`, main commit `c18fc3fc92e590eae046f098f9a1261bb7852329`.
- Target: `https://quick-cart-ad3n1x.vercel.app/`.
- Artifact: `quickcart-zap-baseline-report`, SHA-256 `a4d07a329aa4d874c9a0dd670c7e0e8b1d43c0602a2182b79efa17cd7a267f27`.
- Result: zero High, four Medium alert types, four Low alert types and nine Informational alert types. This is a completed scan, not a clean DAST pass.

## Medium findings

| Finding | Triage | Remediation / status |
|---|---|---|
| CSP directive with no fallback — `form-action` | Real policy gap. `form-action` does not inherit `default-src`, and the prior policy allowed forms to any HTTPS destination. | Changed to `form-action 'self'` in this branch. Regression-test signup, checkout and other forms in the deployed preview. |
| CSP wildcard / broad sources | Scheme-wide HTTPS sources for styles, fonts, connections, images and media trust more origins than necessary. | Narrowed styles to self + Google Fonts CSS, fonts to self/data + Google Fonts static origin, and connections to self + the QuickCart Render API. HTTPS image/media sources remain temporarily for externally hosted storefront content; assess a controlled image proxy or host allowlist before removing them. |
| CSP `style-src 'unsafe-inline'` | Weakens style injection protection but does not enable inline JavaScript. Removing it without migrating current inline style attributes/elements may break the UI. | Retained temporarily as a compatibility item. Migrate inline styling to classes/nonces/hashes and remove it in a separate tested change. |
| Cross-domain misconfiguration | ZAP observed `Access-Control-Allow-Origin: *` on public Vercel HTML, robots and sitemap responses. It did not demonstrate authenticated data exposure; API CORS is separately configured. | Set the static frontend response to the canonical QuickCart origin in this branch. Confirm the deployed header and independently verify API CORS. |

## Low findings

| Finding | Triage | Remediation / status |
|---|---|---|
| COEP missing | No exploit demonstrated. `require-corp` can block legitimate seller images, fonts and embedded resources. | Not enabled blindly. Revisit after external asset origins and CORP/CORS compatibility are inventoried. |
| COOP missing | Browser isolation improvement for the application document. | Added `Cross-Origin-Opener-Policy: same-origin`. Regression-test payment and identity flows that open cross-origin windows. |
| HSTS missing on root and service worker | Important transport-hardening signal. The repository already configures HSTS globally in `vercel.json`, but the scan still observed it missing on `/` and `/sw.js`. | Not closed until the deployed root and service-worker responses are checked. Correct the edge/header configuration if either lacks HSTS. |
| Unix timestamp disclosure | Two old timestamp literals were found in the minified JavaScript bundle; they are historical values, not credentials or current operational timestamps. | Low/no sensitive disclosure identified; recheck after the next production build. |

## Informational findings

- Browser storage contained `qc_order_reset_v1=done` in localStorage and `qc_landing_y=0` in sessionStorage. These are UI-state flags, not authentication tokens, secrets or customer records.
- Cache-control observations (`public, max-age=0, must-revalidate`) applied to public HTML, robots and sitemap responses; no private account/order response was identified in this report.
- The `Age` header reflects normal CDN caching.
- Missing Sec-Fetch request headers came from scanner-generated requests; they are browser request metadata, not response headers the server should synthesize.
- “Storable but non-cacheable” applied to public static content; no private response was identified.

## Release decision

No High findings or demonstrated injection, authenticated data disclosure or payment-state manipulation were reported. The Medium CSP/CORS findings have targeted source changes in this branch, but they require deployment and a fresh scan. HSTS remains unverified at the deployed edge. The DAST gate is therefore **triaged, remediation in progress — not yet a verified pass**.

After deployment, rerun the same baseline against the canonical production origin. Close this triage only when the new report confirms the changes are live, HSTS is present on both `/` and `/sw.js`, and every actionable injection/transport/disclosure finding is closed or explicitly accepted with an owner and review date.
