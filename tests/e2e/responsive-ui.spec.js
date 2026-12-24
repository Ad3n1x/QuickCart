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

test("desktop sign-in and marketplace layouts have roomier content without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/auth/login");

  const signInCard = page.locator(".auth-card");
  await expect(signInCard).toBeVisible();
  const signInWidth = await signInCard.evaluate(element => element.getBoundingClientRect().width);
  expect(signInWidth).toBeGreaterThanOrEqual(520);

  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ stores: [], products: [] })
  }));
  await page.goto("/marketplace");

  const featureArtwork = page.locator(".market-hero-art");
  const emptyArtwork = page.locator(".market-art-empty");
  await expect(emptyArtwork).toBeVisible();
  const layout = await page.evaluate(() => {
    const bounds = selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { width: rect.width, left: rect.left, right: rect.right };
    };
    return {
      viewport: document.documentElement.clientWidth,
      page: document.documentElement.scrollWidth,
      artwork: bounds(".market-hero-art"),
      empty: bounds(".market-art-empty")
    };
  });
  expect(layout.artwork.width).toBeGreaterThanOrEqual(540);
  expect(layout.empty.width).toBeGreaterThanOrEqual(layout.artwork.width - 20);
  expect(layout.empty.right).toBeLessThanOrEqual(layout.viewport + 1);
  expect(layout.page).toBeLessThanOrEqual(layout.viewport + 1);
  await expect(featureArtwork).toBeVisible();
});

test("storefront shared-cart navigation and review notice stay usable on narrow screens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("qc_marketplace_cart", JSON.stringify({ "other-seller-item": 2 })));
  await page.route("**/api/storefront/responsive-store", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      store: { id: "responsive-store", storeName: "Responsive Store", slug: "responsive-store", deliveryEnabled: false },
      products: []
    })
  }));
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ stores: [], products: [] })
  }));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/store/responsive-store");

  const notice = page.locator(".public-shared-cart-note");
  const reviewButton = page.getByRole("button", { name: "Review shared cart" });
  const marketplaceLink = page.getByRole("link", { name: "Browse all stores in the Marketplace" });
  await expect(notice).toContainText("2 more items in your shared QuickCart cart");
  await expect(reviewButton).toBeVisible();
  await expect(marketplaceLink).toBeVisible();

  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 740 });
    const dimensions = await page.evaluate(() => {
      const bounds = selector => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      };
      return {
        viewport: document.documentElement.clientWidth,
        page: document.documentElement.scrollWidth,
        nav: bounds(".public-store-nav"),
        actions: bounds(".public-nav-actions"),
        marketplace: bounds(".public-marketplace-link"),
        notice: bounds(".public-shared-cart-note"),
        review: bounds(".public-shared-cart-action")
      };
    });
    expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(dimensions.nav.right).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(dimensions.actions.right).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(dimensions.marketplace.right).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(dimensions.notice.right).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(dimensions.review.right).toBeLessThanOrEqual(dimensions.notice.right + 1);
  }

  await reviewButton.click();
  await expect(page).toHaveURL(/\/marketplace\?cart=1$/);
  await expect(page.getByRole("dialog", { name: /Shopping cart/ })).toBeVisible();
});

test("storefront order summary opens as a usable popup on a narrow viewport", async ({ page }) => {
  const longProductName = "PopupItemWithAnExtremelyLongUnbrokenProductNameForResponsiveCartText";
  await page.route("**/api/storefront/popup-store", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      store: { id: "popup-store", storeName: "Popup Store", slug: "popup-store", deliveryEnabled: true },
      products: [{ id: "popup-item", name: longProductName, price: 1400, stock: 2, active: true }]
    })
  }));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/store/popup-store");
  await page.getByRole("button", { name: `Increase ${longProductName} quantity` }).click();

  const dialog = page.getByRole("dialog", { name: "Order summary" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog.getByText(longProductName)).toBeVisible();
  const checkoutText = await dialog.locator(".checkout-line > span").evaluate(node => ({
    width: node.clientWidth,
    scrollWidth: node.scrollWidth,
    height: node.getBoundingClientRect().height,
    lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight)
  }));
  expect(checkoutText.scrollWidth).toBeLessThanOrEqual(checkoutText.width + 1);
  expect(checkoutText.height).toBeGreaterThan(checkoutText.lineHeight * 2);
  const dimensions = await page.evaluate(() => {
    const dialog = document.querySelector(".public-store-checkout-modal");
    return {
      viewport: document.documentElement.clientWidth,
      page: document.documentElement.scrollWidth,
      left: dialog.getBoundingClientRect().left,
      right: dialog.getBoundingClientRect().right,
      client: dialog.clientWidth,
      content: dialog.scrollWidth
    };
  });
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.left).toBeGreaterThanOrEqual(-1);
  expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.client + 1);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".public-cart-button")).toHaveAttribute("aria-expanded", "false");
});

test("marketplace cart wraps long product and seller names at narrow widths", async ({ page }) => {
  const longStoreName = "Responsive Cart Studio with an Extraordinarily Long Shop Name";
  const longProductName = "ResponsiveSuperLongProductNameWithoutNaturalWordBreaksForCartLayout";
  const store = { id: "responsive-store", storeName: longStoreName, slug: "responsive-store" };
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      stores: [store],
      products: [{
        id: "responsive-product",
        name: longProductName,
        description: "Fixture used to verify the narrow marketplace layout.",
        price: 2400,
        stock: 3,
        store
      }]
    })
  }));
  await page.goto("/marketplace");

  await expect(page.getByRole("button", { name: "Back to QuickCart homepage" })).toHaveCount(0);
  const marketplaceBrand = page.locator(".market-nav .market-brand");
  await expect(marketplaceBrand).toBeVisible();
  expect((await marketplaceBrand.getAttribute("href"))?.endsWith("/")).toBe(true);
  await expect(page.getByRole("heading", { name: longProductName })).toBeVisible();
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
  await expect(cart.locator(".market-cart-group>header>b")).toContainText(longStoreName);
  await expect(cart.locator(".market-cart-line>span")).toContainText(longProductName);

  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 740 });
    const cartTextLayout = await cart.evaluate(element => {
      const itemName = element.querySelector(".market-cart-line>span");
      const storeName = element.querySelector(".market-cart-group>header>b");
      return {
        viewport: document.documentElement.clientWidth,
        panel: Math.ceil(element.getBoundingClientRect().width),
        content: element.scrollWidth,
        client: element.clientWidth,
        itemClient: itemName.clientWidth,
        itemScroll: itemName.scrollWidth,
        itemHeight: itemName.getBoundingClientRect().height,
        itemLineHeight: Number.parseFloat(getComputedStyle(itemName).lineHeight),
        itemWrap: getComputedStyle(itemName).overflowWrap,
        storeClient: storeName.clientWidth,
        storeScroll: storeName.scrollWidth
      };
    });
    expect(cartTextLayout.panel).toBeLessThanOrEqual(cartTextLayout.viewport + 1);
    expect(cartTextLayout.content).toBeLessThanOrEqual(cartTextLayout.client + 1);
    expect(cartTextLayout.itemScroll).toBeLessThanOrEqual(cartTextLayout.itemClient + 1);
    expect(cartTextLayout.itemHeight).toBeGreaterThan(cartTextLayout.itemLineHeight * 2);
    expect(cartTextLayout.itemWrap).toBe("anywhere");
    expect(cartTextLayout.storeScroll).toBeLessThanOrEqual(cartTextLayout.storeClient + 1);
  }
  await page.keyboard.press("Escape");
  await expect(cart).toHaveCount(0);
});
