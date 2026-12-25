import { test, expect } from "@playwright/test";
import { expectFloatingLanguageControl } from "./helpers/language-control.js";

const storeFixture = {
  store: {
    id: "qa-store-001",
    storeName: "QuickCart QA Store",
    slug: "qa-store",
    tagline: "A storefront used for automated quality checks.",
    deliveryEnabled: true,
    deliveryFee: 300,
    primaryColor: "#b44526"
  },
  products: [
    { id: "qa-shirt", name: "Classic Test Shirt", description: "A test catalogue item", price: 2500, stock: 5, active: true, emoji: "👕", category: "Clothing", imageUrl: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" },
    { id: "qa-bag", name: "Canvas Test Bag", description: "Another test catalogue item", price: 1500, stock: 0, active: true, emoji: "👜", category: "Accessories" }
  ]
};

async function openStore(page) {
  await page.route("**/api/storefront/qa-store", route =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(storeFixture) })
  );
  await page.goto("/store/qa-store");
}

const marketplaceFixture = (() => {
  const stores = [
    { id: "market-qa-001", storeName: "Marketplace QA Seller One", slug: "market-qa-one", deliveryEnabled: true },
    { id: "market-qa-002", storeName: "Marketplace QA Seller Two", slug: "market-qa-two", deliveryEnabled: true }
  ];
  return {
    stores,
    products: stores.map((store, index) => ({
      id: "market-qa-product-" + (index + 1),
      name: "Marketplace QA Item " + (index + 1),
      store,
      category: "QA",
      price: 2500 + index * 500,
      description: "Fixture item for marketplace checkout.",
      stock: 5
    }))
  };
})();

async function openMarketplace(page) {
  await page.route("**/api/marketplace", route =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(marketplaceFixture) })
  );
  await page.goto("/marketplace");
}

async function stubPaymentReceiptOcr(page, result) {
  await page.route("**/*payment-receipt-ocr*.js*", route => route.fulfill({
    status: 200,
    contentType: "text/javascript",
    body: `export async function analyzePaymentReceiptImage(){return ${JSON.stringify(result)}}`
  }));
}

test("storefront renders products and keeps language selection out of its header", async ({ page }) => {
  await openStore(page);
  await expect(page.getByRole("heading", { name: /find something/i })).toBeVisible();
  await expect(page.locator(".public-store-announcement")).toContainText("Welcome to QuickCart QA Store");
  await expect(page.locator(".public-hero-proof")).toContainText("2 products");
  await expect(page.locator(".public-store-featured")).toBeVisible();
  await expect(page.locator(".public-featured-card")).toHaveCount(2);
  await expect(page.locator(".public-featured-visual .product-artwork")).toHaveCount(2);
  await expect(page.locator(".public-hero-cta")).toHaveAttribute("href", "#public-catalog");
  await expect(page.locator(".public-catalog").getByRole("heading", { name: "Classic Test Shirt" })).toBeVisible();
  await expect(page.locator(".public-catalog").getByRole("heading", { name: "Canvas Test Bag" })).toBeVisible();
  await expect(page.getByText("Sold out").first()).toBeVisible();
  await expectFloatingLanguageControl(page);
  await expect(page.locator(".public-nav-actions .qc-language-inline")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change language: English" })).toBeVisible();
});

test("storefront language switching updates copy, accessibility labels and formatted prices without translating seller content", async ({ page }) => {
  await openStore(page);
  const productCard = page.locator(".qc-shop-card").first();
  const priceBefore = await productCard.locator(".qc-shop-price").innerText();

  await page.locator(".qc-language-trigger").click();
  const languageDialog = page.getByRole("dialog", { name: "Choose your language" });
  await languageDialog.getByLabel("Language").selectOption("fr");

  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.locator(".qc-language-trigger")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".public-store-announcement")).toContainText("Bienvenue chez QuickCart QA Store");
  await expect(page.getByRole("heading", { level: 1, name: "Trouver un article qui vous plaira." })).toBeVisible();
  await expect(page.locator(".public-store-hero-copy > p")).toHaveText("Explorez la collection et commandez directement auprès de ce vendeur indépendant.");
  await expect(page.locator(".public-hero-proof")).toContainText("2 produits");
  await expect(page.locator(".public-nav-search input")).toHaveAttribute("aria-label", "Rechercher des produits");
  await expect(page.locator(".public-catalog-tools select")).toHaveAttribute("aria-label", "Trier les produits");
  await expect(productCard.locator("h3")).toHaveText("Classic Test Shirt");
  await expect(productCard.locator(".qc-shop-category")).toHaveText("Clothing");
  await page.getByRole("button", { name: "Clothing", exact: true }).click();
  await expect(page.locator(".public-catalog-head h2")).toHaveText("Clothing");
  await expect(productCard.locator(".qc-shop-price")).not.toHaveText(priceBefore);

  await productCard.locator(".qc-shop-stepper button").last().click();
  await expect(productCard.locator(".qc-shop-stepper button").first()).toHaveAttribute("aria-label", "Réduire la quantité de Classic Test Shirt");
  await expect(productCard.locator(".qc-shop-stepper button").last()).toHaveAttribute("aria-label", "Augmenter la quantité de Classic Test Shirt");
  await expect(page.getByRole("heading", { name: "Récapitulatif de la commande" })).toBeVisible();
});

test("language selection remains available when a public storefront fails to load", async ({ page }) => {
  await page.route("**/api/storefront/unavailable-language-store", route => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "Storefront not found." })
  }));
  await page.goto("/store/unavailable-language-store");

  await expect(page.getByRole("heading", { name: "Storefront unavailable" })).toBeVisible();
  await expectFloatingLanguageControl(page);
  await expect(page.getByRole("button", { name: "Change language: English" })).toBeVisible();
});

test("guest storefront does not show a duplicate floating homepage shortcut", async ({ page }) => {
  await openStore(page);
  await expect(page.getByRole("button", { name: "Back to QuickCart homepage" })).toHaveCount(0);
});

test("public storefront applies the seller's saved accent color", async ({ page }) => {
  await openStore(page);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#b44526");
});

test("category navigation stays below the responsive sticky storefront header", async ({ page }) => {
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  await page.setViewportSize({ width: viewportWidth, height: 480 });
  await page.addInitScript(() => {
    localStorage.setItem("quickcart_customer_token", "qa-customer-token");
    localStorage.setItem("quickcart_customer", JSON.stringify({ id: "qa-customer-001", name: "Ada Nix", email: "ada@example.com" }));
  });
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ orders: [{ id: "qa-active-order", storeId: "qa-store-001", status: "processing", fulfillment: "pickup", items: [] }] })
  }));
  await openStore(page);
  await expect(page.getByRole("button", { name: /My Orders/ })).toBeVisible();

  const positions = await page.evaluate(() => {
    const header = document.querySelector(".public-store-nav");
    const categories = document.querySelector(".public-category-nav");
    return {
      headerHeight: header.getBoundingClientRect().height,
      stickyTop: Number.parseFloat(getComputedStyle(categories).top)
    };
  });
  expect(positions.stickyTop).toBe(Math.ceil(positions.headerHeight));

  await page.evaluate(() => {
    const categories = document.querySelector(".public-category-nav");
    const stickyTop = Number.parseFloat(getComputedStyle(categories).top);
    const target = window.scrollY + categories.getBoundingClientRect().top - stickyTop + 8;
    window.scrollTo({ top: target, behavior: "instant" });
  });
  await expect.poll(() => page.evaluate(() => {
    const categories = document.querySelector(".public-category-nav");
    return Math.abs(categories.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(categories).top));
  }), { timeout: 10_000 }).toBeLessThanOrEqual(1);
  const afterScroll = await page.evaluate(() => {
    const header = document.querySelector(".public-store-nav");
    const categories = document.querySelector(".public-category-nav");
    return {
      headerBottom: header.getBoundingClientRect().bottom,
      categoriesTop: categories.getBoundingClientRect().top,
      stickyTop: Number.parseFloat(getComputedStyle(categories).top)
    };
  });
  expect(afterScroll.categoriesTop).toBeGreaterThanOrEqual(afterScroll.headerBottom - 1);
  expect(Math.abs(afterScroll.categoriesTop - afterScroll.stickyTop)).toBeLessThanOrEqual(1);
});

