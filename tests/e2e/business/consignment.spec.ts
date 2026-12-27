import { expect, test, type Locator, type Page } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";

test.beforeEach(installUiMock);

async function verifyConsignment(page: Page, mobile: boolean) {
  test.setTimeout(100_000);
  page.setDefaultTimeout(12_000);
  const click = (item: Locator) => mobile ? item.tap() : item.click();
  const button = (name: string) => page.getByRole("button", { name, exact: true }).first();
  let reads = 0;
  await page.route("**/api/orders/12/**", async route => {
    const request = route.request();
    if (request.url().includes("execution-detail")) reads++;
    if (request.method() === "POST") return route.fulfill({ json: { ok: true } });
    return route.fallback();
  });
  for (const section of ["inventory", "ledger"]) {
    const ledger = section === "ledger";
    for (const action of ["上架", "记录下架", "平台下架", "系统出库"]) {
      await test.step(section + action, async () => {
        await page.goto("/#/business/" + (mobile && ledger ? "ledger/12" : section));
        if (mobile) {
          if (!ledger) await page.getByRole("button", { name: /DG0003/ }).first().tap({ position: { x: 14, y: 14 } });
          await button("操作").tap();
        } else {
          const row = page.locator("tr").filter({ hasText: "DG0003" }).first();
          await row.getByRole("button", { name: ledger ? "更多" : "运营", exact: true }).click();
          if (ledger) await page.getByText("运营", { exact: true }).first().click();
        }
        const listing = action === "上架" || action === "记录下架";
        const entry = page.getByText(listing ? "寄售（上架）" : "下架", { exact: true }).filter({ visible: true }).first();
        await entry.waitFor();
        const before = reads;
        const start = Date.now();
        await click(entry);
        await page.locator(listing ? ".consignment-fields:visible" : ".offsale-design-fields:visible").first().waitFor();
        if (action === "上架") {
          const summary = page.getByLabel("账号操作摘要").filter({ visible: true }).first();
          await expect(summary).toBeVisible();
          if (mobile) {
            await expect(summary).not.toHaveClass(/registration-summary/);
          } else {
            await expect(summary).toHaveClass(/registration-summary/);
            await expect(summary.locator("svg")).toHaveCount(4);
            await expect(summary.locator(".ui-money")).toHaveText(/^¥[^¥]+$/);
            // 对比文字起点，避免只对齐外层网格而成本仍靠右。
            await expect.poll(() => summary.locator(":scope > div").evaluateAll(items => items.map(item => {
              const range = document.createRange();
              range.selectNodeContents(item.querySelector("strong")!);
              return Math.round(range.getBoundingClientRect().left - item.querySelector("span")!.getBoundingClientRect().left);
            }))).toEqual([0, 0, 0, 0]);
          }
        }
        if (listing) await page.getByRole("region", { name: "已上架记录" }).getByText("千寻").first().waitFor();
        console.log(mobile ? "H5" : "PC", section, action, Date.now() - start, "ms", reads - before, "reads");
        if (ledger && listing) expect(reads - before).toBeLessThanOrEqual(1);
        const system = action === "系统出库";
        if (action === "上架") {
          await click(page.locator(".consignment-fields .ant-select-selector:visible").first());
          await click(page.locator(".ant-select-item-option:not(.ant-select-item-option-disabled):visible").first());
        } else {
          if (listing) {
            const nestedStart = Date.now();
            await click(button("下架"));
            await page.getByPlaceholder("请输入平台下架原因").waitFor();
            console.log(mobile ? "H5" : "PC", section, "记录内下架", Date.now() - nestedStart, "ms");
            await expect(page.getByText("本系统", { exact: true })).toHaveCount(0);
          } else {
            await click(button(system ? "选择出库" : "选择下架"));
          }
          await page.getByPlaceholder(system ? "请输入出库原因" : "请输入平台下架原因").fill("专项验证");
        }
        const write = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/orders/12/" + (system ? "inventory-offsale" : "events")));
        await click(page.getByRole("button", { name: system ? /^确认出库/ : action === "上架" ? /^确认上架/ : /^确认下架/ }).first());
        const data = (await write).postDataJSON();
        if (system) expect(data.reason).toBe("专项验证");
        else if (action === "上架") {
          expect(data.operation_type).toBe("CONSIGNMENT");
          expect(data.form_extra.consignment_platforms).toHaveLength(1);
          expect(data.form_extra.consignment_platforms).not.toContain("千寻");
          await expect(page.locator(".consignment-fields:visible")).toHaveCount(0);
        } else {
          expect(data.operation_type).toBe("UNLIST");
          expect(data.form_extra).toMatchObject({ consignment_event_id: 21, platform_unlist_scope: "PLATFORM", consignment_platforms: ["千寻"] });
        }
        await expect(page.locator(".offsale-design-fields:visible")).toHaveCount(0);
        if (listing && action !== "上架") await page.reload();
      });
    }
  }
}

test("PC 寄售上架、记录下架、平台下架与系统出库", { tag: "@mock-ui" }, async ({ page }) => {
  await verifyConsignment(page, false);
});
test.describe("手机寄售", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("H5 寄售上架、记录下架、平台下架与系统出库", { tag: "@mock-ui" }, async ({ page }) => {
    await verifyConsignment(page, true);
  });
});
