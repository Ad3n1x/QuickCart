import { test, expect } from "@playwright/test";

test.describe("standalone public-page localization", () => {
  test("About copy, metadata, and accessibility labels follow the saved language", async ({ page }) => {
    await page.goto("/about.html");
    const languageSelect = page.locator("[data-static-language-select]");
    await expect(languageSelect).toBeVisible();
    await expect(languageSelect).toHaveValue("en-NG");

    await languageSelect.selectOption("fr");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.locator("nav")).toHaveAttribute("aria-label", "Navigation principale");
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "fr_FR");
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute("content", "website");
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "Découvrez QuickCart by AD3N1X : une plateforme indépendante de commerce et d’achat qui met en relation les acheteurs et les vendeurs et fournit aux entreprises des outils pratiques pour leurs boutiques et leurs commandes.");
    await expect(page.getByRole("heading", { name: "Le commerce et les achats, réunis." })).toBeVisible();
    await expect(page.locator("title")).toHaveText("À propos de QuickCart by AD3N1X — Plateforme de commerce et de vente");
    await expect(languageSelect).toHaveValue("fr");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("heading", { name: "Le commerce et les achats, réunis." })).toBeVisible();

    await page.goto("/faq.html");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.locator("title")).toHaveText("QuickCart by AD3N1X — Questions fréquentes");
    await expect(page.getByRole("heading", { name: "Questions fréquentes" })).toBeVisible();
  });

  test("the storefront bridge exposes a selector and localizes its runtime fallback", async ({ page }) => {
    await page.goto("/store.html");
    const languageSelect = page.locator("[data-static-language-select]");
    await expect(languageSelect).toBeVisible();
    await expect(page.getByRole("heading", { name: "Storefront link unavailable" })).toBeVisible();

    await languageSelect.selectOption("yo-NG");
    await expect(page.locator("html")).toHaveAttribute("lang", "yo-NG");
    await expect(page.getByRole("heading", { name: "Ìjápọ̀ ilé ìtajà kò sí" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Ṣàwárí ọjà" })).toBeVisible();
    await expect(languageSelect).toHaveValue("yo-NG");
  });
});
