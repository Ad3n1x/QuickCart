import test from "node:test";
import assert from "node:assert/strict";
import { probeProductionHeaders, selectSecurityHeaders } from "../../scripts/qa/production-header-probe.mjs";

test("production header snapshots select only the public security headers under review", () => {
  const headers = new Headers({
    "Content-Security-Policy": "default-src 'self'",
    "Access-Control-Allow-Origin": "*",
    "Strict-Transport-Security": "max-age=31536000",
    "Set-Cookie": "session=private",
    "X-Internal-Debug": "do-not-record"
  });
  assert.deepEqual(selectSecurityHeaders(headers), {
    "Content-Security-Policy": "default-src 'self'",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Credentials": null,
    "Strict-Transport-Security": "max-age=31536000",
    "Cross-Origin-Opener-Policy": null,
    "Cross-Origin-Embedder-Policy": null
  });
});

test("production header probing uses safe GETs and reports only header snapshots for root and service worker", async () => {
  const requests = [];
  const snapshots = await probeProductionHeaders("https://quick-cart-ad3n1x.vercel.app/", {
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return new Response(null, {
        status: 200,
        headers: { "Content-Security-Policy": "default-src 'self'", "Strict-Transport-Security": "max-age=31536000" }
      });
    }
  });
  assert.deepEqual(requests.map(request => new URL(request.url).pathname), ["/", "/sw.js"]);
  assert.ok(requests.every(request => request.options.method === "GET" && request.options.redirect === "follow"));
  assert.deepEqual(snapshots.map(snapshot => snapshot.status), [200, 200]);
  assert.deepEqual(snapshots[0].headers, snapshots[1].headers);
});

test("production header probe rejects non-HTTPS and non-origin targets", async () => {
  await assert.rejects(probeProductionHeaders("http://example.test/"), /bare HTTPS origin/);
  await assert.rejects(probeProductionHeaders("https://example.test/path"), /bare HTTPS origin/);
});
