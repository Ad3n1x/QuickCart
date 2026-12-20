import { test, expect } from "@playwright/test";
import { expectFloatingLanguageControl } from "./helpers/language-control.js";

const sellerStore = {
  id: "signout-seller-store",
  storeName: "Sign Out QA Store",
  slug: "signout-qa-store",
  tagline: "A fixture for sign-out checks.",
  deliveryEnabled: false,
  primaryColor: "#b44526"
};

async function seedSellerSession(page) {
  await page.addInitScript(() => {
    // addInitScript also runs on reload; seed only the first document so reload tests
    // exercise the credentials left by the app rather than silently restoring them.
    if (sessionStorage.getItem("qc_e2e_signout_seller_seeded") === "1") return;
    localStorage.setItem("quickcart_token", "seller-session-token");
    localStorage.setItem("quickcart_store_id", "signout-seller-store");
    localStorage.setItem("quickcart_login_at", String(Date.now()));
    sessionStorage.setItem("qc_landing_y", "920");
    sessionStorage.setItem("qc_e2e_signout_seller_seeded", "1");
  });
  await page.route("**/api/me", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      user: { id: "signout-seller-user", name: "Amina Seller", email: "seller@example.com" },
      store: sellerStore,
      stores: [sellerStore]
    })
  }));
  await page.route("**/api/products", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ products: [] })
  }));
  await page.route("**/api/orders", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orders: [] })
  }));
  await page.route("**/api/plan", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ plan: "Free" })
  }));
  await page.route("**/api/discounts", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ discounts: [] })
  }));
}

function seedBuyerSession(page) {
  return page.addInitScript(() => {
    localStorage.setItem("quickcart_customer_token", "buyer-session-token");
    localStorage.setItem("quickcart_customer", JSON.stringify({
      id: "signout-buyer-user", name: "Amina Buyer", email: "buyer@example.com", phone: "+2348012345678"
    }));
  });
}

const storefrontFixture = {
  store: {
    id: "signout-storefront",
    storeName: "Sign Out Storefront",
    slug: "signout-storefront",
    tagline: "A fixture for buyer sign-out.",
    deliveryEnabled: false
  },
  products: [{
    id: "signout-product",
    name: "Sign Out Test Item",
    description: "Used to confirm guest checkout remains available.",
    price: 2500,
    stock: 3,
    active: true,
    emoji: "🛍️"
  }]
};

const marketplaceFixture = {
  stores: [{ id: "signout-market-store", storeName: "Sign Out Market Seller", slug: "signout-market-seller" }],
  products: [{
    id: "signout-market-item",
    name: "Sign Out Market Item",
    description: "Used to confirm the marketplace cart is preserved.",
    store: { id: "signout-market-store", storeName: "Sign Out Market Seller", slug: "signout-market-seller" },
    category: "QA",
    price: 1800,
    stock: 4
  }]
};

test("seller sign-out clears seller credentials and returns to the public homepage with confirmation", async ({ page }) => {
  await seedSellerSession(page);
  await page.goto("/app/overview");

  await expect(page.getByRole("heading", { name: /Good (morning|afternoon|evening), Amina\./ })).toBeVisible();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Turn your WhatsApp audience into a real storefront." })).toBeVisible();
  await expect(page.locator(".qc-notice")).toContainText("Signed out");
  await expect(page.locator(".qc-notice")).toContainText("QuickCart homepage");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#12392d");
  await expect.poll(() => page.evaluate(() => ({
    token: localStorage.getItem("quickcart_token"),
    storeId: localStorage.getItem("quickcart_store_id"),
    loginAt: localStorage.getItem("quickcart_login_at"),
    pendingNotice: sessionStorage.getItem("qc_sign_out_notice_v1")
  }))).toEqual({ token: null, storeId: null, loginAt: null, pendingNotice: null });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Turn your WhatsApp audience into a real storefront." })).toBeVisible();
  await expect(page.locator(".qc-notice")).toHaveCount(0);
});

