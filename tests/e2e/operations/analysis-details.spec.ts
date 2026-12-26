import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440]) {
  test.describe(() => {
    test.use({ hasTouch: width === 844 });
    test(`月度利润、期内库存与今日押金按各自日期查账（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 850 });
      if (width === 320 || width === 720) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
      await page.route("**/api/auth/me", route => route.fulfill({ json: { ...workspace["auth/me"],
        permissions: [...workspace["auth/me"].permissions, "report.pnl.read", "report.profit.read", "inventory.read", "deposit.read", "cashflow.read.studio"],
      } }));
      const summary = { order_count: 3, active_order_count: 1, in_transit_cost: "327.00", deposit_held: "81.00",
        account_sale_profit: "-12345.67", studio_other_income: "10.00", studio_cost: "10.00", sold_cost: "301.00", operating_profit: "-12345.67", net_profit: "-12345.67", recognized_income: "200.00", recognized_expense: "12545.67" };
      await page.route("**/api/reports/data-center*", route => route.fulfill({ json: summary }));
      await page.route("**/api/deposits/page?*", route => route.fulfill({ json: {
        total: 1, items: [{ id: 1, ledger_type: "BUSINESS", paid_on: "2026-01-01", held_as_of_today: "81.00",
          pool_id: 1, pool_name: "押金账户", customer_name: "买家甲", counterparty_name: "合作方乙", source_order_no: "HS0399", source_order_id: 1,
          remaining_amount: "0.00", action_history: [{ action: "HOLD", flow_no: "ZC00081" }] }], totals: { held: "81.00" },
      } }));
      const values = { order_profit: "-12345.67", sales_income: "200.00", cost: "12545.67", operating_profit: "-12345.67",
        studio_net: "0.00", studio_other_income: "10.00", studio_expense: "10.00", net_profit: "-12345.67", recognized_income: "200.00", recognized_expense: "12545.67" };
      await page.route("**/api/reports/monthly-pnl?*", route => {
        const from = new URL(route.request().url()).searchParams.get("from")!;
        const to = new URL(route.request().url()).searchParams.get("to")!;
        return route.fulfill({ json: { total: values, items: [
          { ...values, recognized_income: "100.00", net_profit: "-12445.67", month: from.slice(0, 7) },
          { ...values, recognized_expense: "0.00", recognized_income: "100.00", net_profit: "100.00",
            order_profit: "0.00", operating_profit: "0.00", sales_income: "0.00", cost: "0.00", month: to.slice(0, 7) },
        ] } });
      });
      await page.route("**/api/reports/order-profit?*", route => route.fulfill({ json: { count: 1,
        total: { income: "200", cost: "12545.67", rebate: "0", net_profit: "-12345.67" },
        items: [{ order_id: 1, order_no: "HS0399", income: "200", cost: "12545.67", rebate: "0", net_profit: "-12345.67" }],
      } }));
      await page.goto("/#/operations");
      if (width === 320 || width === 720) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(page.getByRole("button", { name: /订单总数.*3/ })).toBeVisible();
      if (width === 844) await expect(page.locator(".h5-data-center__net")).toBeVisible();
      const past = page.waitForResponse(r => r.url().includes("/reports/data-center?") &&
        new URL(r.url()).searchParams.has("from"));
      if (width <= 640 || width === 844) await page.getByRole("button", { name: /^筛选/ }).click();
      await page.getByRole("button", { name: "上期", exact: true }).click();
      const activePeriod = new URL((await past).url()).searchParams;
      await expect(page.getByRole("region", { name: "期间订单" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /订单总数.*3/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /进行中.*1/ })).toBeVisible();
      await page.route("**/api/orders/1/cashflow-details*", route => route.fulfill({ json: {
        items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
      } }));
      await page.route("**/api/orders/1/execution-detail*", route => route.fulfill({ json: {
        account: { id: 1, source_order_id: 1, game_account: "收入来源核对" },
        orders: [{ order_id: 1, order_no: "HS0123-20", order_type: "HS", active_consignments: [], events: [] }],
        detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
      } }));
      await page.route("**/api/cashflows?*", route => route.fulfill({ json: { total: 1, items: [
        { flow_no: "ZC01234-20", pool_id: 1, amount: "1.00", direction: "OUT", category: "工资" },
      ] } }));
      await page.route("**/api/reports/monthly-details?*", route => {
        const metric = new URL(route.request().url()).searchParams.get("metric");
        const cost = metric === "sold_cost";
        const income = metric === "recognized_income";
        const amount = cost ? "300.99" : income ? "200.01" : "12545.66";
        const number = cost ? "HS0399" : income ? "HS0123" : "ZC01234";
        const source = income ? "订单收入" : "已发放工资";
        const row = { id: 1, number, amount: cost ? amount : "1.00", source, day: activePeriod.get("from"),
          ...(income || cost ? {} : { pool_id: 1, pool_name: "工资账户" }) };
        const remainder = income ? "179.01" : "12524.66";
        return route.fulfill({ json: { total: amount, by_source: cost ? {} : { [source]: "21.00", 其他: remainder },
          items: cost ? [row] : [row, ...Array.from({ length: 20 }, (_, i) => ({ ...row, number: number + "-" + (i + 1) })),
            { ...row, number: "其他单据", source: "其他", amount: remainder }] } });
      });
      const composition = page.getByRole("region", { name: "经营利润构成" });
      for (const [label, endpoint] of [
        ["工作室收入", "metric=studio_other_income"], ["工作室支出", "metric=studio_expense"],
        ["订单利润", "/reports/order-profit?"], ["经营利润", "/reports/monthly-pnl?"],
      ]) {
        const next = page.waitForRequest(r => r.url().includes(endpoint));
        await composition.getByRole("button", { name: new RegExp("^" + label + " ") }).click();
        const filter = new URL((await next).url()).searchParams;
        expect([filter.get("from"), filter.get("to")]).toEqual([activePeriod.get("from"), activePeriod.get("to")]);
        if (label.startsWith("工作室")) await page.getByRole("dialog").locator(".ant-modal-close").click();
        else {
          if (label === "经营利润") {
            await page.getByRole("region", { name: "经营利润趋势" }).getByText("工作室净额", { exact: true }).click();
            const trend = page.getByRole("region", { name: "工作室净额趋势" });
            const figure = trend.getByRole("img", { name: "工作室净额趋势" });
            const start = activePeriod.get("from")!, end = activePeriod.get("to")!;
            for (const [key, day] of [["Home", start], ["End", end]]) {
              await figure.press(key);
              await figure.press("Enter");
              const parts = trend.getByRole("region", { name: "工作室净额构成" });
              const request = page.waitForRequest(r => r.url().includes("metric=studio_expense"));
              await parts.getByText("工作室支出").getByRole("button").click();
              const dates = new URL((await request).url()).searchParams;
              const first = day.slice(0, 7) + "-01";
              const last = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).toISOString().slice(0, 10);
              expect([dates.get("from"), dates.get("to")]).toEqual([first < start ? start : first, last > end ? end : last]);
              await page.getByRole("dialog").locator(".ant-modal-close").click();
              await expect(parts).toContainText(day.slice(0, 7));
            }
          }
          await page.getByRole("button", { name: "返回经营总览" }).click();
        }
        await expect(composition).toBeVisible();
      }
      for (const [name, metric, record] of [["售出成本", "sold_cost", "HS0399"], ["核算支出", "recognized_expense", "ZC01234"], ["核算收入", "recognized_income", "HS0123"]]) {
        const query = page.waitForRequest(r => r.url().includes("/reports/monthly-details?"));
        const entryButton = page.getByRole("button", { name: new RegExp(name) }).first();
        await (metric === "sold_cost" ? entryButton : entryButton.locator(".ui-stat__value")).click();
        const params = new URL((await query).url()).searchParams;
        expect([params.get("metric"), params.get("from"), params.get("to")]).toEqual([metric, activePeriod.get("from"), activePeriod.get("to")]);
        await expect(page.getByRole("dialog")).toContainText(record);
        const detail = page.getByRole("dialog");
        await expect(detail).toContainText("差额（报表减明细） " + (metric === "recognized_income" ? "-0.01" : "0.01"));
        if (metric !== "sold_cost") {
          const income = metric === "recognized_income";
          const filter = detail.getByRole("button", { name: income ? /订单收入/ : /已发放工资/ });
          await filter.click();
          await expect(detail).toContainText("当前来源合计 21.00");
          await expect(detail).toContainText(income ? "200.00" : "12,545.67");
          await detail.locator(".ant-pagination-next").click();
          const last = detail.getByRole("button", { name: record + "-20", exact: true });
          await last.click();
          const child = page.getByRole("dialog", { name: income ? "订单详情" : "流水详情" });
          await expect(child).toContainText(income ? "收入来源核对" : "工资账户");
          if (income) await child.locator(".ant-modal-close").click();
          else await child.getByRole("button", { name: "返回原记录" }).click();
          await expect(last).toBeVisible();
          await expect(filter).toHaveAttribute("aria-pressed", "true");
          await detail.getByRole("button", { name: "全部来源" }).click();
          await expect(detail.getByRole("button", { name: record, exact: true })).toBeVisible();
        }
        await page.getByRole("dialog").locator(".ant-modal-close").click();
      }
      const deposit = page.locator(".ui-stat[role=button]").filter({ has: page.getByText("押金占用", { exact: true }) }).first();
      const request = page.waitForRequest(r => r.url().includes("/deposits/page?"));
      await deposit.locator(".ui-stat__value").click();
      const depositParams = new URL((await request).url()).searchParams;
      expect(depositParams.get("outstanding_only")).toBe("true");
      expect(depositParams.has("from") || depositParams.has("paid_from")).toBe(false);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("ZC00081");
      await expect(dialog).toContainText("81.00");
      await expect(dialog).toContainText("合作方乙");
      if (width <= 640 || width === 844) {
        await expect(dialog.locator(".h5-record__summary [data-field-key=held_as_of_today]")).toHaveCSS("text-align", "end");
        await dialog.getByRole("button", { name: "更多字段" }).click();
      }
      await expect(dialog).toContainText("买家甲");
      await page.route("**/api/cashflows?*", route => route.fulfill({ json: { total: 1, items: [
        { flow_no: "ZC00081", pool_id: 1, amount: "81", direction: "OUT", category: "DEPOSIT_HOLD" },
      ] } }));
      await dialog.getByRole("button", { name: "ZC00081" }).click();
      const cashflow = page.getByRole("dialog", { name: "流水详情" });
      await expect(cashflow).toContainText("押金账户");
      // 从桌面收窄时仍在当前流水，返回后可以在手机卡片展开原记录。
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(cashflow.getByRole("button", { name: "复制流水编号" })).toBeVisible();
      await cashflow.getByRole("button", { name: "返回原记录" }).click();
      await expect(dialog.locator(".h5-record__summary")).toContainText("ZC00081");
      await dialog.getByRole("button", { name: "更多字段" }).click();
      await expect(dialog.getByRole("button", { name: "HS0399" })).toBeVisible();
      await page.setViewportSize({ width, height: width === 844 ? 390 : 850 });
      await page.route("**/api/orders/1/cashflow-details*", route => route.fulfill({ json: {
        items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
      } }));
      await page.route("**/api/orders/1/execution-detail*", route => route.fulfill({ json: {
        account: { id: 1, source_order_id: 1, game_account: "押金关联账号" },
        orders: [{ order_id: 1, order_no: "HS0399", order_type: "HS", active_consignments: [], events: [] }],
        detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
      } }));
      await dialog.getByRole("button", { name: "HS0399" }).click();
      await expect(page.getByRole("dialog", { name: "订单详情" })).toContainText("押金关联账号");
      await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
      await expect(dialog.getByRole("button", { name: "HS0399" })).toBeVisible();
      await dialog.locator(".ant-modal-close").click();
      const inventory = page.waitForRequest(r => r.url().includes("/reports/analysis?") &&
        new URL(r.url()).searchParams.get("dimension") === "stock");
      await page.locator(".ui-stat[role=button]").filter({ has: page.getByText("在库成本", { exact: true }) }).first().locator(".ui-stat__value").click();
      const stockParams = new URL((await inventory).url()).searchParams;
      await expect(page.getByRole("tab", { name: "库存分析" })).toHaveAttribute("aria-selected", "true");
      if (width <= 640 || width === 844) {
        const filter = page.getByRole("button", { name: /^筛选/ });
        if (await filter.getAttribute("aria-expanded") === "false") await filter.click();
      }
      await expect(page.getByRole("button", { name: "上期", exact: true })).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "返回经营总览", exact: true }).click();
      if (width <= 640 || width === 844) {
        const filter = page.getByRole("button", { name: /^筛选/ });
        if (await filter.getAttribute("aria-expanded") === "false") await filter.click();
      }
      await expect(page.getByRole("button", { name: "上期", exact: true })).toHaveAttribute("aria-pressed", "true");
      const monthly = page.waitForRequest(r => r.url().includes("/reports/monthly-pnl?"));
      await page.getByRole("region", { name: "期间经营" }).getByRole("button", { name: /经营利润.*12,345.67/ }).first().click();
      const period = new URL((await monthly).url()).searchParams;
      expect([stockParams.get("from"), stockParams.get("to")]).toEqual([period.get("from"), period.get("to")]);
      const totals = page.locator(".ui-stat").filter({ has: page.getByText("净利润", { exact: true }) });
      await expect(totals).toContainText("-12,345.67");
      expect(period.get("from")!.slice(0, 7)).not.toBe(period.get("to")!.slice(0, 7));
      const value = page.getByRole("button", { name: "-12,345.67", exact: true });
      await expect(value).toBeVisible();
      await page.route("**/api/reports/monthly-details?*", route => route.fulfill({ json: {
        total: "12545.67", by_source: { "已发放工资": "12545.67" }, items: [
          { id: 1, number: "ZC01234", pool_id: 1, source: "已发放工资", day: "2026-10-01", amount: "12545.67" },
        ],
      } }));
      if (width <= 640 || width === 844) {
        await page.locator(".monthly-records .h5-record").filter({ has: value })
          .getByRole("button", { name: "更多字段" }).click();
      }
      await page.getByRole("button", { name: "12,545.67", exact: true }).click();
      await expect(page.getByRole("dialog")).toContainText("明细合计");
      await expect(page.getByRole("dialog")).toContainText("ZC01234");
      await page.getByRole("dialog").locator(".ant-modal-close").click();
      await page.getByText("核算收支", { exact: true }).click();
      const chart = page.getByRole("region", { name: "核算收支趋势" });
      const controls = await chart.locator(".ant-segmented").boundingBox();
      const month = await chart.locator(".monthly-cashflow .ant-select").boundingBox();
      expect(Math.round(month!.y - controls!.y - controls!.height)).toBeGreaterThanOrEqual(12);
      const plot = chart.getByRole("img", { name: "月度核算收支对比" });
      await plot.click({ position: { x: 4, y: 35 } });
      await expect(chart).toContainText(period.get("from")!.slice(0, 7));
      await page.route(/\/api\/reports\/monthly-details\?.*metric=recognized_income/, route => route.fulfill({ json: {
        total: "100.00", by_source: { 订单收入: "100.00" }, items: [
          { id: 1, number: "HS0399", source: "订单收入", day: period.get("from"), amount: "100.00" },
        ],
      } }));
      const incomeRequest = page.waitForRequest(r => r.url().includes("metric=recognized_income"));
      await chart.getByRole("button", { name: "100.00" }).click();
      const incomePeriod = new URL((await incomeRequest).url()).searchParams;
      await expect(page.getByRole("dialog")).toContainText("明细合计 100.00");
      expect(incomePeriod.get("from")).toBe(period.get("from"));
      expect(incomePeriod.get("to")!.slice(0, 7)).toBe(period.get("from")!.slice(0, 7));
      await page.getByRole("dialog").locator(".ant-modal-close").click();
      await expect(chart.getByRole("button", { name: "12,545.67" })).toBeVisible();
      const detail = page.waitForRequest(r => r.url().includes("/reports/order-profit?"));
      await value.click();
      const selected = new URL((await detail).url()).searchParams;
      const from = period.get("from")!;
      const monthEnd = new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7), 0)).toISOString().slice(0, 10);
      expect([selected.get("from"), selected.get("to")]).toEqual([from, [monthEnd, period.get("to")!].sort()[0]]);
      await expect(page.getByText("HS0399", { exact: true }).first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.getByRole("button", { name: "返回月度损益" }).click();
      await expect(value).toBeVisible();
    });
  });
}
