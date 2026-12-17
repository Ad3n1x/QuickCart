# QuickCart DAST triage — 17 December 2026

## Scan provenance

- Scanner: OWASP ZAP Baseline (passive).
- Workflow run: `50014444860` on `main`, commit `c18fc3fc92e590eae046f098f9a1261bb7852329`.
- Target: `https://quick-cart-ad3n1x.vercel.app/`.
- Artifact: `quickcart-zap-baseline-report`, SHA-256 `a4d07a329aa4d874c9a0dd670c7e0e8b1d43c0602a2182b79efa17cd7a267f27`.
- Result: 0 High, 4 Medium alert types, 4 Low alert types, 9 Informational alert types. The scan completed; this is not a clean DAST pass.

## Medium findings

| Finding | Assessment | Action / status |
|---|---|---|
| CSP directive without fallback — `form-action` | Real policy gap: `form-action` has no `default-src` fallback and was explicitly allowing all HTTPS form destinations. | Changed to `form-action 'self'` in the security branch. Validate signup, checkout and all forms in the deployed preview. |
| CSP wildcard / broad sources | Policy used scheme-wide HTTPS sources for styles, fonts, connections, images and media. This is broader than necessary and increases the set of origins trusted by the browser. | Narrowed styles to self + Google Fonts CSS, fonts to self/data + Google Fonts static origin, and connections to self + the QuickCart Render API. HTTPS image/media sources remain temporarily because storefront content can reference externally hosted media; assess a controlled image proxy/host allowlist before removing them. |
| CSP `style-src 'unsafe-inline'` | Weakens style injection protections, but does not enable inline JavaScript. Removing it without migrating inline style attributes/elements can break current UI rendering. | Retained temporarily as a documented compatibility item. Migrate inline styling to classes/nonces/hashes and remove it in a separate tested change. |
| Cross-domain misconfiguration | ZAP observed `Access-Control-Allow-Origin: *` on public Vercel HTML, robots and sitemap responses. These are public static resources; the report did not demonstrate authenticated data exposure. The API separately enforces its own origin allowlist. | Set the static frontend response to the canonical QuickCart origin in the security branch. Confirm the deployed header and ensure API CORS remains independently restricted. |

## Low findings

| Finding | Assessment | Action / status |
|---|---|---|
| COEP missing | No evidence of an exploit. `require-corp` can block legitimate cross-origin seller images, fonts and other embedded resources. | Not enabled blindly. Review after media/font origins are inventoried and served with compatible CORS/CORP headers. |
| COOP missing | Useful browser isolation for the application document. | Added `Cross-Origin-Opener-Policy: same-origin` in the security branch. Regression-test any payment or identity flows that open cross-origin windows. |
| HSTS missing on root and service worker | Important transport-hardening signal. The repository already configures HSTS globally in `vercel.json`, but the scan still observed it missing on `/` and `/sw.js`. This discrepancy is not considered closed until the deployed response headers are checked. | Verify the production root and service-worker responses after deployment; correct the edge/header configuration if either lacks HSTS. |
| Unix timestamp disclosure | Two old timestamp values were found in the minified JavaScript bundle. They map to historical dates and are not credentials or current operational timestamps. | Informational/low; no sensitive disclosure identified. Recheck after the next production build. |

## Informational findings

- Browser storage contains `qc_order_reset_v1=done` in localStorage and `qc_landing_y=0` in sessionStorage. These are UI-state flags, not authentication tokens, secrets or customer records.
- Cache-control observations (`public, max-age=0, must-revalidate`) applied to public HTML, robots and sitemap responses. This permits revalidation and is not evidence that private account or order responses are cached.
- The `Age` header reflects normal CDN caching.
- Missing Sec-Fetch request headers were observed on scanner-generated requests; these are request metadata normally supplied by browsers, not response security headers the server must synthesize.
- “Storable but non-cacheable” applied to public static content; no private response was identified in this report.

## Release decision

The scan found no High findings and did not demonstrate injection, authenticated data disclosure or payment-state manipulation. However, the Medium CSP and CORS findings require the branch changes and a fresh scan. HSTS must be verified at the deployed edge. Therefore the DAST gate is **triaged, remediation in progress — not yet a verified pass**.

After deployment, rerun the same ZAP baseline against the canonical production origin. Close this triage only when:
1. The new report confirms the form-action, CORS and narrowed CSP changes are live.
2. No actionable injection, transport or disclosure findings remain, or any residual is explicitly accepted with owner and review date.
3. HSTS is present on both the document root and `/sw.js`.
4. The report artifact and resulting disposition are retained with the release record.