test("checkout receipt details show the explanation beneath the title", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  const summary = page.locator(".checkout-receipt > summary");
  await expect(summary.locator("b")).toContainText("Optional receipt details");
  await expect(summary.locator("small")).toContainText(/text extraction only/i);
  const textGap = await summary.evaluate(node =>
    node.querySelector("small").getBoundingClientRect().top - node.querySelector("b").getBoundingClientRect().bottom
  );
  expect(textGap).toBeGreaterThan(0);
});

test("storefront order tracking opens in an accessible popup and Escape restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 520 });
  const order = {
    id: "qa-store-order-001", guestCheckout: true, storeName: "QuickCart QA Store", storeId: "qa-store-001",
    fulfillment: "pickup", total: 2500, currency: "NGN", status: "processing", paymentMethod: "seller_direct",
    paymentStatus: "pending", paymentReceiptRequired: true, paymentReceipt: null,
    createdAt: "2026-12-18T00:00:00.000Z", items: [{ id: "qa-shirt", name: "Classic Test Shirt", price: 2500, quantity: 1 }]
  };
  await page.addInitScript(savedOrder => {
    localStorage.setItem("qc_order_token:" + savedOrder.id, "c".repeat(64));
    localStorage.setItem("qc_guest_orders:" + savedOrder.storeId, JSON.stringify([savedOrder]));
  }, order);
  await openStore(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const trigger = page.getByRole("button", { name: "Track my orders" });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "My orders & updates" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const dialogBody = dialog.locator(".qc-modal-body");
  const popupMetrics = await dialogBody.evaluate(node => {
    const style = getComputedStyle(node);
    return {
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      overflowY: style.overflowY,
      paddingBottom: Number.parseFloat(style.paddingBottom)
    };
  });
  expect(popupMetrics.scrollHeight).toBeGreaterThan(popupMetrics.clientHeight);
  expect(popupMetrics.overflowY).toBe("auto");
  expect(popupMetrics.paddingBottom).toBeGreaterThanOrEqual(24);
  const closeButton = dialog.getByRole("button", { name: "Close order monitoring" });
  await expect(closeButton).toBeFocused();
  const orderCard = dialog.locator(".customer-order-status-card");
  await expect(orderCard.getByText("#qa-store", { exact: true })).toBeVisible();
  const detailsToggle = orderCard.getByRole("button", { name: "Open full order tracking" });
  await expect(detailsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(orderCard.locator(".customer-order-full-details")).toBeHidden();
  await detailsToggle.click();
  await expect(orderCard.getByRole("button", { name: "Hide full order tracking" })).toHaveAttribute("aria-expanded", "true");
  await expect(orderCard.locator(".customer-order-full-details")).toBeVisible();
  await expect(orderCard.locator(".customer-order-message")).toContainText("The seller is preparing your order.");
  await expect(orderCard.locator(".customer-payment-proof")).toContainText("Payment receipt required");
  await dialogBody.evaluate(node => node.scrollTo(0, node.scrollHeight));
  await expect(orderCard.locator(".customer-order-actions")).toBeInViewport();
  await expect(dialog.locator(".customer-tracking-trust-note")).toBeInViewport();
  await orderCard.getByRole("button", { name: "Save image" }).focus();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("storefront My Orders expands only the selected order details dropdown", async ({ page }) => {
  const orders = [
    {
      id: "store-a-order-001", guestCheckout: true, storeName: "QuickCart QA Store", storeId: "qa-store-001",
      fulfillment: "pickup", total: 5000, currency: "NGN", status: "processing", paymentMethod: "seller_direct",
      paymentStatus: "pending", paymentReceiptRequired: true, createdAt: "2026-12-18T00:00:00.000Z",
      items: [{ id: "qa-shirt", name: "First order item", price: 2500, quantity: 2 }]
    },
    {
      id: "store-b-order-002", guestCheckout: true, storeName: "QuickCart QA Store", storeId: "qa-store-001",
      fulfillment: "delivery", total: 3200, currency: "NGN", status: "confirmed", paymentMethod: "bank_transfer",
      paymentStatus: "awaiting_transfer", paymentReceiptRequired: false, createdAt: "2026-12-18T01:00:00.000Z",
      items: [{ id: "qa-shirt", name: "Second order item", price: 3200, quantity: 1 }]
    }
  ];
  await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(savedOrders => {
    for (const order of savedOrders) localStorage.setItem("qc_order_token:" + order.id, "c".repeat(64));
    localStorage.setItem("qc_guest_orders:" + savedOrders[0].storeId, JSON.stringify(savedOrders));
  }, orders);
  await openStore(page);
  await page.getByRole("button", { name: "Track my orders" }).click();

  const dialog = page.getByRole("dialog", { name: "My orders & updates" });
  await expect(dialog).toBeVisible();
  const dimensions = await dialog.evaluate(node => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
    dialog: node.clientWidth,
    content: node.scrollWidth
  }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.dialog + 1);
  const cards = dialog.locator(".customer-order-status-card");
  await expect(cards).toHaveCount(2);
  const first = cards.nth(0);
  const second = cards.nth(1);
  for (const card of [first, second]) {
    await expect(card.locator(".customer-order-summary-grid")).toContainText("Fulfilment");
    await expect(card.locator(".customer-order-summary-grid")).toContainText("Payment");
    await expect(card.locator(".customer-order-summary-grid")).toContainText("Last update");
    await expect(card.getByRole("button", { name: "Open full order tracking" })).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator(".customer-order-full-details")).toBeHidden();
  }

  await first.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(first.locator(".customer-order-full-details")).toBeVisible();
  await expect(first.locator(".customer-order-full-details")).toContainText("First order item");
  await expect(second.locator(".customer-order-full-details")).toBeHidden();

  await second.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(second.locator(".customer-order-full-details")).toBeVisible();
  await expect(second.locator(".customer-order-full-details")).toContainText("Second order item");
  await expect(first.locator(".customer-order-full-details")).toBeHidden();
  await dialog.getByRole("button", { name: "Close order monitoring" }).click();

  await page.goto("/store/qa-store?trackingOrderId=store-b-order-002");
  const linkedDialog = page.getByRole("dialog", { name: "My orders & updates" });
  const linkedCard = linkedDialog.locator('[data-order-id="store-b-order-002"]');
  await expect(linkedCard).toBeVisible();
  await expect(linkedCard.getByRole("button", { name: "Hide full order tracking" })).toHaveAttribute("aria-expanded", "true");
  await expect(linkedCard.locator(".customer-order-full-details")).toBeVisible();
});

test("Marketplace My orders expands only the selected guest-order tracking dropdown", async ({ page }) => {
  const store = marketplaceFixture.stores[0];
  const orders = [
    {
      id: "qa-market-order-001", guestCheckout: true, storeName: store.storeName, storeSlug: store.slug,
      storeId: store.id, fulfillment: "pickup", total: 5000, currency: "NGN", status: "processing",
      paymentMethod: "seller_direct", paymentStatus: "pending", createdAt: "2026-12-18T00:00:00.000Z",
      items: [{ id: "market-qa-product-1", name: "Selected order item", price: 2500, quantity: 2 }]
    },
    {
      id: "qa-market-order-002", guestCheckout: true, storeName: store.storeName, storeSlug: store.slug,
      storeId: store.id, fulfillment: "pickup", total: 3000, currency: "NGN", status: "confirmed",
      paymentMethod: "seller_direct", paymentStatus: "pending", createdAt: "2026-12-18T00:01:00.000Z",
      items: [{ id: "market-qa-product-1", name: "Other order item", price: 3000, quantity: 1 }]
    }
  ];
  await page.addInitScript(savedOrders => {
    localStorage.setItem("qc_guest_orders:" + savedOrders[0].storeId, JSON.stringify(savedOrders));
  }, orders);
  await page.route("**/api/storefront/market-qa-one", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ store, products: marketplaceFixture.products.filter(product => product.store.id === store.id) })
  }));
  await openMarketplace(page);
  let documentNavigations = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigations++;
  });
  const navigationCountBefore = documentNavigations;
  await page.getByRole("button", { name: /My orders/ }).click();
  const marketplaceDialog = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(marketplaceDialog.locator(".market-order-monitor-card")).toHaveCount(2);
  const selectedCard = marketplaceDialog.locator('.market-order-monitor-card[data-order-id="qa-market-order-001"]');
  const otherCard = marketplaceDialog.locator('.market-order-monitor-card[data-order-id="qa-market-order-002"]');
  await selectedCard.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(page).toHaveURL(/\/marketplace$/);
  expect(documentNavigations).toBe(navigationCountBefore);

  const selectedDetails = selectedCard.locator(".market-order-tracking-panel");
  await expect(selectedCard.getByRole("button", { name: "Hide full order tracking" })).toHaveAttribute("aria-expanded", "true");
  await expect(selectedDetails).toBeVisible();
  await expect(selectedDetails.getByText("Selected order item")).toBeVisible();
  await expect(selectedDetails.getByText("2 items", { exact: true })).toBeVisible();
  await expect(selectedDetails.getByText("LIVE ORDER TRACKING", { exact: true })).toBeVisible();
  await expect(selectedDetails.getByText("Step 3 of 5", { exact: true })).toBeVisible();
  await expect(selectedDetails.locator("li.is-current")).toHaveAttribute("aria-current", "step");
  await expect(selectedCard.getByRole("button", { name: "Hide full order tracking" })).toHaveAttribute("aria-controls", await selectedDetails.getAttribute("id"));
  expect(await selectedDetails.evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await expect(selectedDetails.getByText("Other order item")).toHaveCount(0);
  await expect(otherCard.getByRole("button", { name: "Open full order tracking" })).toHaveAttribute("aria-expanded", "false");
  await expect(otherCard.locator(".market-order-tracking-panel").getByText("Other order item")).toBeHidden();

  await otherCard.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(selectedDetails).toBeHidden();
  await expect(selectedCard.getByRole("button", { name: "Open full order tracking" })).toHaveAttribute("aria-expanded", "false");
  await expect(otherCard.locator(".market-order-tracking-panel").getByText("Other order item")).toBeVisible();
  await otherCard.getByRole("button", { name: "Hide full order tracking" }).click();
  await expect(otherCard.locator(".market-order-tracking-panel")).toBeHidden();
  expect(documentNavigations).toBe(navigationCountBefore);
});

