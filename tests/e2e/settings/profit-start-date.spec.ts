import { expect, test } from "@playwright/test";

test("分润起算日期保存、刷新回显和清空", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/settings/config-center/business/company-profit");
  const date = page.getByLabel("分润起算日期", { exact: true });
  await expect(date).toBeVisible();
  await date.fill("2026-10-16");
  await date.press("Tab");
  const saved = page.waitForResponse(response => response.request().method() === "PUT" && response.url().includes("/profit-allocation/start-date"));
  await page.getByRole("button", { name: "保存起算日期" }).click();
  expect((await saved).ok()).toBeTruthy();
  await page.reload();
  await expect(date).toHaveValue("2026-10-16");

  await date.fill("");
  await date.press("Tab");
  const cleared = page.waitForResponse(response => response.request().method() === "PUT" && response.url().includes("/profit-allocation/start-date"));
  await page.getByRole("button", { name: "保存起算日期" }).click();
  expect((await cleared).ok()).toBeTruthy();
  await page.reload();
  await expect(date).toHaveValue("");
});
