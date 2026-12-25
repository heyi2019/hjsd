import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440, 390, 320]) {
  test(`经营中心按库存、个人业务和亏损查单并核对月度投资流水（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...workspace["auth/me"], permissions: [...workspace["auth/me"].permissions, "inventory.read", "report.profit.read",
        "report.performance.read", "investment.read", "cashflow.read.studio", "report.pnl.read"],
    } }));
    const entry = { id: 1, number: "HS0301", day: "2026-10-04", days: 42, cost: "9876543.21", income: "30.00", profit: "-21.00" };
    await page.route("**/api/reports/analysis?*", route => {
      const params = new URL(route.request().url()).searchParams;
      const dimension = params.get("dimension");
      if (dimension === "stock" && params.has("stock_group") && !params.has("limit")) {
        const names = params.get("stock_group") === "channel" ? ["渠道甲", "渠道乙"] : ["游戏甲", "游戏乙"];
        return route.fulfill({ json: names.map((name, index) => ({
          key: name, name, count: 1, cost: [entry.cost, "42.00"][index],
        })) });
      }
      if (dimension === "age") {
        const items = ["8–30 天", "61–90 天", "90 天以上"].map((name, index) => ({
          key: name, name, count: index ? 1 : 21, cost: ["9876543.21", "4167.21", "10350.00"][index], overdue: index ? 1 : 0,
        }));
        return route.fulfill({ json: { items, total: items.length } });
      }
      const person = dimension === "performance";
      return route.fulfill({ json: { total: 1, coverage: { orders: 1, profit: "-21", pending: 21, unconfigured: 21 }, items: [{
        key: person ? "7:HS" : dimension === "ranking" ? "7" : "sample", name: person || dimension === "ranking" ? "小轩" : "sample", kind: person ? "HS" : null, count: dimension === "stock" || dimension === "age" ? 21 : 1,
        days: "42", overdue: 1, profit: "-21.00", income: "30.00", cost: "9876543.21", losses: 1, average: "-21.00", rate: "-70.00",
      }] } });
    });
    await page.route("**/api/orders/1/cashflow-details*", route => route.fulfill({ json: {
      items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
    } }));
    await page.route("**/api/orders/1/execution-detail*", route => route.fulfill({ json: {
      account: { id: 1, source_order_id: 1, game_account: "查账验收账号" },
      orders: [{ order_id: 1, order_no: entry.number, order_type: "HS", active_consignments: [], events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
    } }));
    await page.route("**/api/reports/analysis-orders?*", route => {
      const params = new URL(route.request().url()).searchParams;
      const stock = ["stock", "age"].includes(params.get("dimension")!);
      const firstPage = Array.from({ length: 20 }, (_, i) => ({ ...entry, number: "HS" + (4100 + i), id: 4100 + i }));
      return route.fulfill({ json: stock ? { total: entry.cost, by_source: {}, items: params.get("overdue") === "true" ? [entry] : [...firstPage.map(row => ({ ...row, cost: "0.00" })), entry] } : [entry] });
    });
    await page.route("**/api/reports/performance-orders?*", route => {
      const params = new URL(route.request().url()).searchParams;
      const record = { order_id: 1, order_no: entry.number, day: entry.day, rate: "30", staff_rate: "60", profit: "-42", performance: "-21" };
      const first = Array.from({ length: 20 }, (_, index) => ({ ...record, order_id: 20 + index, order_no: "HS" + (4100 + index) }));
      const assigned = params.get("view") === "assigned";
      return route.fulfill({ json: { months: assigned ? [{ month: "2026-10", count: 1, amount: "-21" }] : [], total: 21, items: assigned ? [record, ...first].slice(Number(params.get("offset")), Number(params.get("offset")) + Number(params.get("limit"))) : params.get("offset") === "20" ? [record] : first } });
    });
    let manyMonths = false;
    await page.route(/\/api\/reports\/investment(?:\?|$)/, route => {
      const from = new URL(route.request().url()).searchParams.get("from");
      const item = { month: from?.slice(0, 7) ?? "2026-10", investment: "61.00", withdrawal: "15.00", operating_profit: "29.00" };
      const earlier = Array.from({ length: 40 }, (_, index) => ({ ...item, month: new Date(Date.UTC(2019, index, 1)).toISOString().slice(0, 7) }));
      return route.fulfill({ json: { items: from || !manyMonths ? [item] : [...earlier, item], total: { ...item, net_profit: "24.50" } } });
    });
    await page.route("**/api/reports/investment-flows?*", route => route.fulfill({ json: { total: "61.00", by_source: {}, items: [
      { id: 1, pool_id: 1, pool_name: "工作室账户", number: "SR00061", day: entry.day, amount: "61.00" },
    ] } }));
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.goto("/#/operations");
    if (width === 320) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
    await tab("资金与库存");
    await tab("库存分析");
    if (width <= 640 && !await button("全部").isVisible()) await button("筛选").click();
    await button("全部").click();
    const stockChart = page.getByRole("region", { name: "在库资金占用" });
    for (const [group, name] of [["game", "游戏甲"], ["channel", "渠道甲"]]) {
      if (group === "channel") await stockChart.getByText("按渠道", { exact: true }).click();
      const bars = stockChart.getByRole("button");
      await expect(bars).toHaveCount(2);
      await expect(bars.first()).toHaveText(new RegExp(name + ".*9,876,543.21 元"));
      await expect(bars.last()).toContainText("42.00 元");
      const detailRequest = page.waitForRequest(req => req.url().includes("/analysis-orders?"));
      await bars.first().click();
      const detailParams = new URL((await detailRequest).url()).searchParams;
      expect([detailParams.get("dimension"), detailParams.get("stock_group"), detailParams.get("group")])
        .toEqual(["stock", group, name]);
      const dialog = page.getByRole("dialog", { name: name + " · 在库订单" });
      await expect(dialog).toContainText("在库占用合计 9,876,543.21");
      await dialog.locator(".ant-modal-close").click();
    }
    for (const [label, overdue] of [["21", "false"], ["1", "true"]]) {
      const request = page.waitForRequest(req => req.url().includes("/analysis-orders?") && new URL(req.url()).searchParams.get("overdue") === overdue);
      const trigger = button(label);
      if (width <= 390) {
        const box = await trigger.boundingBox();
        expect(Number(box!.height.toFixed(2))).toBeGreaterThanOrEqual(36);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        expect(await trigger.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await trigger.click();
      expect(new URL((await request).url()).searchParams.get("group")).toBe("sample");
      await expect(page.getByRole("dialog")).toContainText("在库数 " + (overdue === "true" ? 1 : 21) + " 单");
      await expect(page.getByRole("dialog")).toContainText("在库占用合计 9,876,543.21");
      if (overdue !== "true") await page.getByRole("dialog").locator(".ant-pagination-next").click();
      await expect(page.getByRole("dialog")).toContainText(entry.number);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await button(entry.number).click();
      await expect(page.getByRole("dialog", { name: "订单详情" })).toContainText("查账验收账号");
      await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
      await expect(button(entry.number)).toBeVisible();
      await page.getByRole("dialog").locator(".ant-modal-close").click();
      await expect(trigger).toBeVisible();
    }
    await tab("库龄分析");
    const ageChart = page.getByRole("region", { name: "库龄分布" });
    await expect(ageChart).toContainText("9,876,543.21 元");
    await expect(ageChart.locator(".report-bars__row")).toHaveCount(3);
    expect(await ageChart.evaluate(chart => Array.from(chart.querySelectorAll(".report-bars__row")).every(row => {
      const label = row.querySelector(".report-bars__content > span")!.getBoundingClientRect();
      const bar = row.querySelector("svg")!.getBoundingClientRect();
      const value = row.querySelector("strong")!.getBoundingClientRect();
      return label.right <= bar.left + 1 && bar.right <= value.left + 1
        && value.bottom <= row.getBoundingClientRect().bottom + 1
        && value.bottom <= chart.getBoundingClientRect().bottom + 1;
    }))).toBe(true);
    await ageChart.getByText("在库单数", { exact: true }).click();
    const bucket = ageChart.getByRole("button", { name: /8–30 天.*21 单/ });
    await bucket.click();
    await expect(page.getByRole("dialog")).toContainText("在库数 21 单");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await expect(bucket).toHaveAttribute("aria-pressed", "true");
    await tab("人员业绩");
    await tab("业绩明细");
    const orders = page.waitForRequest(req => req.url().includes("/performance-orders?"));
    await button(/小轩/).click();
    const params = new URL((await orders).url()).searchParams;
    expect([params.get("user_id"), params.get("order_type")]).toEqual(["7", "HS"]);
    await expect(page.getByRole("dialog")).toContainText(entry.number);
    const performance = page.getByRole("dialog");
    await performance.getByRole("button", { name: entry.number }).click();
    await expect(page.getByRole("dialog", { name: "订单详情" })).toContainText("查账验收账号");
    await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
    const monthQuery = page.waitForRequest(req => req.url().includes("/performance-orders?") && req.url().includes("from=2026-10-01"));
    await performance.getByRole("button", { name: "查看当月订单" }).click();
    const monthParams = new URL((await monthQuery).url()).searchParams;
    expect([monthParams.get("to"), monthParams.get("user_id"), monthParams.get("order_type")]).toEqual(["2026-10-31", "7", "HS"]);
    await performance.getByRole("button", { name: entry.number }).click();
    await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
    await expect(performance).toContainText("2026-10");
    const size = performance.locator(".ant-pagination-options .ant-select-selector");
    await size.click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: /^10\s/ }).click();
    await expect(size).toContainText("10");
    await performance.locator(".ant-modal-close").click();
    await expect(size).toContainText("20");
    await expect(performance.getByRole("region", { name: "个人月度业绩" })).toContainText("-21.00 元 · 1 单");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await tab("业绩排行榜");
    const rankedRow = page.locator(".analysis-records--ranking tr[data-row-key='7']");
    const rowRequest = page.waitForRequest(req => req.url().includes("/performance-orders?") && req.url().includes("user_id=7"));
    if (width <= 640) {
      const rightEdge = (key: string) => rankedRow.locator(`[data-field-key="${key}"] dd`).evaluate(el => el.getBoundingClientRect().right);
      expect(Math.abs(await rightEdge("average") - await rightEdge("count"))).toBeLessThanOrEqual(1);
    }
    await rankedRow.click({ position: { x: 8, y: 6 } });
    expect(new URL((await rowRequest).url()).searchParams.has("order_type")).toBe(false);
    await expect(page.getByRole("dialog")).toContainText(entry.number);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    for (const label of ["待调整单数", "未配置单数"]) {
      await button(new RegExp(label)).locator(".ui-stat__value").click();
      const dialog = page.getByRole("dialog");
      await dialog.locator(".ant-pagination-next").click();
      await button(entry.number).click();
      await expect(page.getByRole("dialog", { name: "订单详情" })).toContainText("查账验收账号");
      await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
      await expect(dialog.locator(".ant-pagination-item-active")).toHaveText("2");
      await expect(button(entry.number)).toBeVisible();
      await dialog.locator(".ant-modal-close").click();
    }
    await tab("资金与库存");
    await tab("亏损分析");
    await button("-21.00").click();
    await expect(page.getByRole("dialog")).toContainText(entry.number);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await tab("资金效率");
    await page.route("**/api/reports/analysis-orders?*cycle=true*", route => route.fulfill({ json: [
      { id: 1, number: entry.number, days: 42, trade_date: "2026-08-23", day: entry.day },
    ] }));
    await button(width === 1440 ? "42" : "42 天").click();
    await expect(page.getByRole("dialog")).toContainText("2026-08-23");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await tab("投资与收益");
    await expect(page.locator(".ui-stat").filter({ has: page.getByText("净利润", { exact: true }) })).toContainText("24.50");
    const flows = page.waitForRequest(req => req.url().includes("/investment-flows?"));
    await button("61.00").click();
    const period = new URL((await flows).url()).searchParams;
    expect([period.get("from"), period.get("to"), period.get("direction")]).toEqual(["2026-10-01", "2026-10-31", "IN"]);
    await page.route("**/api/cashflows?*", route => route.fulfill({ json: { total: 1, items: [
      { flow_no: "SR00061", pool_id: 1, amount: "61", occurred_on: entry.day, direction: "IN", category: "投资款" },
    ] } }));
    await expect(page.getByRole("dialog")).toContainText(/报表金额\s*61.00\s*流水合计\s*61.00/);
    await button("SR00061").click();
    await expect(page.getByRole("dialog", { name: "流水详情" })).toContainText("工作室账户");
    await button("返回原记录").click();
    await expect(page.getByRole("dialog", { name: "流水详情" })).toBeHidden();
    await expect(button("SR00061")).toBeVisible();
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    const current = page.waitForRequest(req => /\/reports\/investment\?/.test(req.url()));
    await button("本期").click();
    const from = new URL((await current).url()).searchParams.get("from")!;
    const until = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const withdrawal = page.waitForRequest(req => req.url().includes("/investment-flows?"));
    await button("15.00").click();
    await expect(page.getByRole("dialog")).toContainText(/差额（报表减流水）\s*-46.00/);
    const selected = new URL((await withdrawal).url()).searchParams;
    expect([selected.get("from"), selected.get("to"), selected.get("direction")]).toEqual([from, until, "OUT"]);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await button("29.00").click();
    await button("返回投资与收益").click();
    await expect(button("61.00")).toBeVisible();
    manyMonths = true;
    await page.reload();
    await tab("投资与收益");
    await button("全部").click();
    const table = page.getByRole("tabpanel", { name: "投资与收益" });
    await expect(table).toContainText("2022-04");
    const pageSize = table.locator(".ant-pagination-options .ant-select-selector");
    await pageSize.click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: /^20\s/ }).click();
    await expect(pageSize).toContainText("20");
    await page.setViewportSize({ width: width === 1440 ? 390 : 1440, height: 900 });
    await expect(pageSize).toContainText("20");
    await page.setViewportSize({ width, height: 900 });
    await expect(pageSize).toContainText("20");
    await table.locator(".ant-pagination-next:visible button").click();
    await expect(table.locator(".ant-pagination-item-active:visible")).toHaveText("2");
    const origin = button("29.00").first();
    await page.route("**/api/reports/monthly-pnl?*", route => {
      const month = new URL(route.request().url()).searchParams.get("from")!.slice(0, 7);
      const row = { month, order_profit: "37.00", operating_profit: "29.00", net_profit: "29.00" };
      return route.fulfill({ json: { items: [row], total: row } });
    });
    await origin.click();
    await button("37.00").click();
    await button("返回月度损益").click();
    await expect(button("37.00")).toBeFocused();
    await button("返回投资与收益").click();
    await expect(table.locator(".ant-pagination-item-active:visible")).toHaveText("2");

  });
}

for (const width of [1440, 720, 641, 640, 480, 390, 360, 320, 844]) {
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
      await expect(page.getByRole("dialog", { name: "流水详情" })).toContainText("押金账户");
      await page.getByRole("button", { name: "返回原记录" }).click();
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

test("人员业绩统计与排行榜保持区块间距", { tag: "@mock-ui" }, async ({ page }) => {
  await page.route("**/api/auth/me", route => route.fulfill({ json: {
    ...workspace["auth/me"], permissions: [...workspace["auth/me"].permissions, "report.performance.read"],
  } }));
  await page.route("**/api/reports/analysis?*", route => route.fulfill({ json: {
    total: 0, items: [], coverage: { orders: 0, profit: "0.00", pending: 0, unconfigured: 0 },
  } }));
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "人员业绩" }).click();
  for (const width of [1440, 641, 640, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const row = page.locator(".ui-stat-row:visible").filter({ hasText: "已归属订单数" });
    const records = page.locator(".analysis-records--ranking:visible");
    await expect(records).toBeVisible();
    await expect.poll(() => row.evaluate(el => {
      const stats = el.getBoundingClientRect();
      const target = el.closest(".ui-list-card--h5")?.querySelector(".analysis-records--ranking") ?? el.nextElementSibling!;
      return Math.round(target.getBoundingClientRect().top - stats.bottom);
    })).toBeGreaterThanOrEqual(16);
  }
});

test("亏损分析与两张人员业绩报表按端显示配置列", { tag: "@mock-ui" }, async ({ page }) => {
  const reports = [
    { id: "risk", group: "资金与库存", tab: "亏损分析", fields: ["name", "count", "profit", "average"], labels: ["亏损业务", "亏损单数", "亏损总额", "单均亏损"] },
    { id: "ranking", group: "人员业绩", tab: "业绩排行榜", fields: ["name", "profit", "count", "average"], labels: ["分润人员", "个人业绩", "参与订单数", "单均业绩"] },
    { id: "performance", group: "人员业绩", tab: "业绩明细", fields: ["name", "profit", "count", "average", "income", "cost", "losses", "rate"], labels: ["分润人员 / 业务", "个人业绩", "参与订单数", "单均业绩", "分摊收入", "分摊支出", "亏损单数", "利润率"] },
  ];
  await page.route("**/api/auth/me", route => route.fulfill({ json: {
    ...workspace["auth/me"], permissions: [...workspace["auth/me"].permissions, "report.performance.read"],
  } }));
  await page.route("**/api/list-columns", route => route.fulfill({ json: reports.map(report => ({
    code: "RPT_ANALYSIS_" + report.id.toUpperCase(),
    columns: report.fields.map((key, index) => ({ key, label: report.labels[index], sort_order: report.fields.length - index, is_visible: key !== "average" })),
  })) }));
  await page.route("**/api/reports/analysis?*", route => route.fulfill({ json: { total: 1, items: [
    { key: "7", name: "小轩", kind: "HS", profit: "-21.00", count: 2, average: "-10.50", cost: "51.00", income: "30.00", losses: 2, rate: "-70.00" },
  ] } }));
  await page.goto("/#/operations");
  for (const width of [1440, 390, 641, 640]) {
    await page.setViewportSize({ width, height: 900 });
    for (const report of reports) {
      await page.getByRole("tab", { name: report.group, exact: true }).click();
      await page.getByRole("tab", { name: report.tab, exact: true }).click();
      const table = page.locator(".analysis-records--" + report.id);
      await expect(page.getByText(report.id === "ranking" ? "共 1 人" : "共 1 项", { exact: true })).toBeVisible();
      if (width <= 640) {
        const summary = table.locator(".h5-record__summary");
        if (report.id === "ranking") {
          await expect(summary.locator("dt")).toHaveText(report.labels.filter((_, i) => report.fields[i] !== "average").reverse());
        } else {
          const labels = report.id === "risk" ? ["亏损业务", "亏损总额", "亏损单数"] : report.labels.slice(0, 3);
          await expect(summary.locator("dt")).toHaveText(labels);
          await expect(summary.locator(":scope > div").first()).toHaveCSS("text-align", "start");
          await expect(summary.locator(":scope > div").nth(1)).toHaveCSS("text-align", "end");
          if (report.id === "risk") {
            await expect(page.getByText("所选期间无亏损订单")).toHaveClass("h5-period-empty");
          } else {
            await table.getByRole("button", { name: "更多字段" }).click();
            await expect(table.getByText("分摊收入", { exact: true })).toBeVisible();
            await expect(table.getByText("单均业绩", { exact: true })).toHaveCount(0);
          }
        }
      } else {
        await expect(table.locator("thead th")).toHaveText(report.labels.filter((_, i) => report.fields[i] !== "average").reverse());
      }
    }
  }
  await page.route("**/api/list-columns", route => route.fulfill({ json: [{
    code: "RPT_ANALYSIS_RISK",
    columns: reports[0].fields.map((key, index) => ({ key, sort_order: index, is_visible: false })),
  }] }));
  await page.reload();
  await page.getByRole("tab", { name: "资金与库存", exact: true }).click();
  await page.getByRole("tab", { name: "亏损分析", exact: true }).click();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByText("当前没有可显示的列", { exact: true })).toBeVisible();
  }
});

for (const width of [1440, 720, 641, 640, 480, 390, 360, 320]) {
  test(`分润状态、业务利润和买家数（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", route => route.fulfill({ json: { ...workspace["auth/me"],
      permissions: [...workspace["auth/me"].permissions, "report.profit.read", "report.performance.read", "report.read", "customer.read"],
    } }));
    await page.route("**/api/reports/commission?*", route => route.fulfill({ json: {
      total: { order_count: 0, profit_base: "0.00" }, people: [], people_summary: [], order_groups: [],
      pending_order_count: 0, unconfigured_order_count: 0,
    } }));
    const business = { order_count: 18, main_income: "280.00", cost: "100.00", main_profit: "180.00" };
    await page.route("**/api/reports/business-pnl*", route => route.fulfill({ json: {
      total: business, items: [{ ...business, order_type: "HS", business_mode: "SELF", business_type: "RECOVERY" }],
    } }));
    await page.route("**/api/reports/order-profit?*", route => route.fulfill({ json: { items: [], count: 0, months: [{ month: new Date().toLocaleDateString("sv-SE").slice(0, 7), amount: "180.00", count: 18 }],
      total: { income: "0", cost: "0", net_profit: "0", rebate: "0" } } }));
    await page.route("**/api/reports/analysis?*", route => route.fulfill({ json: { total: 1, items: [
      { key: "期内复购", name: "期内复购", count: 18, buyer_count: 7, income: "280", cost: "100", profit: "180" },
    ] } }));
    await page.goto("/#/operations");
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    await tab("人员业绩");
    await tab("分润对账");
    const filtered = page.waitForRequest(req => req.url().includes("allocation_status=pending"));
    await page.locator(".ui-stat--interactive").filter({ hasText: "待调整" }).click();
    await filtered;
    await tab("业务分析");
    await tab("业务类型");
    if (width <= 640) {
      const summary = page.locator(".business-pnl-records .h5-record__summary").first();
      for (const key of ["order_type", "order_count", "cost"]) {
        const field = summary.locator(`[data-field-key="${key}"]`);
        await expect(field).toHaveCSS("text-align", "end");
        await expect.poll(() => field.evaluate(node => {
          const value = node.querySelector("dd")!.getBoundingClientRect();
          return Math.abs(node.getBoundingClientRect().right - value.right) <= 1;
        })).toBe(true);
      }
      await expect(summary).toContainText("280.00");
      await expect(summary).toContainText("100.00");
      await expect(summary).toContainText("180.00");
    } else {
      await expect(page.locator(".business-pnl-records").getByRole("columnheader", { name: "订单支出" })).toBeVisible();
    }
    const scoped = page.waitForRequest(req => req.url().includes("/order-profit?") && req.url().includes("order_type=HS"));
    const profitBar = page.getByRole("region", { name: "各业务订单利润" }).getByRole("button", { name: /180.00 元/ });
    if (width <= 640) await page.getByRole("button", { name: /^筛选/ }).click();
    await profitBar.click();
    await scoped;
    await page.getByRole("button", { name: "返回业务级损益" }).click();
    await expect(profitBar).toHaveAttribute("aria-pressed", "true");
    await expect(profitBar).toBeFocused();
    if (width <= 640) await expect(page.getByRole("button", { name: /^筛选/ })).toHaveAttribute("aria-expanded", "true");
    for (const [tabName, dimension] of [["游戏分析", "game"], ["渠道分析", "channel"]]) {
      await tab(tabName);
      const group = page.waitForRequest(req => req.url().includes("/order-profit?") && new URL(req.url()).searchParams.get(dimension) === "期内复购");
      const entry = page.getByRole("button", { name: "18", exact: true });
      if (width <= 640) await page.getByRole("button", { name: /^筛选/ }).click();
      await entry.click();
      await group;
      const trend = page.getByRole("region", { name: "月度订单利润走势" });
      await expect(trend).toContainText("180.00 元 · 18 单");
      await trend.getByRole("button", { name: "查看当月订单" }).click();
      await page.getByRole("button", { name: "返回期间明细" }).click();
      await expect(trend).toContainText("180.00 元 · 18 单");
      await page.route("**/api/reports/order-profit/export.csv?*", route => route.fulfill({ contentType: "text/csv", body: "订单号,订单利润" }));
      if (width < 641) await page.getByRole("button", { name: /^筛选/ }).click();
      const search = page.getByRole("searchbox", { name: "订单号搜索" });
      await search.fill("HS00");
      const searched = page.waitForRequest(req => req.url().includes("/order-profit?") && req.url().includes("keyword=HS00"));
      await search.press("Enter");
      expect(new URL((await searched).url()).searchParams.get(dimension)).toBe("期内复购");
      await expect(trend).toBeHidden();
      if (width < 641) {
        await page.getByRole("button", { name: /^筛选/ }).click();
        await expect(search).toBeHidden();
        await expect(page.getByRole("button", { name: "导出", exact: true })).toBeHidden();
        await expect(page.getByText("订单号 HS00", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: /^筛选/ }).click();
      }
      const download = page.waitForEvent("download");
      const exported = page.waitForRequest(req => req.url().includes("/order-profit/export.csv?"));
      await page.getByRole("button", { name: "导出", exact: true }).click();
      const csvParams = new URL((await exported).url()).searchParams;
      expect([csvParams.get(dimension), csvParams.get("keyword")]).toEqual(["期内复购", "HS00"]);
      await search.fill("");
      await expect(search).toHaveValue("");

      expect((await download).suggestedFilename()).toContain("期内复购");
      const all = page.getByRole("button", { name: "全部", exact: true });
      await all.click();
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "返回" + tabName }).click();
      await expect(entry).toBeFocused();
      if (width > 640) await expect(page.getByRole("button", { name: "本期", exact: true })).toHaveAttribute("aria-pressed", "true");
      if (width <= 640) await expect(page.getByRole("button", { name: /^筛选/ })).toHaveAttribute("aria-expanded", "true");
    }
    await tab("客户分析");
    const buyerEmpty = page.getByRole("region", { name: "月度成交买家数" }).getByText("期间没有可计入的成交买家");
    await expect(buyerEmpty).toBeVisible();
    if (width <= 640) await expect(buyerEmpty).toHaveClass("h5-period-empty");
    await expect(page.getByText("买家数", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("7", { exact: true }).first()).toBeVisible();
    await page.route("**/api/reports/customer-buyers?*", route => route.fulfill({ json: [
      { customer_no: "KH001", name: "核对买家", count: 4 },
      ...Array.from({ length: 19 }, (_, i) => ({ customer_no: "KH00" + (i + 2), name: "买家" + i, count: i < 2 ? 3 : 2 })),
      { customer_no: null, name: null, count: 8 },
      ...Array.from({ length: 12 }, (_, i) => ({ customer_no: "KH1" + i, name: "第二页样例" + i, count: 1 })),
      { customer_id: 22, customer_no: "KH022", name: "第二页买家", count: 5 },
    ] }));
    await page.getByRole("button", { name: "7", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("核对买家");
    await expect(dialog).toContainText("KH001");
    await dialog.locator(".ant-pagination-next button").click();
    await expect(dialog).toContainText("受限客户");
    await expect(dialog.getByRole("button", { name: "8", exact: true })).toHaveCount(0);
    await page.route("**/api/reports/analysis-orders?*", route => route.fulfill({ json: [
      { id: 1, number: "HS0199", day: "2026-10-07", income: "100", cost: "40", profit: "60" },
    ] }));
    await page.setViewportSize({ width, height: 620 });
    const buyerRequest = page.waitForRequest(r => r.url().includes("customer_id=22"));
    const buyerList = page.getByRole("dialog", { name: "期内复购 · 买家明细" });
    const buyerEntry = buyerList.getByRole("button", { name: "5", exact: true });
    await buyerEntry.scrollIntoViewIfNeeded();
    const buyerScroll = () => buyerEntry.evaluate(element => {
      let ancestor = element.parentElement;
      while (ancestor && ancestor.scrollTop === 0) ancestor = ancestor.parentElement;
      return ancestor?.scrollTop ?? 0;
    });
    const scrollTop = await buyerScroll();
    expect(scrollTop).toBeGreaterThan(0);
    await buyerEntry.click();
    await buyerRequest;
    const buyerOrders = page.getByRole("dialog", { name: "第二页买家 · 期内订单" });
    await expect(buyerOrders).toContainText("HS0199");
    await buyerOrders.locator(".ant-modal-close").click();
    await expect(buyerList.locator(".ant-pagination-item-active")).toHaveText("2");
    await expect(buyerEntry).toBeFocused();
    await expect.poll(buyerScroll).toBeCloseTo(scrollTop, 0);
    await buyerList.locator(".ant-modal-close").click();
    await page.setViewportSize({ width, height: 860 });
    const orderRequest = page.waitForRequest(r => r.url().includes("customer_orders=true"));
    await page.getByRole("button", { name: "18", exact: true }).click();
    expect(new URL((await orderRequest).url()).searchParams.get("group")).toBe("期内复购");
    await expect(dialog.getByRole("button", { name: "HS0199" })).toBeVisible();
    await dialog.locator(".ant-modal-close").click();

    await page.route("**/api/reports/analysis?*", route => {
      const params = new URL(route.request().url()).searchParams;
      const rows = Array.from({ length: 15 }, (_, i) => ({ key: "游戏" + (i + 1), name: "游戏" + (i + 1), count: 1, profit: "1.00" }));
      const offset = Number(params.get("offset"));
      return route.fulfill({ json: { total: rows.length, items: rows.slice(offset, offset + Number(params.get("limit"))) } });
    });
    await tab("游戏分析");
    if (width <= 640) await page.getByRole("button", { name: /^筛选/ }).click();
    await page.getByRole("button", { name: "全部", exact: true }).click();
    const records = page.locator(".analysis-records--game:visible");
    await expect(records.getByText("游戏15", { exact: true })).toBeVisible();
    await records.locator(".ant-pagination-options .ant-select-selector").click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: /^10\s/ }).click();
    await expect(records.getByText("游戏15", { exact: true })).toHaveCount(0);
    await records.locator(".ant-pagination-next button").click();
    await expect(records.getByText("游戏15", { exact: true })).toBeVisible();
    await expect(records.getByText("游戏10", { exact: true })).toHaveCount(0);
    await records.getByRole("button", { name: "1.00", exact: true }).last().click();
    await page.getByRole("button", { name: "返回游戏分析" }).click();
    await expect(records.locator(".ant-pagination-item-active")).toHaveText("2");
    await expect(records.getByText("游戏15", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

for (const width of [1440, 390, 320]) {
  test(`分润排行按原范围核对个人订单（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    await page.route("**/api/reports/daily-pnl?*", route => route.fulfill({ json: { items: [{ date: day, order_count: 1 }] } }));
    await page.route("**/api/reports/commission?*", route => route.fulfill({ json: {
      people: [{ user_id: 5, user_name: "核对员工", is_active: true }],
      people_summary: [{ user_id: 5, user_name: "核对员工", order_count: 1, profit_base: "-12.34",
        months: [{ month: "2026-10", count: 1, amount: "-12.34" }] }],
      order_groups: [{ order_id: 5, order_no: "HS0123", profit_base: "-12.34", orders: [] }],
      total: { order_count: 1, profit_base: "-12.34" }, pending_order_count: 2, unconfigured_order_count: 1,
    } }));
    await page.route("**/api/teams", route => route.fulfill({ json: [{ id: 2, name: "查账二组", is_active: true }] }));
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "每日经营", exact: true }).click();
    const details = page.getByRole("region", { name: "每日经营明细" });
    await expect(details.getByRole("heading", { level: 3 })).toHaveText("明细");
    await expect(details.getByRole("button", { name: "每日经营明细说明" })).toBeVisible();
    await page.getByRole("button", { name: day, exact: true }).click();
    const ranking = page.getByRole("region", { name: "分润排行榜" });
    await expect(ranking).toContainText("全部人员：待调整 2 单");
    const card = ranking.locator("xpath=ancestor::div[contains(concat(' ',normalize-space(@class),' '),' ant-card ')][1]");
    await expect(card.getByRole("heading", { name: /^分润排行榜/ })).toHaveCount(1);
    await expect(ranking.getByRole("heading", { name: `分润排行榜 · ${day}` })).toBeVisible();
    await card.getByRole("button", { name: /^筛选/ }).click();
    await card.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: "团队筛选" }) }).locator(".ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").getByText("查账二组", { exact: true }).click();
    await card.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: "人员筛选" }) }).locator(".ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").filter({ hasText: "核对员工" }).click();
    await expect(ranking).not.toContainText("待调整 2 单");
    const request = page.waitForRequest(req => req.url().includes("allocation_status=confirmed"));
    await ranking.getByRole("button", { name: "核对员工", exact: true }).click();
    const params = new URL((await request).url()).searchParams;
    expect([params.get("user_id"), params.get("from"), params.get("to")]).toEqual(["5", day, day]);
    const dialog = page.getByRole("dialog", { name: "核对员工 · 已确认分润订单" });
    expect(params.get("team_id")).toBe("2");
    await expect(dialog.locator('[aria-label="查询范围"]')).toHaveText(day + " · 查账二组");
    await expect(dialog).toContainText("个人分润合计 -12.34");
    await expect(dialog).toContainText("HS0123");
    await page.route("**/api/orders/5/cashflow-details*", route => route.fulfill({ json: {
      items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
    } }));
    await page.route("**/api/orders/5/execution-detail*", route => route.fulfill({ json: {
      account: { id: 5, source_order_id: 5, game_account: "分润核对账号", cost_amount: "120.00" },
      orders: [{ order_id: 5, order_no: "HS0123", game_type_label: "核对游戏", order_type: "HS", active_consignments: [], events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
    } }));
    await dialog.getByRole("button", { name: "HS0123", exact: true }).click();
    const original = page.getByRole("dialog", { name: "订单详情" });
    const summary = original.getByRole("group", { name: "订单摘要" });
    for (const value of ["HS0123", "核对游戏", "分润核对账号", "120.00"]) await expect(summary).toContainText(value);
    await original.locator(".ant-modal-close").click();
    await expect(dialog.getByRole("button", { name: "HS0123", exact: true })).toBeVisible();
    await dialog.locator(".ant-modal-close").click();
    await expect(ranking).not.toContainText("待调整 2 单");
    await expect(ranking).toContainText(day);
    await expect(ranking.getByRole("region", { name: "个人已确认分润月度走势" })).toHaveCount(0);
    await ranking.getByRole("button", { name: "查看所选期间排行" }).click();
    const rankingFilters = card.getByRole("button", { name: /^筛选/ });
    if (width <= 640 && await rankingFilters.getAttribute("aria-expanded") === "false") await rankingFilters.click();
    await card.getByRole("button", { name: "全部", exact: true }).click();
    const person = page.getByRole("combobox", { name: "人员筛选" });
    if (!await person.isVisible()) await card.getByRole("button", { name: /^筛选/ }).click();
    await card.locator(".ant-select").filter({ has: person }).locator(".ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").filter({ hasText: "核对员工" }).click();
    const trend = ranking.getByRole("region", { name: "个人已确认分润月度走势" });
    await expect(trend).toContainText("-12.34 元 · 1 单");
    const monthRequest = page.waitForRequest(req => req.url().includes("allocation_status=confirmed"));
    if (width <= 640) await trend.getByRole("button", { name: /^个人已确认分润月度走势/ }).click();
    else await trend.getByRole("img").click();
    const monthParams = new URL((await monthRequest).url()).searchParams;
    expect([monthParams.get("from"), monthParams.get("to"), monthParams.get("user_id")]).toEqual(["2026-10-01", "2026-10-31", "5"]);
    await expect(dialog).toContainText("HS0123");
    await dialog.locator(".ant-modal-close").click();
    await expect(trend).toContainText("-12.34 元 · 1 单");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