test("Marketplace buyer confirms cancellation from the expanded tracking panel", async ({ page }) => {
  const store = marketplaceFixture.stores[0];
  const order = {
    id: "qa-market-cancel-001", guestCheckout: true, storeName: store.storeName, storeSlug: store.slug,
    storeId: store.id, fulfillment: "pickup", total: 2500, currency: "NGN", status: "confirmed",
    paymentMethod: "seller_direct", paymentStatus: "pending", createdAt: "2026-12-18T00:00:00.000Z",
    items: [{ id: "market-qa-product-1", name: "Order to cancel", price: 2500, quantity: 1 }]
  };
  const confirmationToken = "c".repeat(64);
  const cancellationRequests = [];
  await page.addInitScript(({ savedOrder, token }) => {
    localStorage.setItem("qc_order_token:" + savedOrder.id, token);
    localStorage.setItem("qc_guest_orders:" + savedOrder.storeId, JSON.stringify([savedOrder]));
  }, { savedOrder: order, token: confirmationToken });
  await page.route("**/api/orders/qa-market-cancel-001/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orderId: order.id, status: order.status, paymentStatus: order.paymentStatus })
  }));
  await page.route("**/api/orders/qa-market-cancel-001/customer-update", async route => {
    cancellationRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({
        cancelled: true, inventoryReleasePending: false,
        order: { ...order, status: "cancelled", updatedAt: "2026-12-18T00:02:00.000Z", statusHistory: [], changeHistory: [], inventoryReservationStatus: "released" }
      })
    });
  });

  await openMarketplace(page);
  await page.getByRole("button", { name: /My orders/ }).click();
  const dialog = page.getByRole("dialog", { name: "My orders & tracking" });
  const card = dialog.locator('.market-order-monitor-card[data-order-id="qa-market-cancel-001"]');
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Open full order tracking" }).click();
  const details = card.locator(".market-order-tracking-panel");
  await expect(details.getByText("Need to cancel?", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "Cancel order" }).click();
  const confirmation = details.getByRole("group", { name: "Confirm order cancellation" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText("Cancel this order? This cannot be undone.")).toBeVisible();
  await confirmation.getByRole("button", { name: "Yes, cancel order" }).click();

  await expect.poll(() => cancellationRequests.length).toBe(1);
  expect(cancellationRequests[0]).toMatchObject({ confirmationToken, action: "cancel" });
  expect(cancellationRequests[0].changeId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  await expect(details.locator(".market-order-tracking-current strong")).toHaveText("Cancelled");
  await expect(details.getByText("Order cancelled. The seller’s stock has been restored.", { exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(({ storeId, id }) => {
    const orders = JSON.parse(localStorage.getItem("qc_guest_orders:" + storeId) || "[]");
    return orders.find(saved => saved.id === id)?.status;
  }, { storeId: store.id, id: order.id })).toBe("cancelled");
});

test("Marketplace tracking disables cancellation after processing and for completed orders", async ({ page }) => {
  const store = marketplaceFixture.stores[0];
  const orderStates = [
    { status: "processing", paymentStatus: "pending" },
    { status: "confirmed", paymentStatus: "paid" },
    { status: "new", paymentStatus: "awaiting_transfer" },
    { status: "delivered", paymentStatus: "pending" },
    { status: "picked_up", paymentStatus: "pending" }
  ];
  const orders = orderStates.map(({ status, paymentStatus }, index) => ({
    id: "qa-market-cutoff-" + (index + 1), guestCheckout: true, storeName: store.storeName, storeSlug: store.slug,
    storeId: store.id, fulfillment: status === "delivered" ? "delivery" : "pickup", total: 2500,
    currency: "NGN", status, paymentMethod: "seller_direct", paymentStatus,
    createdAt: "2026-12-18T00:0" + index + ":00.000Z",
    items: [{ id: "market-qa-product-1", name: "Tracked " + status + " item", price: 2500, quantity: 1 }]
  }));
  await page.addInitScript(savedOrders => {
    localStorage.setItem("qc_guest_orders:" + savedOrders[0].storeId, JSON.stringify(savedOrders));
  }, orders);
  await openMarketplace(page);
  await page.getByRole("button", { name: /My orders/ }).click();
  const dialog = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(dialog.locator(".market-order-monitor-card")).toHaveCount(orders.length);
  for (const order of orders) {
    const card = dialog.locator('.market-order-monitor-card[data-order-id="' + order.id + '"]');
    await card.getByRole("button", { name: "Open full order tracking" }).click();
    const details = card.locator(".market-order-tracking-panel");
    await expect(details).toBeVisible();
    await expect(details.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
    if (order.status === "processing") {
      await expect(details.getByText(/Self-service cancellation closes once the seller starts preparing/)).toBeVisible();
    } else if (["paid", "awaiting_transfer"].includes(order.paymentStatus)) {
      await expect(details.getByText(/Self-service cancellation is unavailable while payment is verified or an active transfer is pending/)).toBeVisible();
    } else {
      await expect(details.locator(".market-order-cancellation")).toBeVisible();
      await expect(details.getByText(/Completed orders cannot be cancelled\./)).toBeVisible();
      await expect(details.locator(".market-order-tracking-current strong")).toHaveText(order.status === "delivered" ? "Delivered" : "Picked Up");
    }
    await card.getByRole("button", { name: "Hide full order tracking" }).click();
  }
});

test("Marketplace My orders expands only the selected customer-account order dropdown", async ({ page }) => {
  const store = marketplaceFixture.stores[0];
  const orders = [
    {
      id: "qa-account-market-order-001", customerId: "qa-customer-001", customerEmail: "ada@example.com",
      storeId: store.id, status: "processing", fulfillment: "pickup", total: 2500, currency: "NGN",
      paymentMethod: "seller_direct", paymentStatus: "pending", createdAt: "2026-12-18T00:00:00.000Z",
      items: [{ id: "market-qa-product-1", name: "Selected account order item", price: 2500, quantity: 1 }]
    },
    {
      id: "qa-account-market-order-002", customerId: "qa-customer-001", customerEmail: "ada@example.com",
      storeId: store.id, status: "confirmed", fulfillment: "pickup", total: 3000, currency: "NGN",
      paymentMethod: "seller_direct", paymentStatus: "pending", createdAt: "2026-12-18T00:01:00.000Z",
      items: [{ id: "market-qa-product-1", name: "Other account order item", price: 3000, quantity: 1 }]
    }
  ];
  await page.addInitScript(() => {
    localStorage.setItem("quickcart_customer_token", "qa-customer-token");
    localStorage.setItem("quickcart_customer", JSON.stringify({ id: "qa-customer-001", name: "Ada Nix", email: "ada@example.com" }));
  });
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ orders })
  }));
  await page.route("**/api/storefront/market-qa-one", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ store, products: marketplaceFixture.products.filter(product => product.store.id === store.id) })
  }));

  await openMarketplace(page);
  let documentNavigations = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigations++;
  });
  const navigationCountBefore = documentNavigations;
  await page.getByRole("button", { name: /My orders/ }).click();
  const marketplaceDialog = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(marketplaceDialog.locator(".market-order-monitor-card")).toHaveCount(2);
  const selectedCard = marketplaceDialog.locator('.market-order-monitor-card[data-order-id="qa-account-market-order-001"]');
  const otherCard = marketplaceDialog.locator('.market-order-monitor-card[data-order-id="qa-account-market-order-002"]');
  await selectedCard.getByRole("button", { name: "Open full order tracking" }).click();

  await expect(page).toHaveURL(/\/marketplace$/);
  expect(documentNavigations).toBe(navigationCountBefore);
  const selectedDetails = selectedCard.locator(".market-order-tracking-panel");
  await expect(selectedCard.getByRole("button", { name: "Hide full order tracking" })).toHaveAttribute("aria-expanded", "true");
  await expect(selectedDetails).toBeVisible();
  await expect(selectedDetails.getByText("Selected account order item")).toBeVisible();
  await expect(selectedDetails.getByText("Step 3 of 5", { exact: true })).toBeVisible();
  await expect(selectedDetails.getByText("Other account order item")).toHaveCount(0);
  await expect(otherCard.getByRole("button", { name: "Open full order tracking" })).toHaveAttribute("aria-expanded", "false");
  await expect(otherCard.locator(".market-order-tracking-panel").getByText("Other account order item")).toBeHidden();

  await otherCard.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(selectedDetails).toBeHidden();
  await expect(selectedCard.getByRole("button", { name: "Open full order tracking" })).toHaveAttribute("aria-expanded", "false");
  await expect(otherCard.locator(".market-order-tracking-panel").getByText("Other account order item")).toBeVisible();
  expect(documentNavigations).toBe(navigationCountBefore);
});

