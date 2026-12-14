import { expect, type Locator } from "@playwright/test";

/** 桌面订单台账的菜单挂在行外，先定位目标行，再限定到当前可见的菜单。 */
export async function openLedgerMenu(row: Locator) {
  await row.getByRole("button", { name: "更多", exact: true }).click();
  const menu = row.page().locator(".orders-ledger-operation-menu:visible");
  await expect(menu).toBeVisible();
  return menu;
}

export async function chooseLedgerAction(row: Locator, name: string) {
  const menu = await openLedgerMenu(row);
  await menu.getByRole("menuitem", { name, exact: true }).click();
}
