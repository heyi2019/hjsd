import { expect, type Locator, type Page } from "@playwright/test";
import { chooseLedgerAction } from "../support/order-ledger";
import type { ModalOrders } from "./modal-orders";

export const stockActions = ["建单", "库存详情", "寄售（上架）", "下架", "描述", "作图", "售出", "返点", "资金收支", "取消入库"] as const;
export const ledgerActions = ["分润配置", "订单详情", "取消售出", "取消分期"] as const;
export const contractActions = ["登记收款", "提前结清", "减免", "展期", "登记回收", "换绑交付", "终止分期并退款", "登记违约"] as const;
export type Action = (typeof stockActions | typeof ledgerActions | typeof contractActions)[number];

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const rowFor = (page: Page, text: string) => page.locator("tr.ant-table-row").filter({ hasText: text }).first();

export async function openBusinessAction(page: Page, mobile: boolean, orders: ModalOrders, action: Action) {
  const click = (target: Locator) => mobile ? target.tap() : target.click();
  const menu = async (root: Locator, name: string) => {
    await click(button(root, "操作"));
    await click(item(page, name));
  };
  if (action === "建单") {
    await page.goto("/");
    await click(page.getByRole("button", { name: /自营·回收/ }));
  } else if (stockActions.some(a => a === action)) {
    const order = action === "下架" || action === "寄售（上架）" ? orders.listed : orders.stock;
    const name = action === "取消入库" ? "取消" : action;
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(order.account);
    if (mobile) {
      await click(page.getByRole("button", { name: new RegExp(order.number) }).first());
      const detail = page.locator(".inventory-h5-detail");
      if (action === "库存详情") return detail;
      await menu(detail, name);
    } else {
      const row = rowFor(page, order.account);
      if (action === "库存详情") {
        await row.locator(".ant-table-row-expand-icon").click();
        return page.locator(".inventory-table .ant-table-expanded-row .order-detail").first();
      }
      if (["寄售（上架）", "下架", "描述", "作图"].includes(action)) {
        await button(row, "运营").click();
        await item(page, name).click();
      } else await button(row, name).click();
    }
  } else if (ledgerActions.some(a => a === action)) {
    const cancel = action === "取消售出" || action === "取消分期";
    const cancelLabel = action === "取消分期" ? "终止分期" : "取消售出";
    const order = action === "取消分期" ? orders.due : orders.sold;
    if (mobile) {
      await page.goto("/#/business/ledger/" + order.id);
      await menu(page.getByRole("tabpanel", { name: "订单台账" }), cancel ? cancelLabel : "分润配置");
    } else {
      await page.goto("/#/business/ledger");
      await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.number);
      const row = rowFor(page, order.number);
      if (cancel) await chooseLedgerAction(row, cancelLabel);
      else await button(row, "分润配置").click();
    }
    if (action === "订单详情") await click(button(page, "查看订单详情"));
  } else {
    const contract = action === "换绑交付" ? orders.settled.contract : orders.due.contract;
    const period = action === "减免" || action === "展期";
    await page.goto("/#/business/collections");
    if (mobile) {
      await button(page, contract).tap();
      const detail = page.getByRole("dialog", { name: "合约详情" });
      if (period) await click(button(detail.getByRole("row").filter({ hasText: "第 1 期" }), action));
      else await menu(detail, action);
    } else {
      const row = rowFor(page, contract);
      if (period) {
        await row.locator(".ant-table-row-expand-icon").click();
        const schedule = page.locator(".ant-table-expanded-row tr.ant-table-row").filter({ hasText: "第 1 期" });
        await button(schedule, action).click();
      } else if (["登记收款", "换绑交付"].includes(action)) await button(row, action).click();
      else {
        await button(row, "更多").click();
        await button(page.locator(".contract-menu"), action).click();
      }
    }
  }
  const frame = page.locator(action === "订单详情" ? ".order-detail-dialog .ant-modal:visible" : ".business-registration-modal .ant-modal:visible").last();
  await expect(frame).toBeVisible({ timeout: 5000 });
  return frame;
}