test("storefront View image opens the product gallery and its close button works", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "View product photos of Classic Test Shirt" }).click();
  const viewer = page.getByRole("dialog", { name: "Product photos: Classic Test Shirt" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Product photo 1 of Classic Test Shirt" })).toBeVisible();
  await viewer.getByRole("button", { name: "Close enlarged image" }).click();
  await expect(viewer).toHaveCount(0);
});

test("product search filters the catalogue without removing the search control", async ({ page }) => {
  await openStore(page);
  const search = page.getByPlaceholder("Search products…");
  const catalog = page.locator(".public-catalog");
  await search.fill("Classic");
  await expect(catalog.getByRole("heading", { name: "Classic Test Shirt" })).toBeVisible();
  await expect(catalog.getByRole("heading", { name: "Canvas Test Bag" })).toHaveCount(0);
  await expect(search).toBeVisible();
});

test("guest can increase an in-stock product and keep cart quantity and totals in sync", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  const orderSummary = page.getByRole("dialog", { name: "Order summary" });
  await expect(orderSummary).toBeVisible();
  const increase = orderSummary.getByRole("button", { name: "Add one Classic Test Shirt" });
  await increase.click();
  await increase.click();
  await expect(page.locator(".qc-shop-stepper strong")).toHaveText("3");
  await expect(page.getByRole("heading", { name: "Checkout as guest" })).toBeVisible();
  await expect(page.locator(".public-guest-checkout-note")).toContainText("Tracking stays in this browser.");
  await expect(page.locator(".public-guest-checkout-note details summary")).toHaveText("How seller contact works");
  await expect(page.getByText(/no account required/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Classic Test Shirt" })).toBeVisible();
  await expect(page.locator(".checkout-line")).toContainText("3×");
  await expect(page.locator(".checkout-line")).toContainText(/7,500/);
  await page.getByRole("button", { name: "Add one Classic Test Shirt" }).click();
  await expect(page.locator(".qc-shop-stepper strong")).toHaveText("4");
  await expect(page.locator(".checkout-line")).toContainText("4×");
  await expect(page.locator(".checkout-line")).toContainText(/10,000/);
});

test("storefront order summary updates with the cart and switches to the live server quote like Marketplace", async ({ page }) => {
  const quoteRequests = [];
  await page.route("**/api/orders/quote", async route => {
    const request = route.request().postDataJSON();
    quoteRequests.push(request);
    const items = request.items.map(item => {
      const product = storeFixture.products.find(candidate => candidate.id === item.id);
      return { id: item.id, name: product.name, price: product.price, quantity: item.quantity };
    });
    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const deliveryFee = request.fulfillment === "delivery" ? storeFixture.store.deliveryFee : 0;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      storeId: request.storeId, currency: "NGN", fulfillment: request.fulfillment, items,
      subtotal, deliveryFee, discount: 0, total: subtotal + deliveryFee,
      quoteVersion: "qa-storefront-quote-" + quoteRequests.length
    }) });
  });

  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  const summaryDialog = page.getByRole("dialog", { name: "Order summary" });
  const cartTrigger = page.locator(".public-cart-button");
  await expect(summaryDialog).toBeVisible();
  await expect(summaryDialog).toHaveAttribute("aria-modal", "true");
  await expect(cartTrigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(summaryDialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Increase Classic Test Shirt quantity" })).toBeFocused();
  await expect(cartTrigger).toHaveAttribute("aria-expanded", "false");
  await cartTrigger.click();
  await expect(summaryDialog).toBeVisible();

  const summary = summaryDialog.locator(".checkout-pricing-summary");
  const checkoutButton = summaryDialog.locator(".primary-button.big.full");
  await expect(summary).toHaveAttribute("aria-label", "Estimated order summary");
  await expect(summary).toContainText("Estimated subtotal");
  await expect(summary).toContainText("Estimated total");
  await expect(summary).toContainText(/2,500/);
  await expect(checkoutButton).toBeDisabled();

  await page.getByLabel("Your name").fill("Ada Test");
  await page.getByLabel("Email for guest order recovery").fill("ada@example.com");
  await page.locator("#public-checkout").getByLabel("Local phone number", { exact: true }).fill("8012345678");
  await expect(summary).toHaveAttribute("aria-label", "Server-priced order summary", { timeout: 20_000 });
  await expect(summary).toContainText("Subtotal");
  await expect(summary).toContainText("Total");
  await expect(summary).toContainText(/2,500/);
  await expect(checkoutButton).toBeEnabled();

  await page.locator(".checkout-line").getByRole("button", { name: "Add one Classic Test Shirt" }).click();
  await expect(checkoutButton).toBeDisabled();
  await expect.poll(() => quoteRequests.at(-1)?.items[0]?.quantity).toBe(2);
  await expect(summary).toHaveAttribute("aria-label", "Server-priced order summary", { timeout: 20_000 });
  await expect(summary).toContainText(/5,000/);
  await expect(checkoutButton).toBeEnabled();

  await page.getByRole("button", { name: "Delivery", exact: true }).click();
  await expect(summary).toHaveAttribute("aria-label", "Estimated order summary");
  await expect(summary).toContainText("Estimated delivery fee");
  await expect(summary).toContainText(/300/);
  await expect(checkoutButton).toBeDisabled();
  await page.getByLabel("Delivery address").fill("12 Market Road");
  await expect.poll(() => quoteRequests.at(-1)?.fulfillment).toBe("delivery");
  await expect.poll(() => quoteRequests.at(-1)?.address).toBe("12 Market Road");
  await expect(summary).toHaveAttribute("aria-label", "Server-priced order summary", { timeout: 20_000 });
  await expect(summary).toContainText("Delivery fee");
  await expect(summary).toContainText(/5,300/);
  await expect(checkoutButton).toBeEnabled();
});

