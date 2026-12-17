/**
 * Browser origin policy.
 *
 * Two things depend on this list: CORS (which origin may read a response) and the
 * preview deployments a reviewer can test. Both are configuration that erodes
 * silently — a stale domain left in the list is an origin that can read
 * authenticated responses, and a missing one breaks a preview without anyone
 * noticing until a release.
 *
 * The policy lives here rather than inline in the entrypoint so it can be tested
 * against lookalike domains: `https://quick-cart-ad3n1x.vercel.app.evil.com` must
 * not pass because it merely starts with the right text.
 */

export function createOriginPolicy({ frontendUrl = "", extraOrigins = [] } = {}) {
  const allowed = new Set(
    [
      String(frontendUrl || "").replace(/\/+$/, ""),
      "https://quick-cart-three-chi.vercel.app",
      "https://quick-cart-ad3n1x.vercel.app",
      "https://quick-cart-adeniran-victor-adebowales-projects.vercel.app",
      "https://quick-cart-git-main-adeniran-victor-adebowales-projects.vercel.app",
      "https://ad3n1x.github.io",
      "http://localhost:5173",
      "http://localhost:4173",
      ...extraOrigins
    ].filter(Boolean)
  );

  // Preview deployments for this repository follow two host shapes, because the
  // project has been served from both an account-scoped and a team-scoped host.
  // Both patterns are anchored to the whole host and the exact suffix, so a
  // lookalike that merely contains the text is rejected. The earlier single
  // pattern matched neither shape, which silently broke CORS for every preview
  // build — the kind of defect a browser reports as "failed to fetch".
  const previewPatterns = [
    /^https:\/\/quick-cart-[a-z0-9-]+-ad3n1x\.vercel\.app$/i,
    /^https:\/\/quick-cart-[a-z0-9-]+-adeniran-victor-adebowales-projects\.vercel\.app$/i
  ];

  function isAllowedOrigin(origin) {
    // A missing Origin header is not a browser cross-origin request: native clients,
    // curl and server-to-server calls send none. CORS only constrains browsers.
    if (!origin) return true;
    const value = String(origin).trim();
    return allowed.has(value) || previewPatterns.some(pattern => pattern.test(value));
  }

  return { allowedOrigins: [...allowed], isAllowedOrigin };
}
