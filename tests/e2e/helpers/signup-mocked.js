const APP_BASE_URL = process.env.BASE_URL || "http://127.0.0.1:4173";
const APP_ORIGIN = new URL(APP_BASE_URL).origin;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const TEST_EMAIL = "quickcart.e2e@example.test";
const TEST_PASSWORD = "E2E-only-QuickCart!42";

async function installMockedSignupNetwork(page) {
  const signupRequests = [];
  const unexpectedApiRequests = [];
  const blockedMutations = [];

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();

    // Satisfy the browser's CORS preflight locally; no request reaches the configured API host.
    if (url.pathname === "/api/auth/signup" && method === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": APP_ORIGIN,
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "accept, content-type"
        }
      });
      return;
    }

    // Intercept the only intended write before it can reach the configured API host.
    if (url.pathname === "/api/auth/signup") {
      if (method !== "POST") {
        unexpectedApiRequests.push(`${method} ${url.pathname}`);
        await route.abort("blockedbyclient");
        return;
      }

      let payload = {};
      try {
        payload = request.postDataJSON() ?? {};
      } catch {
        // Keep malformed request bodies out of logs; assertions below will fail safely.
      }
      signupRequests.push({ method, pathname: url.pathname, payload });
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        headers: { "access-control-allow-origin": APP_ORIGIN },
        body: JSON.stringify({
          email: payload.email,
          message: "Mock OTP queued for the isolated signup test.",
          requiresVerification: true
        })
      });
      return;
    }

    if (!SAFE_METHODS.has(method)) {
      blockedMutations.push(`${method} ${url.pathname}`);
      await route.abort("blockedbyclient");
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      unexpectedApiRequests.push(`${method} ${url.pathname}`);
      await route.abort("blockedbyclient");
      return;
    }

    if (url.origin === APP_ORIGIN) {
      await route.continue();
      return;
    }

    // No fonts, analytics, APIs, or other off-origin requests leave the test browser.
    await route.abort("blockedbyclient");
  });

  return { signupRequests, unexpectedApiRequests, blockedMutations };
}

async function openSellerSignup(page, expect) {
  const network = await installMockedSignupNetwork(page);
  await page.goto(new URL("/auth/signup", APP_BASE_URL).href);
  await expect(page.getByRole("heading", { name: "Create your seller account", exact: true })).toBeVisible();
  return network;
}

async function fillSellerSignup(page, confirmPassword = TEST_PASSWORD) {
  await page.getByLabel("Full name", { exact: true }).fill("QuickCart Test Seller");
  await page.getByRole("textbox", { name: "WhatsApp number local number", exact: true }).fill("8012345678");
  await page.getByLabel("Email address", { exact: true }).fill(TEST_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(TEST_PASSWORD);
  await page.getByLabel("Confirm password", { exact: true }).fill(confirmPassword);
}

export function registerMockedSignupTests(test, expect) {
  test.use({ serviceWorkers: "block" });

  test("seller signup rejects mismatched passwords before making an API request", async ({ page }) => {
    const network = await openSellerSignup(page, expect);
    await fillSellerSignup(page, "E2E-only-QuickCart!43");
    await page.getByRole("button", { name: "Create seller account", exact: true }).click();

    await expect(page.getByText("Passwords do not match.", { exact: true })).toBeVisible();
    expect(network.signupRequests).toHaveLength(0);
    expect(network.unexpectedApiRequests).toEqual([]);
    expect(network.blockedMutations).toEqual([]);
  });

  test("seller signup submits only to the mock and opens email verification", async ({ page }) => {
    const network = await openSellerSignup(page, expect);
    await fillSellerSignup(page);
    await page.getByRole("button", { name: "Create seller account", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Verify your email", exact: true })).toBeVisible();
    await expect(page.getByLabel("Verification code", { exact: true })).toBeVisible();
    await expect(page.getByText("Mock OTP queued for the isolated signup test.", { exact: true })).toBeVisible();

    expect(network.signupRequests).toHaveLength(1);
    const [{ method, pathname, payload }] = network.signupRequests;
    expect(method).toBe("POST");
    expect(pathname).toBe("/api/auth/signup");
    expect(payload).toMatchObject({
      name: "QuickCart Test Seller",
      email: TEST_EMAIL,
      phone: "+2348012345678"
    });
    expect(typeof payload.password).toBe("string");
    expect(payload.password.length).toBeGreaterThanOrEqual(8);
    expect(network.unexpectedApiRequests).toEqual([]);
    expect(network.blockedMutations).toEqual([]);
  });
}