test("storefront order creation and seller-status tracking work without an external messaging service", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem("qc_marketplace_cart", JSON.stringify({ "other-seller-product": 1 }));
  });
  const orderRequests = [];
  const messagingRequests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.includes("/api/whatsapp/")) messagingRequests.push(request.url());
  });
  await page.route("**/api/orders/quote", async route => {
    const request = route.request().postDataJSON();
    const items = request.items.map(item => ({ ...item, name: "Classic Test Shirt", price: 2500 }));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      storeId: request.storeId, currency: "NGN", fulfillment: request.fulfillment, items,
      subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500, quoteVersion: "qa-order-status-quote"
    }) });
  });
  await page.route("**/api/orders", async route => {
    orderRequests.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      orderId: "qa-status-independent-order", storeId: "qa-store-001", total: 2500, currency: "NGN",
      status: "new", paymentMethod: "pay_on_delivery", paymentStatus: "due_on_delivery",
      guestCheckout: true, confirmationToken: "c".repeat(64), sellerHandoffPhone: "+234 801 234 5678", createdAt: "2026-12-18T00:00:00.000Z"
    }) });
  });
  await page.route("**/api/orders/qa-status-independent-order/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orderId: "qa-status-independent-order", status: "new" })
  }));

  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  await page.getByLabel("Your name").fill("Ada Test");
  await page.getByLabel("Email for guest order recovery").fill("ada@example.com");
  await page.locator("#public-checkout").getByLabel("Local phone number", { exact: true }).fill("8012345678");
  const checkoutButton = page.locator("#public-checkout .primary-button.big.full");
  await expect(checkoutButton).toBeEnabled({ timeout: 20_000 });
  await expect(checkoutButton).toContainText("Place order");
  await checkoutButton.click();

  await expect.poll(() => orderRequests.length, { timeout: 10_000 }).toBe(1);
  const orderMonitor = page.getByRole("dialog", { name: "My orders & updates" });
  await expect(orderMonitor).toBeVisible();
  const orderCard = orderMonitor.locator(".customer-order-status-card");
  await expect(orderCard).toContainText("#qa-status");
  await orderCard.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(orderCard.locator(".customer-order-full-details")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Order created and saved. Track seller updates" })).toBeVisible();
  const handoff = orderMonitor.getByRole("link", { name: "Open in WhatsApp" });
  await expect(handoff).toBeVisible();
  await orderMonitor.getByText("Review prefilled message", { exact: true }).click();
  const messagePreview = orderMonitor.locator(".seller-order-handoff-preview pre");
  await expect(messagePreview).toBeVisible();
  await expect(messagePreview).toContainText("Order reference: qa-status-independent-order");
  await expect(handoff).toHaveAttribute("target", "_blank");
  await expect(handoff).toHaveAttribute("rel", "noopener noreferrer");
  const handoffHref = await handoff.getAttribute("href");
  const handoffUrl = new URL(handoffHref);
  expect(handoffUrl.hostname).toBe("wa.me");
  expect(handoffUrl.pathname).toBe("/2348012345678");
  expect(handoffUrl.searchParams.get("text")).toContain("Order reference: qa-status-independent-order");
  expect(handoffUrl.searchParams.get("text")).toContain("1 × Classic Test Shirt");
  expect(handoffUrl.searchParams.get("text")).not.toContain("ada@example.com");
  expect(page.context().pages()).toHaveLength(1);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_marketplace_cart") || "{}"))).toEqual({ "other-seller-product": 1 });
  await page.context().route("https://wa.me/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>WhatsApp handoff preview</title>" }));
  const whatsappPopupPromise = page.waitForEvent("popup");
  await handoff.click();
  const whatsappPopup = await whatsappPopupPromise;
  await expect(whatsappPopup).toHaveURL(handoffHref);
  await whatsappPopup.close();
  expect(messagingRequests).toEqual([]);
  expect(orderRequests).toHaveLength(1);
});

test("storefront checkout uploads buyer payment proof only after creating the order", async ({ page }) => {
  test.setTimeout(60_000);
  await stubPaymentReceiptOcr(page, { passed: true, reason: "likely-receipt", signals: ["payment or transaction wording", "an amount or currency"] });
  const events = [];
  let uploadedBody;
  await page.route("**/api/orders/quote", async route => {
    const request = route.request().postDataJSON();
    const items = request.items.map(item => ({ ...item, name: "Classic Test Shirt", price: 2500 }));
    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      storeId: request.storeId, currency: "NGN", fulfillment: request.fulfillment, items,
      subtotal, deliveryFee: 0, discount: 0, total: subtotal, quoteVersion: "qa-quote-v1"
    }) });
  });
  await page.route("**/api/orders", async route => {
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      orderId: "qa-order-001", storeId: "qa-store-001", total: 2500, currency: "NGN",
      status: "new", paymentMethod: "pay_on_delivery", paymentStatus: "due_on_delivery",
      paymentReceiptRequired: true, guestCheckout: true, confirmationToken: "a".repeat(64),
      createdAt: "2026-12-18T00:00:00.000Z"
    }) });
    events.push("order-created");
  });
  await page.route("**/api/orders/qa-order-001/payment-receipt", async route => {
    uploadedBody = route.request().postDataJSON();
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      uploaded: true, paymentStatus: "due_on_delivery",
      paymentReceipt: { id: "qa-receipt-001", fileName: uploadedBody.fileName, uploadedAt: "2026-12-18T00:00:01.000Z", uploadedBy: { type: "customer" } }
    }) });
    events.push("receipt-uploaded");
  });
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  await page.getByLabel("Your name").fill("Ada Test");
  await page.getByLabel("Email for guest order recovery").fill("ada@example.com");
  await page.locator("#public-checkout").getByLabel("Local phone number", { exact: true }).fill("8012345678");
  const receiptInput = page.locator(".payment-receipt-upload input[type=file]");
  await expect(receiptInput).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await receiptInput.setInputFiles({ name: "bank-transfer.png", mimeType: "image/png", buffer: Buffer.from("receipt-proof") });
  await expect(page.getByText("bank-transfer.png")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/OCR found payment or transaction wording/)).toBeVisible({ timeout: 15_000 });
  const checkoutButton = page.locator("#public-checkout .primary-button.big.full");
  await expect(checkoutButton).toBeEnabled({ timeout: 20_000 });
  await expect(checkoutButton).toContainText("Place order");
  await checkoutButton.click();
  await expect.poll(() => events, { timeout: 15_000 }).toEqual(["order-created", "receipt-uploaded"]);
  expect(uploadedBody.fileName).toBe("bank-transfer.png");
  expect(uploadedBody.imageDataUrl).toMatch(/^data:image\/png;base64,/);
  const orderMonitor = page.getByRole("dialog", { name: "My orders & updates" });
  const orderCard = orderMonitor.locator(".customer-order-status-card");
  await orderCard.getByRole("button", { name: "Open full order tracking" }).click();
  await expect(orderCard.locator(".customer-payment-proof").getByText("Receipt submitted — awaiting seller review", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(orderMonitor.getByText("Payment verified", { exact: true })).toHaveCount(0);
  await expect(orderMonitor.locator(".seller-order-handoff")).toHaveCount(0);
});

test("buyer receipt upload blocks an image OCR does not recognize as a receipt", async ({ page }) => {
  await stubPaymentReceiptOcr(page, { passed: false, reason: "not-receipt", signals: [] });
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  const receiptInput = page.locator(".payment-receipt-upload input[type=file]");
  await receiptInput.setInputFiles({ name: "random-photo.png", mimeType: "image/png", buffer: Buffer.from("random-photo") });
  await expect(page.getByRole("alert").filter({ hasText: /does not look like a payment receipt/i })).toBeVisible();
  await expect(page.getByText("random-photo.png")).toHaveCount(0);
});

test("marketplace checkout keeps payment receipt uploads separate for each seller", async ({ page }) => {
  await openMarketplace(page);
  const productCards = page.locator(".market-product-card");
  await productCards.nth(0).getByRole("button", { name: "Add to cart" }).click();
  await productCards.nth(1).getByRole("button", { name: "Add to cart" }).click();
  await page.locator(".market-cart-button").click();
  const sellerUploads = page.locator(".market-cart-group .payment-receipt-upload");
  await expect(page.getByText(/each seller has a separate optional receipt picker/i)).toBeVisible();
  await expect(sellerUploads).toHaveCount(2);
  const documentScrollBefore = await page.evaluate(() => document.documentElement.scrollTop);
  await page.getByRole("button", { name: "Receipt upload for Marketplace QA Seller Two" }).click();
  await expect(sellerUploads.nth(1)).toBeInViewport({ ratio: 0.1 });
  const cartScroll = await page.evaluate(() => ({
    document: document.documentElement.scrollTop,
    panel: document.querySelector(".market-cart-panel").scrollTop
  }));
  expect(cartScroll.document).toBe(documentScrollBefore);
  expect(cartScroll.panel).toBeGreaterThan(0);
  await expect(sellerUploads.nth(0)).toContainText("Your payment receipt for Marketplace QA Seller One");
  await expect(sellerUploads.nth(1)).toContainText("Your payment receipt for Marketplace QA Seller Two");
  await expect(sellerUploads.nth(0)).toContainText("This uploads to this order only.");
  await expect(sellerUploads.nth(1)).toContainText("This uploads to this order only.");
  await expect(sellerUploads.locator("input[type=file]").nth(0)).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await expect(sellerUploads.locator("input[type=file]").nth(1)).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
});

