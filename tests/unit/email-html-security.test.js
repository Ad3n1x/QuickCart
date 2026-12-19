import test from "node:test";
import assert from "node:assert/strict";
import { createVerificationEmailSender } from "../../server/src/services/email.js";

test("verification email HTML escapes buyer-controlled names and codes", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.brevo.com/v3/smtp/email");
    assert.equal(options.method, "POST");
    requestBody = JSON.parse(options.body);
    return { ok: true, json: async () => ({ messageId: "test-message" }) };
  };

  try {
    const sendVerificationEmail = createVerificationEmailSender({ apiKey: "test-key", fromEmail: "noreply@example.com" });
    await sendVerificationEmail("buyer@example.com", 'Mio <script>alert("x")</script>', '"><img src=x onerror=alert(1)>');
    assert.match(requestBody.htmlContent, /Mio &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
    assert.match(requestBody.htmlContent, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(requestBody.htmlContent, /<script>alert/);
    assert.doesNotMatch(requestBody.htmlContent, /<img src=x/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
