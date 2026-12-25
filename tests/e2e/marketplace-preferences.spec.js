import { test, expect } from "@playwright/test";
import { expectFloatingLanguageControl } from "./helpers/language-control.js";

const marketplace = {
  stores: [{ id: "appearance-store", storeName: "Appearance QA Store", slug: "appearance-qa", tagline: "A theme test store", deliveryEnabled: true, productCount: 1 }],
  products: [{
    id: "appearance-product",
    name: "Theme Test Product",
    description: "A product used to verify marketplace accent changes.",
    category: "Clothing",
    price: 1200,
    stock: 4,
    store: { id: "appearance-store", storeName: "Appearance QA Store", slug: "appearance-qa", deliveryEnabled: true }
  }]
};

async function openMarketplace(page) {
  await page.route("**/api/marketplace", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(marketplace)
  }));
  await page.route("**/api/customer/orders", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ orders: [] })
  }));
  await page.goto("/marketplace");
}

test("guest buyers can change language without crowding Marketplace header actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMarketplace(page);

  const languageTrigger = page.getByRole("button", { name: "Change language: English" });
  await expectFloatingLanguageControl(page);
  await expect(languageTrigger).toBeVisible();
  await expect(page.locator(".market-nav-actions .qc-language-inline")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change marketplace appearance" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const appearanceButton = page.getByRole("button", { name: "Change marketplace appearance" });
  await appearanceButton.click();
  const dialog = page.getByRole("dialog", { name: "Marketplace appearance" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Ocean accent color" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("quickcart_ui_color:buyer:marketplace"))).toBe("#4169e1");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#4169e1");
  await expect.poll(() => page.locator(".market-add-button").evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgb(65, 105, 225)");

  await dialog.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);

  await languageTrigger.click();
  const languageDialog = page.getByRole("dialog", { name: "Choose your language" });
  await expect(languageDialog).toBeVisible();
  await languageDialog.getByLabel("Language").selectOption("fr");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.getByRole("heading", { name: "Trouvez votre prochain coup de cœur." })).toBeVisible();
  await expect(page.locator(".market-appearance-button")).toHaveAttribute("aria-label", "Modifier l'apparence de la marketplace");
  await expect(page.locator(".market-search input")).toHaveAttribute("aria-label", "Rechercher sur la marketplace");
  await expect(page.locator(".market-search input")).toHaveAttribute("placeholder", "Rechercher des produits, boutiques ou catégories…");
  await expect(page.locator(".market-favorite-button")).toHaveAttribute("aria-label", "Enregistrer Theme Test Product dans les produits enregistrés");
  await expect(page.locator(".market-art-product-copy strong")).toHaveText("Theme Test Product");
  await expect(page.locator(".market-product-info h3")).toHaveText("Theme Test Product");
  await expect(page.locator(".market-product-category")).toHaveText("Clothing");
  await expect(page.locator(".market-categories button").first()).toHaveText("Tout");
  await expect(page.locator(".market-categories button").nth(1)).toHaveText("Clothing");
  await page.locator(".qc-language-trigger").click();
  await page.locator(".market-add-button").click();
  await expect(page.locator(".market-product-quantity button").first()).toHaveAttribute("aria-label", "Réduire la quantité de Theme Test Product");
  await expect(page.locator(".market-product-quantity button").last()).toHaveAttribute("aria-label", "Augmenter la quantité de Theme Test Product");

  await page.locator(".qc-language-trigger").click();
  await page.locator(".qc-language-popover select").selectOption("ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator(".market-favorite-button")).toHaveAttribute("aria-label", "حفظ Theme Test Product ضمن المنتجات المحفوظة");
  await expect(page.locator(".market-product-quantity button").first()).toHaveAttribute("aria-label", "تقليل كمية Theme Test Product");
  await expect(page.locator(".market-product-quantity button").last()).toHaveAttribute("aria-label", "زيادة كمية Theme Test Product");
  await expect(page.locator(".market-product-info h3")).toHaveText("Theme Test Product");
  await expectFloatingLanguageControl(page);
});

test("seller workspace exposes language controls and keeps its store theme picker", async ({ page }) => {
  const store = { id: "seller-language-e2e-store", storeName: "Language QA Store", slug: "language-qa", primaryColor: "#12392d" };
  let savedPrimaryColor = "";
  await page.addInitScript(() => {
    localStorage.setItem("quickcart_token", "seller-language-e2e-token");
    localStorage.setItem("quickcart_store_id", "seller-language-e2e-store");
  });
  await page.route("**/api/me", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      user: { id: "seller-language-e2e", name: "Test Seller", email: "seller@example.com" },
      store,
      stores: [store]
    })
  }));
  await page.route("**/api/store", route => {
    if (route.request().method() === "PUT") {
      savedPrimaryColor = route.request().postDataJSON().primaryColor;
      store.primaryColor = savedPrimaryColor;
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ store }) });
  });
  await page.route("**/api/integrations/mcp-tokens**", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ tokens: [] })
  }));
  await page.route("**/api/products", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [] }) }));
  await page.route("**/api/orders", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orders: [] }) }));
  await page.route("**/api/plan", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ plan: "Free" }) }));
  await page.route("**/api/discounts", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ discounts: [] }) }));

  await page.goto("/app/overview");
  await expectFloatingLanguageControl(page);
  await expect(page.locator(".topbar-leading .qc-language-inline")).toHaveCount(0);
  const languageTrigger = page.locator(".qc-language-trigger");
  await languageTrigger.click();
  await page.locator(".qc-language-popover select").selectOption("es");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await languageTrigger.click();
  await page.locator(".qc-language-popover select").selectOption("en-NG");
  await page.goto("/app/settings");
  await expectFloatingLanguageControl(page);

  const picker = page.locator(".interface-theme-picker");
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Ocean accent color" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("quickcart_ui_color:seller-language-e2e-store"))).toBe("#4169e1");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#4169e1");
  await expect.poll(() => savedPrimaryColor).toBe("#4169e1");
});