test("Marketplace monitors a guest order and lets the buyer upload its receipt from tracking", async ({ page }) => {
  await stubPaymentReceiptOcr(page, { passed: true, reason: "likely-receipt", signals: ["payment or transaction wording", "an amount or currency"] });
  const order = {
    id: "qa-market-order-001", guestCheckout: true, storeName: "Marketplace QA Seller One", storeSlug: "market-qa-one",
    storeId: "market-qa-001", fulfillment: "pickup", total: 2500, currency: "NGN", status: "new",
    paymentMethod: "seller_direct", paymentStatus: "pending", paymentReceiptRequired: true,
    createdAt: "2026-12-18T00:00:00.000Z", items: [{ id: "market-qa-product-1", name: "Marketplace QA Item 1", price: 2500, quantity: 1 }]
  };
  await page.addInitScript(savedOrder => {
    localStorage.setItem("qc_order_token:" + savedOrder.id, "b".repeat(64));
    localStorage.setItem("qc_guest_orders:" + savedOrder.storeId, JSON.stringify([savedOrder]));
  }, order);
  await page.route("**/api/orders/qa-market-order-001/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({
      orderId: order.id, status: "processing", fulfillment: "pickup", total: order.total, currency: "NGN",
      paymentStatus: "pending", paymentMethod: "seller_direct", paymentReceiptRequired: true,
      paymentReceipt: null, updatedAt: "2026-12-18T00:01:00.000Z"
    })
  }));
  await page.route("**/api/orders/qa-market-order-001/payment-receipt", async route => {
    const request = route.request().postDataJSON();
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      uploaded: true, paymentStatus: "pending",
      paymentReceipt: { id: "qa-market-receipt-001", fileName: request.fileName, uploadedAt: "2026-12-18T00:02:00.000Z", uploadedBy: { type: "customer" } }
    }) });
  });
  await openMarketplace(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const trigger = page.getByRole("button", { name: /My orders/ });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const orderCard = dialog.locator(".market-order-monitor-card").filter({ hasText: "Marketplace QA Seller One" });
  await expect(orderCard.locator(".market-order-status-pill")).toHaveText("Processing");
  const receiptInput = orderCard.locator(".payment-receipt-upload input[type=file]");
  await receiptInput.setInputFiles({ name: "transfer-proof.png", mimeType: "image/png", buffer: Buffer.from("receipt-proof") });
  await expect(orderCard.getByText("Receipt received — seller review pending")).toBeVisible();
  await expect(orderCard.getByText("Payment verified", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("Marketplace opens an empty order monitor as a focus-managed popup", async ({ page }) => {
  await openMarketplace(page);
  const trigger = page.getByRole("button", { name: /My orders/ });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "No orders to monitor yet" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("storefront cart additions persist in the shared shopping cart and restore after a page reload", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_marketplace_cart") || "{}"))).toEqual({ "qa-shirt": 1 });
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Order summary" })).toHaveCount(0);
  await expect(page.locator(".public-cart-button")).toContainText("1");
  await page.locator(".public-cart-button").click();
  const orderSummary = page.getByRole("dialog", { name: "Order summary" });
  await expect(orderSummary).toBeVisible();
  await expect(orderSummary.getByRole("heading", { name: "Checkout as guest" })).toBeVisible();
});

test("shared cart follows shoppers between Marketplace and seller storefronts", async ({ page }) => {
  const qaStore = { ...storeFixture.store, productCount: 1 };
  const otherStore = { id: "shared-cart-store-002", storeName: "Shared Cart Seller", slug: "shared-cart-seller", deliveryEnabled: true, productCount: 1 };
  const marketplaceData = {
    stores: [qaStore, otherStore],
    products: [
      { ...storeFixture.products[0], store: qaStore },
      { id: "shared-market-product", name: "Marketplace Shared Item", description: "A product from another marketplace seller.", store: otherStore, category: "Shared", price: 3200, stock: 4 }
    ]
  };
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(marketplaceData)
  }));
  await page.route("**/api/storefront/qa-store", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(storeFixture)
  }));
  await page.goto("/marketplace");

  await page.getByRole("button", { name: "Add to cart" }).nth(1).click();
  const marketplaceSharedCard = page.locator(".market-product-card").filter({ hasText: "Marketplace Shared Item" });
  const marketplaceQuantity = marketplaceSharedCard.locator(".market-product-quantity");
  await expect(marketplaceQuantity).toContainText("1");
  await marketplaceSharedCard.getByRole("button", { name: "Increase Marketplace Shared Item quantity" }).click();
  await expect(marketplaceQuantity).toContainText("2");
  await marketplaceSharedCard.getByRole("button", { name: "Decrease Marketplace Shared Item quantity" }).click();
  await expect(marketplaceQuantity).toContainText("1");
  await page.locator(".market-seller-name").filter({ hasText: "QuickCart QA Store" }).click();
  await expect(page).toHaveURL(/\/store\/qa-store$/);
  await expect(page.getByText("1 more item in your shared QuickCart cart")).toBeVisible();
  await page.getByRole("button", { name: "Review shared cart" }).click();
  await expect(page).toHaveURL(/\/marketplace\?cart=1$/);
  let cart = page.getByRole("dialog", { name: /Shopping cart/ });
  await expect(cart.getByText("Marketplace Shared Item")).toBeVisible();
  await expect(cart.locator(".market-cart-group")).toHaveCount(1);
  await page.getByRole("button", { name: "Close shopping cart" }).click();

  await page.locator(".market-seller-name").filter({ hasText: "QuickCart QA Store" }).click();
  await expect(page).toHaveURL(/\/store\/qa-store$/);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  await expect(page.locator(".public-cart-button")).toContainText("2");
  await page.getByRole("button", { name: "Close order summary" }).click();
  await page.getByRole("link", { name: "Browse all stores in the Marketplace" }).click();
  const cartButton = page.getByRole("button", { name: "Open shopping cart, 2 items" });
  await expect(cartButton).toBeVisible();
  await cartButton.click();
  cart = page.getByRole("dialog", { name: /Shopping cart/ });
  await expect(cart.getByText("Marketplace Shared Item")).toBeVisible();
  await expect(cart.getByText("Classic Test Shirt")).toBeVisible();
  await expect(cart.locator(".market-cart-group")).toHaveCount(2);
  await expect(cart.getByRole("button", { name: "Checkout all sellers" })).toBeVisible();
});

test("unauthenticated visitors cannot enter the private seller dashboard", async ({ page }) => {
  await page.goto("/app/overview");
  await expect(page).toHaveURL(/\/auth\/login$/);
  await expect(page.getByRole("heading", { name: /welcome back|sign in/i })).toBeVisible();
});

test("storefront and Marketplace have no horizontal page overflow at mobile viewport width", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openStore(page);
  await expect(page.locator(".public-featured-card")).toHaveCount(2);
  const storeDimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(storeDimensions.content).toBeLessThanOrEqual(storeDimensions.viewport + 1);
  const featuredCardLayout = await page.evaluate(() => {
    const hero = document.querySelector(".public-store-hero").getBoundingClientRect();
    return [...document.querySelectorAll(".public-featured-card")].map(card => {
      const rect = card.getBoundingClientRect();
      const transform = new DOMMatrixReadOnly(getComputedStyle(card).transform);
      return {
        insideHero: rect.left >= hero.left - 1 && rect.right <= hero.right + 1 && rect.top >= hero.top - 1 && rect.bottom <= hero.bottom + 1,
        rotation: Math.abs(transform.b) + Math.abs(transform.c)
      };
    });
  });
  expect(featuredCardLayout).toHaveLength(2);
  for (const card of featuredCardLayout) {
    expect(card.insideHero).toBe(true);
    expect(card.rotation).toBeLessThan(0.001);
  }

  await openMarketplace(page);
  await expect(page.locator(".market-hero-art .market-art-product")).toHaveCount(2);
  const marketplaceDimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(marketplaceDimensions.content).toBeLessThanOrEqual(marketplaceDimensions.viewport + 1);
});

