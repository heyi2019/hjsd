import { expect, type Locator, type Page } from "@playwright/test";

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

export function waitForLedgerSearch(page: Page, keyword: string) {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === "/api/orders"
      && url.searchParams.get("keyword") === keyword;
  });
}

/** 等待本次关键词查询，避免直接命中台账首屏的同一笔订单。 */
export async function searchLedger(page: Page, keyword: string, submit: "button" | "enter") {
  const search = page.getByRole("searchbox", { name: "搜索订单" });
  await search.fill(keyword);
  const [result] = await Promise.all([
    waitForLedgerSearch(page, keyword),
    submit === "enter" ? search.press("Enter") : page.getByRole("button", { name: "执行订单搜索" }).click(),
  ]);
  expect(result.status()).toBe(200);
  return search;
}
