import { test, expect } from "@playwright/test";

test("landing navigation expands accessibly without narrow-screen overflow", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/");

  const menu = page.getByRole("button", { name: "Open navigation menu" });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Get started", exact: true })).toBeVisible();

  await menu.click();
  const closeMenu = page.getByRole("button", { name: "Close navigation menu" });
  const primaryNavigation = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(closeMenu).toHaveAttribute("aria-expanded", "true");
  await expect(primaryNavigation.getByRole("link", { name: "Features", exact: true })).toBeVisible();
  await expect(primaryNavigation.getByRole("link", { name: "Marketplace", exact: true })).toBeVisible();

  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Open navigation menu" })).toHaveAttribute("aria-expanded", "false");
});

test("marketplace catalogue remains within a 320px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      stores: [{ id: "responsive-store", storeName: "Responsive Store", slug: "responsive-store" }],
      products: [{
        id: "responsive-product",
        name: "Responsive test item",
        description: "Fixture used to verify the narrow marketplace layout.",
        price: 2400,
        stock: 3,
        store: { id: "responsive-store", storeName: "Responsive Store", slug: "responsive-store" }
      }]
    })
  }));
  await page.goto("/marketplace");

  await expect(page.getByRole("button", { name: "Back to QuickCart homepage" })).toHaveCount(0);
  const marketplaceBrand = page.locator(".market-nav .market-brand");
  await expect(marketplaceBrand).toBeVisible();
  expect((await marketplaceBrand.getAttribute("href"))?.endsWith("/")).toBe(true);
  await expect(page.getByRole("heading", { name: "Responsive test item" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to cart" })).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);

  await page.getByRole("button", { name: "Add to cart" }).click();
  await page.getByRole("button", { name: /Open shopping cart/ }).click();
  const cart = page.getByRole("dialog", { name: /Shopping cart/ });
  await expect(cart).toBeVisible();
  const cartDimensions = await cart.evaluate(element => ({
    viewport: document.documentElement.clientWidth,
    panel: Math.ceil(element.getBoundingClientRect().width),
    content: element.scrollWidth,
    client: element.clientWidth
  }));
  expect(cartDimensions.panel).toBeLessThanOrEqual(cartDimensions.viewport + 1);
  expect(cartDimensions.content).toBeLessThanOrEqual(cartDimensions.client + 1);
  await page.keyboard.press("Escape");
  await expect(cart).toHaveCount(0);
});