test("Marketplace search, category and stock filters, sorting, and saved products work", async ({ page }) => {
  const store = { id: "market-filter-store", storeName: "Filter Shop", slug: "filter-shop", productCount: 3 };
  const fixture = {
    stores: [store],
    products: [
      { id: "market-wallet", name: "Leather Wallet", description: "A daily carry essential.", store, category: "Accessories", price: 5000, stock: 3, createdAt: "2026-12-16T00:00:00.000Z" },
      { id: "market-tote", name: "Canvas Tote", description: "A reusable shopping bag.", store, category: "Accessories", price: 800, stock: 0, createdAt: "2026-12-18T00:00:00.000Z" },
      { id: "market-vase", name: "Home Vase", description: "A ceramic table accent.", store, category: "Home", price: 1500, stock: 2, createdAt: "2026-12-17T00:00:00.000Z" }
    ]
  };
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(fixture)
  }));
  await page.goto("/marketplace");

  await expect(page.locator(".market-hero-cta")).toHaveAttribute("href", "#market-catalog");
  await expect(page.locator(".market-art-product")).toHaveCount(2);
  await expect(page.locator(".market-art-product-visual .product-artwork")).toHaveCount(2);
  const cards = page.locator(".market-product-card");
  await expect(cards).toHaveCount(3);
  const walletCard = cards.filter({ has: page.getByRole("heading", { name: "Leather Wallet" }) });
  const toteCard = cards.filter({ has: page.getByRole("heading", { name: "Canvas Tote" }) });
  await expect(walletCard.locator(".market-product-bottom span")).toHaveClass(/is-in-stock/);
  await expect(toteCard.locator(".market-product-bottom span")).toHaveClass(/is-out-of-stock/);
  await page.getByRole("button", { name: "Accessories", exact: true }).click();
  await expect(cards).toHaveCount(2);
  await page.getByLabel("Sort marketplace products").selectOption("low");
  await expect(cards.nth(0).getByRole("heading", { name: "Canvas Tote" })).toBeVisible();
  await expect(cards.nth(1).getByRole("heading", { name: "Leather Wallet" })).toBeVisible();

  await page.getByRole("button", { name: "In stock only" }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByRole("heading", { name: "Leather Wallet" })).toBeVisible();
  await page.getByRole("button", { name: "In stock only" }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search marketplace" }).fill("Home");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByRole("heading", { name: "Home Vase" })).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await page.getByRole("button", { name: "Save Leather Wallet" }).click();
  const savedToggle = page.getByRole("button", { name: "Show saved products, 1 saved" });
  await savedToggle.click();
  await expect(savedToggle).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByRole("heading", { name: "Leather Wallet" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_marketplace_favorites") || "[]"))).toEqual(["market-wallet"]);

  await page.reload();
  await expect(cards).toHaveCount(3);
  await page.getByRole("button", { name: "Show saved products, 1 saved" }).click();
  await expect(cards).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove Leather Wallet from saved products" })).toHaveAttribute("aria-pressed", "true");
});

test("Marketplace cart is an accessible dialog, persists through sign-in navigation, and restores focus", async ({ page }) => {
  test.setTimeout(90_000);
  await openMarketplace(page);
  await page.locator(".market-add-button").first().click();
  const cartButton = page.getByRole("button", { name: "Open shopping cart, 1 item" });
  await expect(cartButton).toHaveAttribute("aria-expanded", "false");
  await cartButton.click();
  const cartDialog = page.getByRole("dialog", { name: /Shopping cart/ });
  await expect(cartDialog).toBeVisible();
  await expect(cartDialog).toHaveAttribute("aria-modal", "true");
  const close = cartDialog.getByRole("button", { name: "Close shopping cart" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cartDialog).toHaveCount(0);
  await expect(cartButton).toBeFocused();

  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_marketplace_cart") || "{}"))).toEqual({ "market-qa-product-1": 1 });
  await page.reload();
  const restoredCartButton = page.getByRole("button", { name: "Open shopping cart, 1 item" });
  await expect(restoredCartButton).toBeVisible();
  await restoredCartButton.click();
  await expect(page.getByRole("dialog", { name: /Shopping cart/ }).getByText("Marketplace QA Item 1")).toBeVisible();
  await page.getByRole("button", { name: "Close shopping cart" }).click();

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/marketplace\/auth\/login$/);
  await expect(page.getByLabel("Email address")).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(page).toHaveURL(/\/marketplace$/);
  await expect(page.getByRole("button", { name: "Open shopping cart, 1 item" })).toBeVisible();
});

test("Marketplace catalogue failures show a retry and recover when the API returns", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/marketplace", route => {
    requests += 1;
    if (requests === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Catalogue is temporarily unavailable." }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(marketplaceFixture) });
  });
  await page.goto("/marketplace");
  await expect(page.getByRole("alert").filter({ hasText: "Marketplace unavailable" })).toBeVisible();
  await expect(page.getByText("Catalogue is temporarily unavailable.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Marketplace QA Item 1" })).toBeVisible();
  expect(requests).toBe(2);
});

test("Marketplace multi-seller checkout uses server quotes and uploads each receipt to its own order", async ({ page }) => {
  test.setTimeout(60_000);
  await stubPaymentReceiptOcr(page, { passed: true, reason: "likely-receipt", signals: ["payment or transaction wording", "an amount or currency"] });
  const quoteRequests = [];
  const orderRequests = [];
  const receiptUploads = [];
  const messagingRequests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.includes("/api/whatsapp/")) messagingRequests.push(request.url());
  });

  await page.route("**/api/orders/quote", async route => {
    const request = route.request().postDataJSON();
    quoteRequests.push(request);
    const items = request.items.map(item => {
      const product = marketplaceFixture.products.find(candidate => candidate.id === item.id);
      return { id: item.id, name: product.name, price: product.price, quantity: item.quantity };
    });
    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      storeId: request.storeId, currency: "NGN", fulfillment: request.fulfillment, items,
      subtotal, deliveryFee: 0, discount: 0, total: subtotal, quoteVersion: "qa-quote-" + request.storeId
    }) });
  });
  await page.route("**/api/orders", async route => {
    const request = route.request().postDataJSON();
    orderRequests.push(request);
    const number = orderRequests.length;
    const total = request.items.reduce((sum, item) => {
      const product = marketplaceFixture.products.find(candidate => candidate.id === item.id);
      return sum + product.price * item.quantity;
    }, 0);
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      orderId: "qa-market-created-" + number, storeId: request.storeId, total, currency: "NGN",
      status: "new", paymentMethod: "seller_direct", paymentStatus: "pending", paymentReceiptRequired: true,
      guestCheckout: true, confirmationToken: "a".repeat(64),
      sellerHandoffPhone: request.storeId === "market-qa-001" ? "+234 801 111 1111" : "+234 802 222 2222",
      createdAt: "2026-12-18T00:00:00.000Z"
    }) });
  });
  await page.route("**/api/orders/*/payment-receipt", async route => {
    const orderId = new URL(route.request().url()).pathname.split("/").at(-2);
    const request = route.request().postDataJSON();
    receiptUploads.push({ orderId, fileName: request.fileName });
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      uploaded: true, paymentStatus: "pending",
      paymentReceipt: { id: "receipt-" + orderId, fileName: request.fileName, uploadedAt: "2026-12-18T00:01:00.000Z", uploadedBy: { type: "customer" } }
    }) });
  });
  await page.route("**/api/orders/qa-market-created-*/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ status: "new", paymentStatus: "pending" })
  }));

  await openMarketplace(page);
  const productCards = page.locator(".market-product-card");
  await productCards.nth(0).getByRole("button", { name: "Add to cart" }).click();
  await productCards.nth(1).getByRole("button", { name: "Add to cart" }).click();
  await page.locator(".market-cart-button").click();
  await page.getByLabel("Your name").fill("Ada Test");
  await page.getByLabel("Email for guest order recovery").fill("ada@example.com");
  await page.getByRole("dialog", { name: /Shopping cart/ }).getByLabel("Local phone number", { exact: true }).fill("8012345678");

  const receiptInputs = page.locator(".market-cart-group .payment-receipt-upload input[type=file]");
  await expect(receiptInputs).toHaveCount(2);
  await receiptInputs.nth(0).setInputFiles({ name: "seller-one-receipt.png", mimeType: "image/png", buffer: Buffer.from("seller-one-receipt") });
  await receiptInputs.nth(1).setInputFiles({ name: "seller-two-receipt.png", mimeType: "image/png", buffer: Buffer.from("seller-two-receipt") });
  await expect(page.getByText("seller-one-receipt.png")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("seller-two-receipt.png")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".market-quote-summary")).toHaveCount(2, { timeout: 20_000 });
  expect(quoteRequests.map(request => request.storeId).sort()).toEqual(["market-qa-001", "market-qa-002"]);
  await expect(page.getByRole("button", { name: "Checkout all sellers" })).toBeEnabled({ timeout: 10_000 });
  await page.getByRole("button", { name: "Checkout all sellers" }).click();

  const orderMonitor = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(orderMonitor).toBeVisible();
  await expect(orderMonitor.locator(".market-order-monitor-card")).toHaveCount(2);
  await expect.poll(() => orderRequests.length).toBe(2);
  await expect.poll(() => receiptUploads.length).toBe(2);
  expect(new Set(orderRequests.map(request => request.storeId)).size).toBe(2);
  expect(receiptUploads).toEqual([
    { orderId: "qa-market-created-1", fileName: "seller-one-receipt.png" },
    { orderId: "qa-market-created-2", fileName: "seller-two-receipt.png" }
  ]);
  await expect(page.getByText(/Payment receipt sent to Marketplace QA Seller One for seller review/)).toBeVisible();
  await expect(page.getByText(/Payment receipt sent to Marketplace QA Seller Two for seller review/)).toBeVisible();
  await expect(page.getByText("Payment verified", { exact: true })).toHaveCount(0);
  expect(messagingRequests).toEqual([]);
  await expect(orderMonitor.getByText("Marketplace QA Seller One")).toBeVisible();
  await expect(orderMonitor.getByText("Marketplace QA Seller Two")).toBeVisible();
  const handoffLinks = page.locator(".market-results .seller-order-handoff-link");
  await expect(handoffLinks).toHaveCount(2);
  await expect(handoffLinks.first()).toHaveAttribute("target", "_blank");
  const handoffHrefs = await handoffLinks.evaluateAll(links => links.map(link => link.href));
  const handoffs = handoffHrefs.map(href => {
    const url = new URL(href);
    const text = url.searchParams.get("text") || "";
    return { phone: url.pathname.slice(1), orderId: text.match(/^Order reference: (.+)$/m)?.[1], text, href };
  });
  const sellerOneHandoff = handoffs.find(item => item.orderId === "qa-market-created-1");
  const sellerTwoHandoff = handoffs.find(item => item.orderId === "qa-market-created-2");
  expect(sellerOneHandoff.phone).toBe("2348011111111");
  expect(sellerOneHandoff.text).toContain("Marketplace QA Item 1");
  expect(sellerOneHandoff.text).not.toContain("Marketplace QA Item 2");
  expect(sellerTwoHandoff.phone).toBe("2348022222222");
  expect(sellerTwoHandoff.text).toContain("Marketplace QA Item 2");
  expect(sellerTwoHandoff.text).not.toContain("Marketplace QA Item 1");
  expect(page.context().pages()).toHaveLength(1);
  await orderMonitor.getByRole("button", { name: "Close order monitoring" }).click();
  await page.context().route("https://wa.me/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>WhatsApp handoff preview</title>" }));
  const whatsappPopupPromise = page.waitForEvent("popup");
  await handoffLinks.first().click();
  const whatsappPopup = await whatsappPopupPromise;
  await expect(whatsappPopup).toHaveURL(await handoffLinks.first().getAttribute("href"));
  await whatsappPopup.close();
  expect(orderRequests).toHaveLength(2);
});

