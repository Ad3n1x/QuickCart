import { test, expect } from "@playwright/test";
import { expectFloatingLanguageControl } from "./helpers/language-control.js";

test.describe("homepage navigation", () => {
  test("desktop navigation exposes direct destinations and in-page section links", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expectFloatingLanguageControl(page);

    const navigation = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(navigation).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Live demo" })).toHaveAttribute("href", /\/story-demo$/);
    await expect(navigation.getByRole("link", { name: "Features" })).toHaveAttribute("href", "#features");
    await expect(navigation.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "#how");
    await expect(navigation.getByRole("link", { name: "FAQ" })).toHaveAttribute("href", "#faq");
    await expect(navigation.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(navigation.getByRole("button", { name: "Get started" })).toBeVisible();
    await expect(navigation.getByRole("button", { name: "Open navigation menu" })).toBeHidden();
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeAttached();

    await navigation.getByRole("link", { name: "Features" }).click();
    await expect(page).toHaveURL(/#features$/);
    await expect(page.getByRole("heading", { name: "Everything you need to sell simply." })).toBeVisible();

    await navigation.getByRole("link", { name: "Marketplace" }).click();
    await expect(page).toHaveURL(/\/marketplace$/);
  });

  test("landing copy and accessible navigation labels follow the selected French locale", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/");
    await page.locator(".qc-language-trigger").click();
    const languageDialog = page.getByRole("dialog", { name: "Choose your language" });
    await languageDialog.getByLabel("Language").selectOption("fr");

    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "fr_FR");
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "QuickCart by AD3N1X est une plateforme globale de commerce qui met en relation les acheteurs et les vendeurs indépendants et fournit aux entreprises des outils pour leurs boutiques, leurs produits et la gestion des commandes.");
    await expect(page.locator(".qc-language-trigger")).toHaveAttribute("aria-label", "Changer de langue: Français");
    const navigation = page.getByRole("navigation", { name: "Navigation principale" });
    await expect(navigation).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Page d’accueil QuickCart" })).toBeVisible();
    await expect(page.locator(".landing-skip-link")).toHaveText("Aller au contenu principal");

    const menu = navigation.getByRole("button", { name: "Ouvrir le menu de navigation" });
    await menu.click();
    const closeMenu = navigation.getByRole("button", { name: "Fermer le menu de navigation" });
    await expect(closeMenu).toHaveAttribute("aria-expanded", "true");
    await expect(navigation.getByRole("link", { name: "Fonctionnalités" })).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Démo en direct" })).toBeVisible();

    await expect(page.getByRole("heading", { name: "Transformez votre audience en véritable boutique en ligne." })).toBeVisible();
    await expect(page.locator("#features").getByRole("heading", { name: "Tout ce qu'il faut pour vendre simplement." })).toBeVisible();
    await expect(page.locator("#features article h3").first()).toHaveText("Boutiques en ligne");
    await expect(page.locator(".preview-main")).toContainText("Aperçu illustratif du tableau de bord");
    await expect(page.locator("#faq summary").first()).toContainText("Qu’est-ce que QuickCart by AD3N1X ?");

    const footer = page.getByRole("navigation", { name: "Navigation de pied de page" });
    await expect(footer).toBeVisible();
    await expect(footer.getByRole("link", { name: "Fonctionnalités" })).toBeVisible();
    await expect(page.locator(".landing-footer-meta")).toContainText("Conçu et développé par");
  });

  test("mobile navigation stays compact and its disclosure is keyboard accessible", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/");
    await expectFloatingLanguageControl(page);

    const navigation = page.getByRole("navigation", { name: "Primary navigation" });
    const menuToggle = navigation.getByRole("button", { name: /navigation menu/ });
    await expect(navigation).toBeVisible();
    await expect(menuToggle).toBeVisible();
    await expect(navigation.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(navigation.getByRole("button", { name: "Get started" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(menuToggle).toHaveAttribute("aria-expanded", "false");

    await menuToggle.click();
    await expect(menuToggle).toHaveAttribute("aria-expanded", "true");
    await expect(navigation.getByRole("link", { name: "Features" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menuToggle).toHaveAttribute("aria-expanded", "false");
    await expect(menuToggle).toBeFocused();

    await menuToggle.click();
    await navigation.getByRole("link", { name: "How it works" }).click();
    await expect(page).toHaveURL(/#how$/);
    await expect(page.locator("#how")).toBeFocused();
    await expect(menuToggle).toHaveAttribute("aria-expanded", "false");
  });

  test("the home mark clears section state and returns the reader to the top", async ({ page }) => {
    await page.goto("/#faq");
    const homeMark = page.getByRole("link", { name: "QuickCart homepage" }).first();
    await expect(page.locator("#faq")).toBeVisible();

    await homeMark.click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem("qc_landing_y"))).toBeNull();
  });

  test("sign-in and get-started actions route to their matching account flows", async ({ page }) => {
    await page.goto("/");
    const navigation = page.getByRole("navigation", { name: "Primary navigation" });

    await navigation.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expectFloatingLanguageControl(page);

    await page.goto("/");
    await navigation.getByRole("button", { name: "Get started" }).click();
    await expect(page).toHaveURL(/\/auth\/signup$/);
  });
});
