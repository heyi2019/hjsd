import { expect, test, type Locator, type Page } from "@playwright/test";
import business from "../../fixtures/shared/ui/business.json";
import { installUiMock } from "../support/ui-mock";

test.beforeEach(installUiMock);

async function verifySale(page: Page, mobile: boolean) {
  test.setTimeout(140_000);
  page.setDefaultTimeout(15_000);
  const click = (item: Locator) => mobile ? item.tap() : item.click();
  const inventory = business["stocks/inventory/ledger"];
  const hs = inventory.items.find(item => item.account.source_order_id === 11)!;
  const th = { id: 81, order_no: "TH0081", order_type: "TH", business_type: "PICKUP", account_id: 81, stock_no: "KU_00081" };
  const account = { ...hs.account, id: 81, source_order_id: 81, source_order_no: th.order_no, inventory_type: "PICKUP", stock_no: th.stock_no };
  const order = { ...business.orders.items.find(row => row.id === 11)!, ...th };
  const detail = business["orders/11/execution-detail"];
  const orders = [...business.orders.items.filter(row => [11, 12].includes(row.id)), order];
  const writes: { path: string; data: Record<string, unknown> }[] = [];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(5);
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "orders") return send({ ...business.orders, items: orders, total: orders.length });
    if (path === "stocks/inventory/ledger") return send({ ...inventory, items: [...inventory.items, { account, order }], total: 3 });
    if (path === "orders/81/execution-detail") return send({ ...detail, account, orders: [{ ...detail.orders[0], order_id: 81, order_type: "TH", order_no: th.order_no }] });
    if (path === "orders/81/cashflow-details") return send(business["orders/11/cashflow-details"]);
    const row = orders.find(item => path === "orders/" + item.id);
    if (row) return send(row);
    if (path === "installments/plan") {
      const { periods } = request.postDataJSON();
      const amount = periods === 2 ? "80.00" : "160.00";
      return send({ per_period: amount, per_period_service_fee: "0.00", last_period: amount, per_period_matches: true });
    }
    if (request.method() === "POST" && path.endsWith("/stock-sale")) {
      writes.push({ path, data: request.postDataJSON() });
      return send({ id: 100, ok: true });
    }
    return route.fallback();
  });
  for (const section of ["inventory", "ledger"]) {
    for (const row of orders) {
      const dg = row.id === 12;
      for (const installment of dg ? [false] : [false, true]) {
        const label = [mobile ? "H5" : "PC", section, row.order_no, installment ? "分期" : "全款"].join(" ");
        await test.step(label, async () => {
          // 库存售出后会在本地移除该行，切换分期场景前恢复模拟库存。
          if (installment && section === "inventory") await page.reload();
          await page.goto("/#/business/" + (mobile && section === "ledger" ? "ledger/" + row.id : section));
          if (mobile) {
            if (section === "inventory") await page.getByRole("button", { name: new RegExp(row.order_no) }).first().tap({ position: { x: 14, y: 14 } });
            await page.getByRole("button", { name: "操作", exact: true }).first().tap();
          }
          const entry = mobile ? page.getByText("售出", { exact: true }).filter({ visible: true }).first()
            : page.locator("tr").filter({ hasText: row.order_no }).first().getByRole("button", { name: "售出", exact: true });
          await entry.waitFor();
          // 在浏览器内计时，避免自动化进程在点击后被调度的等待计入打开耗时。
          const selector = 'input[id="amount"],input[id$="_amount"]:not([id$="sale_amount"])';
          await entry.evaluate((el, selector) => el.addEventListener("click", () => {
            performance.clearMarks("sale-visible");
            performance.clearMarks("sale-shell");
            performance.mark("sale-click");
            const check = () => {
              if (!performance.getEntriesByName("sale-shell").length && document.querySelector(".inventory-sale-modal")) {
                performance.mark("sale-shell");
              }
              if (document.querySelector<HTMLInputElement>(selector)?.offsetWidth) performance.mark("sale-visible");
              else requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
          }, { once: true }), selector);
          await click(entry);
          const field = (name: string) => page.locator('input[id$="' + name + '"]:visible').first();
          const amount = page.locator(selector).filter({ visible: true }).first();
          await page.waitForFunction(() => performance.getEntriesByName("sale-visible").length > 0);
          const timing = await page.evaluate(() => {
            const start = performance.getEntriesByName("sale-click").at(-1)!.startTime;
            const end = performance.getEntriesByName("sale-visible").at(-1)!.startTime;
            const shell = performance.getEntriesByName("sale-shell").at(-1);
            return { open: Math.round(end - start), shell: shell ? Math.round(shell.startTime - start) : null };
          });
          console.log(label, "打开", timing.open, "弹窗", timing.shell);
          const method = page.getByText("分期付款", { exact: true });
          if (dg) {
            await expect(method).toHaveCount(0);
            await field("sale_amount").fill("900");
          }
          await amount.fill("160");
          await amount.blur();
          if (installment) {
            await click(method.first());
            await field("periods").fill("2");
            const changed = Date.now();
            await page.waitForFunction(() => Number(document.querySelector<HTMLInputElement>('input[id$="per_period"]')?.value) === 80);
            console.log(label, "试算", Date.now() - changed);
          }
          const pool = field("pool_id").locator('xpath=ancestor::div[contains(@class,"ant-select-selector")][1]');
          await click(pool);
          await click(page.locator(".ant-select-item-option-content:visible").first());
          const before = writes.length;
          await click(page.getByRole("button", { name: /确认售出/ }).first());
          await expect.poll(() => writes.length, { timeout: 6000 }).toBe(before + 1);
          const { path, data } = writes[before];
          expect(path).toBe(installment ? "installments/stock-sale" : "orders/" + row.id + "/stock-sale");
          expect(Number(installment ? data.principal : data.amount)).toBe(160);
          if (dg) expect(Number(data.sale_amount)).toBe(900);
          if (installment) {
            expect(data).toMatchObject({ order_id: row.id, periods: 2, per_period: "80.00", contract_type: "STOCK_SALE" });
            expect(data.schedule).toHaveLength(2);
          }
          await expect(amount).toBeHidden();
        });
      }
    }
  }
}

test("PC 库存与台账三类售出及分期", { tag: "@mock-ui" }, async ({ page }) => {
  await verifySale(page, false);
});
test.describe("手机售出", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("H5 库存与台账三类售出及分期", { tag: "@mock-ui" }, async ({ page }) => {
    await verifySale(page, true);
  });
});