test("Marketplace guest recovery requests and one-time links restore secure order monitoring", async ({ page }) => {
  const recoveryToken = "d".repeat(64);
  const confirmationToken = "e".repeat(64);
  let recoveryRequest;
  let claimRequest;
  const recoveredOrder = {
    orderId: "qa-recovered-market-order", storeId: "market-qa-001", storeName: "Marketplace QA Seller One",
    storeSlug: "market-qa-one", fulfillment: "pickup", paymentMethod: "seller_direct", paymentStatus: "pending",
    paymentReceiptRequired: true, total: 2500, currency: "NGN", status: "new", createdAt: "2026-12-18T00:00:00.000Z",
    items: [{ id: "market-qa-product-1", name: "Marketplace QA Item 1", price: 2500, quantity: 1 }], confirmationToken
  };
  const secondRecoveredOrder = {
    ...recoveredOrder, orderId: "qa-recovered-market-order-two", total: 3500, status: "confirmed",
    createdAt: "2026-12-18T00:01:00.000Z", confirmationToken: "f".repeat(64),
    items: [{ id: "market-qa-product-1", name: "Second recovered item", price: 3500, quantity: 1 }]
  };
  await page.route("**/api/orders/guest-recovery/request", async route => {
    recoveryRequest = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "If matching guest orders were found, a recovery link was sent." }) });
  });
  await page.route("**/api/orders/guest-recovery/claim", async route => {
    claimRequest = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orders: [recoveredOrder, secondRecoveredOrder] }) });
  });
  await page.route("**/api/orders/qa-recovered-market-order/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orderId: recoveredOrder.orderId, status: "processing", paymentStatus: "pending", paymentReceiptRequired: true, updatedAt: "2026-12-18T00:02:00.000Z" })
  }));
  await page.route("**/api/orders/qa-recovered-market-order-two/customer-status", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orderId: secondRecoveredOrder.orderId, status: secondRecoveredOrder.status, paymentStatus: "pending", paymentReceiptRequired: true, updatedAt: secondRecoveredOrder.createdAt })
  }));
  await page.route("**/api/storefront/market-qa-one", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ store: marketplaceFixture.stores[0], products: marketplaceFixture.products.filter(product => product.store.id === "market-qa-001") })
  }));
  await openMarketplace(page);
  const recoveryForm = page.locator(".market-recovery-form");
  await recoveryForm.getByLabel("Email used at checkout").fill("ADA@example.com");
  await recoveryForm.getByLabel("Local phone number", { exact: true }).fill("8012345678");
  await recoveryForm.getByRole("button", { name: "Email me a recovery link" }).click();
  await expect(page.getByText("If matching guest orders were found, a recovery link was sent.")).toBeVisible();
  expect(recoveryRequest).toEqual({ email: "ada@example.com", phone: "+2348012345678" });

  await page.evaluate(token => { window.location.hash = "recover=" + token; }, recoveryToken);
  await expect(page.getByText(/Recovered 2 guest orders/)).toBeVisible({ timeout: 15_000 });
  expect(claimRequest).toEqual({ token: recoveryToken });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("qc_order_token:qa-recovered-market-order"))).toBe(confirmationToken);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_guest_orders:market-qa-001") || "[]").map(order => order.id))).toContain("qa-recovered-market-order");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("qc_guest_orders:market-qa-001") || "[]").map(order => order.id))).toContain("qa-recovered-market-order-two");
  await page.getByRole("button", { name: /My orders/ }).click();
  const orderMonitor = page.getByRole("dialog", { name: "My orders & tracking" });
  await expect(orderMonitor.locator(".market-order-monitor-card")).toHaveCount(2);
  await orderMonitor.getByRole("button", { name: "Close order monitoring" }).click();
  let documentNavigations = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigations++;
  });
  const navigationCountBefore = documentNavigations;
  await page.locator(".market-recovery .market-checkout-results a[href$='qa-recovered-market-order']").click();
  await expect(page).toHaveURL(/\/store\/market-qa-one\?trackingOrderId=qa-recovered-market-order$/);
  expect(documentNavigations).toBe(navigationCountBefore);
  const selectedOrderDialog = page.getByRole("dialog", { name: "My orders & updates" });
  await expect(selectedOrderDialog.locator(".customer-order-status-card")).toHaveCount(1);
  await expect(selectedOrderDialog.locator(".customer-order-status-card")).toContainText("Marketplace QA Item 1");
  await expect(selectedOrderDialog.getByText("Second recovered item")).toHaveCount(0);
});

test("Marketplace demo keeps checkout local and explains preview-only actions", async ({ page }) => {
  test.setTimeout(90_000);
  let orderRequests = 0;
  await page.route("**/api/orders", async route => {
    orderRequests += 1;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Demo must not submit orders." }) });
  });
  await page.goto("/ad-demo");
  await expect(page.getByText("QUICKCART BUYER MARKETPLACE")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Sign-in is not part of this preview.");
  await page.locator(".market-add-button").first().click();
  const cartButton = page.getByRole("button", { name: "Open shopping cart, 1 item" });
  await expect(cartButton).toBeVisible();
  await cartButton.click();
  const cartDialog = page.getByRole("dialog", { name: /Shopping cart/ });
  await expect(cartDialog.getByText(/Preview cart only/)).toBeVisible();
  await cartDialog.getByRole("button", { name: "Preview checkout" }).click();
  await expect(cartDialog.getByRole("status")).toContainText("Demo checkout only");
  expect(orderRequests).toBe(0);
});