test("seller sign-out remains available before first store setup", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("quickcart_token", "seller-session-token");
    localStorage.setItem("quickcart_store_id", "");
    localStorage.setItem("quickcart_login_at", String(Date.now()));
  });
  await page.route("**/api/me", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      user: { id: "signout-new-seller", name: "New Seller", email: "new-seller@example.com" },
      store: null,
      stores: []
    })
  }));
  await page.goto("/app/overview");

  await expect(page.getByRole("heading", { name: "Create your first store." })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".qc-notice")).toContainText("Signed out");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("quickcart_token"))).toBeNull();
});

test("buyer sign-out on the marketplace keeps the public route and shopping cart", async ({ page }) => {
  await seedBuyerSession(page);
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(marketplaceFixture)
  }));
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orders: [] })
  }));
  await page.goto("/marketplace");

  await expect(page.locator(".market-account")).toHaveText("Amina Buyer");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("button", { name: /Open shopping cart, 1 item/ })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  await expect(page).toHaveURL(/\/marketplace$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.locator(".market-account")).toHaveCount(0);
  await expect(page.locator(".qc-notice")).toContainText("Signed out");
  await expect(page.locator(".qc-notice")).toContainText("Keep exploring as a guest");
  await expect(page.getByRole("button", { name: /Open shopping cart, 1 item/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => ({
    token: localStorage.getItem("quickcart_customer_token"),
    customer: localStorage.getItem("quickcart_customer"),
    cart: JSON.parse(localStorage.getItem("qc_marketplace_cart") || "{}")
  }))).toEqual({ token: null, customer: null, cart: { "signout-market-item": 1 } });
});

test("buyer sign-out on a storefront retains the shop, offers guest checkout, and clears buyer details", async ({ page }) => {
  await seedBuyerSession(page);
  await page.route("**/api/storefront/signout-storefront", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(storefrontFixture)
  }));
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ orders: [] })
  }));
  await page.goto("/store/signout-storefront");

  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  await expect(page).toHaveURL(/\/store\/signout-storefront$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Increase Sign Out Test Item quantity/ }).click();
  await expect(page.getByRole("heading", { name: "Checkout as guest" })).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveValue("");
  await expect(page.getByLabel("Email for guest order recovery")).toHaveValue("");
  await expect(page.locator(".qc-notice")).toContainText("Signed out");
  await expect(page.locator(".qc-notice")).toContainText("Keep exploring as a guest");
  await expect.poll(() => page.evaluate(() => ({
    token: localStorage.getItem("quickcart_customer_token"),
    customer: localStorage.getItem("quickcart_customer")
  }))).toEqual({ token: null, customer: null });
});

test("admin sign-out clears the private session and returns to admin sign-in", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("quickcart_admin_token", "admin-session-token"));
  await page.route("**/api/admin/auth/me", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ admin: {
      id: "signout-admin",
      name: "QA Administrator",
      email: "admin@example.com",
      role: "owner",
      permissions: []
    } })
  }));
  await page.goto("/admin");

  await expect(page.getByRole("heading", { name: "Good to see you, QA Administrator." })).toBeVisible();
  await expectFloatingLanguageControl(page);
  await expect(page.locator(".admin-header-actions .qc-language-inline")).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out of admin" }).click();

  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByRole("heading", { name: "Administrator sign in" })).toBeVisible();
  await expectFloatingLanguageControl(page);
  await expect(page.getByRole("button", { name: "Back to QuickCart homepage" })).toHaveCount(0);
  await expect(page.locator(".qc-notice")).toContainText("Signed out");
  await expect(page.locator(".qc-notice")).toContainText("Control Centre");
  await expect.poll(() => page.evaluate(() => ({
    adminToken: sessionStorage.getItem("quickcart_admin_token"),
    pendingNotice: sessionStorage.getItem("qc_sign_out_notice_v1")
  }))).toEqual({ adminToken: null, pendingNotice: null });
});
