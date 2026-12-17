/**
 * WebAuthn relying-party configuration.
 *
 * A passkey is bound to a relying-party ID, and the browser refuses to use a
 * credential whose RP ID is not a registrable suffix of the page's origin. The
 * failure mode we care about is the one that only appears in production: the
 * server is configured with `localhost`, or with a placeholder storefront URL,
 * and every administrator enrolment then fails at the browser with an opaque
 * error while nothing in the logs says why. Local tests pass because they use
 * the same default.
 *
 * This module answers, in one place and without touching the network, whether
 * the configured relying party matches the storefront administrators actually
 * use. The healthcheck reports it so the uptime probe can assert it on every
 * scheduled run, which is the closest we can get to verifying the production
 * domain without a real authenticator.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value) {
  try {
    return new URL(String(value || ""));
  } catch {
    return null;
  }
}

/**
 * @param {{origin?: string, rpId?: string, storefrontUrl?: string}} config
 * @returns {{configured: boolean, ok: boolean, origin: string, rpId: string,
 *            storefrontHost: string, originHost: string, secure: boolean,
 *            problems: string[]}}
 */
export function describeWebAuthnConfig({ origin, rpId, storefrontUrl } = {}) {
  const originUrl = parseUrl(origin);
  const storefront = parseUrl(storefrontUrl);
  const problems = [];

  const originHost = originUrl ? originUrl.hostname : "";
  const storefrontHost = storefront ? storefront.hostname : "";
  const relyingParty = String(rpId || "").trim().toLowerCase();
  const secure = Boolean(originUrl && (originUrl.protocol === "https:" || LOCAL_HOSTS.has(originHost)));

  if (!originUrl) problems.push("the origin is not a valid URL");
  if (!storefront) problems.push("the storefront URL is not a valid URL");
  if (!relyingParty) problems.push("the relying-party ID is empty");
  if (originUrl && !secure) problems.push("the origin is not HTTPS and is not a local development host");
  if (originUrl && originUrl.pathname && originUrl.pathname !== "/") problems.push("the origin must not contain a path");
  if (originUrl && relyingParty && originHost !== relyingParty) {
    problems.push("the relying-party ID (" + relyingParty + ") does not match the origin host (" + originHost + ")");
  }
  if (originHost && storefrontHost && originHost !== storefrontHost) {
    problems.push(
      "the relying-party origin (" + originHost + ") does not match the storefront host (" + storefrontHost +
      "); administrators would enrol against a domain their browser does not serve"
    );
  }

  return {
    configured: Boolean(originUrl && relyingParty),
    ok: problems.length === 0,
    origin: originUrl ? originUrl.origin : String(origin || ""),
    rpId: relyingParty,
    originHost,
    storefrontHost,
    secure,
    problems
  };
}
