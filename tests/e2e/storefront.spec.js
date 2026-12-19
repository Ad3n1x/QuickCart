import { test, expect } from "@playwright/test";

const storeFixture = {
  store: {
    id: "qa-store-001",
    storeName: "QuickCart QA Store",
    slug: "qa-store",
    tagline: "A storefront used for automated quality checks.",
    deliveryEnabled: true,
    deliveryFee: 300,
    primaryColor: "#12392d"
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
    { id: "market-qa-001", storeName: "Marketplace QA Seller One", slug: "market-qa-one", deliveryEnabled: true, vendorPhone: "2348012345678" },
    { id: "market-qa-002", storeName: "Marketplace QA Seller Two", slug: "market-qa-two", deliveryEnabled: true, vendorPhone: "2348012345679" }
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

test("storefront renders products and makes sold-out inventory clear", async ({ page }) => {
  await openStore(page);
  await expect(page.getByRole("heading", { name: /find something/i })).toBeVisible();
  await expect(page.getByText("Classic Test Shirt")).toBeVisible();
  await expect(page.getByText("Canvas Test Bag")).toBeVisible();
  await expect(page.getByText("Sold out").first()).toBeVisible();
});

test("storefront order tracking opens in an accessible popup and Escape restores focus", async ({ page }) => {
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
  await expect(dialog.getByText("#qa-store", { exact: true })).toBeVisible();
  await expect(dialog.locator(".customer-order-message")).toContainText("WhatsApp checkout pending");
  await expect(dialog.locator(".customer-payment-proof")).toContainText("Payment receipt required");
  const closeButton = dialog.getByRole("button", { name: "Close order monitoring" });
  await expect(closeButton).toBeFocused();
  await dialog.getByRole("button", { name: "Save image" }).focus();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("storefront View image opens the product gallery and its close button works", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "View product photos of Classic Test Shirt" }).click();
  const viewer = page.getByRole("dialog", { name: "Product photos: Classic Test Shirt" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Classic Test Shirt image 1" })).toBeVisible();
  await viewer.getByRole("button", { name: "Close enlarged image" }).click();
  await expect(viewer).toHaveCount(0);
});

test("product search filters the catalogue without removing the search control", async ({ page }) => {
  await openStore(page);
  const search = page.getByPlaceholder("Search products…");
  await search.fill("Classic");
  await expect(page.getByText("Classic Test Shirt")).toBeVisible();
  await expect(page.getByText("Canvas Test Bag")).toHaveCount(0);
  await expect(search).toBeVisible();
});

test("guest can increase an in-stock product and keep cart quantity and totals in sync", async ({ page }) => {
  await openStore(page);
  const increase = page.getByRole("button", { name: "Increase Classic Test Shirt quantity" });
  await increase.click();
  await increase.click();
  await increase.click();
  await expect(page.locator(".qc-shop-stepper strong")).toHaveText("3");
  await expect(page.getByRole("heading", { name: "Checkout as guest" })).toBeVisible();
  await expect(page.getByText(/no account required/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Classic Test Shirt" })).toBeVisible();
  await expect(page.locator(".checkout-line")).toContainText("3×");
  await expect(page.locator(".checkout-line")).toContainText(/7,500/);
  await page.getByRole("button", { name: "Add one Classic Test Shirt" }).click();
  await expect(page.locator(".qc-shop-stepper strong")).toHaveText("4");
  await expect(page.locator(".checkout-line")).toContainText("4×");
  await expect(page.locator(".checkout-line")).toContainText(/10,000/);
});

test("storefront checkout uploads buyer payment proof only after creating the order", async ({ page }) => {
  test.setTimeout(60_000);
  await stubPaymentReceiptOcr(page, { passed: true, reason: "likely-receipt", signals: ["payment or transaction wording", "an amount or currency"] });
  await page.addInitScript(() => {
    window.open = () => ({ opener: null, closed: false, location: { replace: () => {} } });
  });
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
  await page.route("**/api/whatsapp/public-config", route =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ phoneNumber: "2348012345678" }) })
  );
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
  await page.getByLabel("Phone local number").fill("8012345678");
  const receiptInput = page.locator(".payment-receipt-upload input[type=file]");
  await expect(receiptInput).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await receiptInput.setInputFiles({ name: "bank-transfer.png", mimeType: "image/png", buffer: Buffer.from("receipt-proof") });
  await expect(page.getByText("bank-transfer.png")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/OCR found payment or transaction wording/)).toBeVisible({ timeout: 15_000 });
  const checkoutButton = page.locator("#public-checkout .primary-button.big.full");
  await expect(checkoutButton).toBeEnabled({ timeout: 20_000 });
  await expect(checkoutButton).toContainText("Continue on WhatsApp");
  await checkoutButton.click();
  await expect.poll(() => events, { timeout: 15_000 }).toEqual(["order-created", "receipt-uploaded"]);
  expect(uploadedBody.fileName).toBe("bank-transfer.png");
  expect(uploadedBody.imageDataUrl).toMatch(/^data:image\/png;base64,/);
  await expect(page.locator(".customer-payment-proof").getByText("Receipt submitted — awaiting seller review", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Payment verified", { exact: true })).toHaveCount(0);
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
  await page.locator(".market-add-button").nth(0).click();
  await page.locator(".market-add-button").nth(1).click();
  await page.locator(".market-cart-button").click();
  const sellerUploads = page.locator(".market-cart-group .payment-receipt-upload");
  await expect(page.getByText(/each seller has a separate optional receipt picker/i)).toBeVisible();
  await expect(sellerUploads).toHaveCount(2);
  await page.getByRole("button", { name: "Receipt upload for Marketplace QA Seller Two" }).click();
  await expect(sellerUploads.nth(1)).toBeInViewport();
  await expect(sellerUploads.nth(0)).toContainText("Your payment receipt for Marketplace QA Seller One");
  await expect(sellerUploads.nth(1)).toContainText("Your payment receipt for Marketplace QA Seller Two");
  await expect(sellerUploads.nth(0)).toContainText("Buyer upload");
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
  await expect(orderCard.getByText("Processing")).toBeVisible();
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

test("guest cart is persisted per store and restored after a page reload", async ({ page }) => {
  await openStore(page);
  await page.getByRole("button", { name: "Increase Classic Test Shirt quantity" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("qc_cart:qa-store-001:guest"))).toContain("qa-shirt");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Checkout as guest" })).toBeVisible();
});

test("unauthenticated visitors cannot enter the private seller dashboard", async ({ page }) => {
  await page.goto("/app/overview");
  await expect(page).toHaveURL(/\/auth\/login$/);
  await expect(page.getByRole("heading", { name: /welcome back|sign in/i })).toBeVisible();
});

test("storefront has no horizontal page overflow at mobile viewport width", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openStore(page);
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);
});
