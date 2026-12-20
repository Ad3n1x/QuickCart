import { expect } from "@playwright/test";

export async function expectFloatingLanguageControl(page) {
  const control = page.locator(".qc-language-control--floating");
  await expect(control).toBeVisible();
  await expect(page.locator(".qc-language-inline")).toHaveCount(0);

  const box = await control.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  if (!box || !viewport) return;

  const isRtl = await page.locator("html").getAttribute("dir") === "rtl";
  const horizontalInset = isRtl ? box.x : viewport.width - box.x - box.width;
  const bottomInset = viewport.height - box.y - box.height;
  expect(box.y).toBeGreaterThan(viewport.height / 2);
  expect(horizontalInset).toBeGreaterThanOrEqual(8);
  expect(horizontalInset).toBeLessThanOrEqual(40);
  expect(bottomInset).toBeGreaterThanOrEqual(8);
  expect(bottomInset).toBeLessThanOrEqual(40);
}
