import { expect, type Locator, type Page } from "@playwright/test";

export async function fillOrderAccount(
  page: Page, dialog: Locator, game: string, account: string, action: "click" | "tap" = "click",
) {
  await dialog.locator(".ant-select:has(#game_type) .ant-select-selector")[action]();
  await dialog.locator("#game_type").fill(game);
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: game })[action]();
  await expect(dialog.locator("#game_type")).toHaveAttribute("aria-expanded", "false");
  const input = dialog.getByRole("textbox", { name: /游戏账号/ });
  await input[action]();
  await input.fill(account);
  await dialog.getByLabel("账号密码").fill("E2E-pass");
  await expect(input).toHaveValue(account);
}
