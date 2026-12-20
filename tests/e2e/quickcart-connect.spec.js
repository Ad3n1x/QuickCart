import { test, expect } from "@playwright/test";

test("buyer AI connections dialog is polished and keyboard accessible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("quickcart_customer_token", "e2e-buyer-token");
    localStorage.setItem("quickcart_customer", JSON.stringify({ id: "buyer-theme-e2e", name: "Mira Buyer", email: "mira@example.com" }));
  });
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ stores: [], products: [] })
  }));
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ orders: [] })
  }));

  let tokens = [];
  let createdScopes = [];
  await page.route("**/api/customer/integrations/mcp-tokens**", route => {
    const request = route.request();
    if (request.method() === "POST") {
      createdScopes = request.postDataJSON().scopes;
      const createdAt = new Date().toISOString();
      const token = {
        id: "e2e-token",
        name: "My AI assistant",
        token: "qc_e2e_secret",
        scopes: createdScopes,
        createdAt,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()
      };
      tokens = [{ ...token, token: undefined }];
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(token) });
    }
    if (request.method() === "DELETE") {
      tokens = [];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ revoked: true, id: "e2e-token" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tokens }) });
  });

  await page.goto("/marketplace");
  const trigger = page.getByRole("button", { name: "AI connections" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "AI connections" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Give your assistant the right access." })).toBeVisible();
  await expect(dialog.getByText("MCP SERVER URL")).toBeVisible();


  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();

  await trigger.click();
  const reopened = page.getByRole("dialog", { name: "AI connections" });
  const closeButton = reopened.getByRole("button", { name: "Close AI connections" });
  await expect(closeButton).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(reopened.locator(".qc-connect-details").last().locator("summary")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();

  await reopened.getByRole("button", { name: "Generate secure token" }).click();
  await expect(reopened.getByText("Token created")).toBeVisible();
  await expect(reopened.getByText("qc_e2e_secret")).toBeVisible();
  await expect(reopened.getByText("My AI assistant")).toBeVisible();
  expect(createdScopes).toEqual(["quickcart:buyer:profile", "quickcart:buyer:orders", "quickcart:buyer:marketplace"]);

  page.once("dialog", confirmation => confirmation.accept());
  await reopened.getByRole("button", { name: "Revoke" }).click();
  await expect(reopened.getByText("Access token revoked.")).toBeVisible();
  await expect(reopened.getByText("No tokens yet. Create your first connection above.")).toBeVisible();
});
