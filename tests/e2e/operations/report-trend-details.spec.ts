import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440, 641, 640, 390, 320]) {
  test(`亏损日查单、团队历史趋势与分润人员查账（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", r => r.fulfill({ json: { ...workspace["auth/me"],
      permissions: [...workspace["auth/me"].permissions, "report.profit.read", "report.performance.read", "finance.read"],
    } }));
    await page.route("**/api/teams", r => r.fulfill({ json: [{ id: 2, name: "报表二组", is_active: true }] }));
    const loss = { day: "2026-10-08", count: 2, profit: "-30.00" };
    await page.route("**/api/reports/analysis?*", r => r.fulfill({ json: { total: 1,
      items: [{ key: "HS", name: "HS", count: 3, profit: "-34.00", average: "-11.33" }], loss_days: [loss, { day: "2026-10-10", count: 1, profit: "-4.00" }],
    } }));
    await page.route("**/api/reports/loss-orders?*", r => r.fulfill({ json: [
      { id: 1, number: "HS0801", day: loss.day, income: "5", cost: "15", profit: "-10.00" },
      { id: 2, number: "HS0802", day: loss.day, income: "5", cost: "25", profit: "-20.00" },
    ] }));
    const dailyRequests: URLSearchParams[] = [];
    await page.route("**/api/reports/daily-pnl?*", r => {
      dailyRequests.push(new URL(r.request().url()).searchParams);
      const day = new URL(r.request().url()).searchParams.get("to");
      return r.fulfill({ json: { items: day ? [{ date: day, inbound_order_count: 7, outbound_order_count: 3, recognized_order_count: 1,
        outbound_profit: "35.40", recognized_income: "45.40", recognized_expense: "10", net_profit: "35.40" }] : [] } });
    });
    const person = { user_id: 7, user_name: "核对人员", order_count: 1, profit_base: "18.00" };
    await page.route("**/api/reports/commission?*", r => r.fulfill({ json: {
      total: { order_count: 1, profit_base: "18.00" }, people: [{ ...person, is_active: true }], people_summary: [person],
      order_groups: [{ order_id: 1, order_no: "HS0803", profit_base: "18.00", orders: [person] }],
    } }));
    await page.route("**/api/orders/1/cashflow-details*", r => r.fulfill({ json: {
      items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
    } }));
    await page.route("**/api/orders/1/execution-detail*", r => r.fulfill({ json: {
      account: { id: 1, source_order_id: 1, game_account: "走势原单账号" },
      orders: [{ order_id: 1, order_no: "HS0801", order_type: "HS", active_consignments: [], events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
    } }));
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
    await page.goto("/#/operations");
    await tab("资金与库存");
    await tab("亏损分析");
    await button("全部").click();
    const chart = page.getByRole("region", { name: "亏损走势" });
    await expect(chart).toContainText("-34.00 元 · 3 单");
    await page.route("**/api/reports/analysis-orders?*", r => r.fulfill({ json: [
      { id: 1, number: "HS0801", day: loss.day, profit: "-10.00" },
      { id: 2, number: "HS0802", day: loss.day, profit: "-20.00" },
      { id: 3, number: "HS0803", day: "2026-10-10", profit: "-4.00" },
    ] }));
    await chart.getByRole("button", { name: "查看当月亏损单" }).click();
    await expect(page.getByRole("dialog")).toContainText("亏损单数 3 单");
    await expect(page.getByRole("dialog")).toContainText("-34.00");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await chart.getByText("按日", { exact: true }).click();
    await expect(chart).toContainText("-4.00 元 · 1 单");
    await chart.getByText("亏损单数", { exact: true }).click();
    const query = page.waitForRequest(r => r.url().includes("/reports/loss-orders?"));
    await chart.getByRole("img", { name: "亏损单数走势" }).click({ position: { x: 3, y: 40 } });
    expect(new URL((await query).url()).searchParams.get("day")).toBe(loss.day);
    await expect(page.getByRole("dialog")).toContainText("亏损单数 2 单");
    await expect(page.getByRole("dialog")).toContainText("-30.00");
    await button("HS0801").click();
    const original = page.getByRole("dialog", { name: "订单详情" });
    await expect(original).toContainText("走势原单账号");
    await original.locator(".ant-modal-close").click();
    await expect(page.getByRole("dialog")).toContainText("HS0802");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await expect(chart).toContainText("-30.00 元 · 2 单");
    await expect(chart.getByRole("img", { name: "亏损单数走势" })).toBeVisible();
    await expect(button("全部")).toHaveAttribute("aria-pressed", "true");

    await tab("经营总览");
    await tab("每日经营");
    await button("上期").click();
    const team = page.getByRole("combobox", { name: "团队筛选" });
    if (!await team.isVisible()) await button(/^筛选/).click();
    await page.locator(".ant-select").filter({ has: team }).locator(".ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").filter({ hasText: "报表二组" }).click();
    const endButton = button("截至所选期末");
    if (!await endButton.isVisible()) await page.keyboard.press("Escape");
    const cutoff = page.getByLabel("趋势截止日", { exact: true });
    const today = await cutoff.inputValue();
    await endButton.click();
    await expect(cutoff).not.toHaveValue(today);
    const end = await cutoff.inputValue();
    await expect.poll(() => dailyRequests.some(params => params.get("team_id") === "2" && params.get("to") === end
      && (Date.parse(end) - Date.parse(params.get("from")!)) / 86400000 === 29)).toBe(true);
    const metric = page.getByRole("combobox", { name: "趋势指标" });
    await page.locator(".ant-select").filter({ has: metric }).locator(".ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").getByText("入库 / 出库", { exact: true }).click();
    const movement = page.getByRole("img", { name: "近30日入库 / 出库趋势" });
    await expect(movement.locator("desc")).toContainText("入库 7 / 出库 3");
    await movement.focus();
    await movement.press("End");
    await movement.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("报表二组");
    await expect(page.getByRole("dialog")).toContainText("35.40");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await expect(button("上期")).toHaveAttribute("aria-pressed", "true");

    await tab("分润排行榜");
    await tab("每日明细");
    await expect(cutoff).toHaveValue(end);
    await expect(movement).toBeVisible();
    await expect(page.getByRole("tabpanel", { name: "每日明细" }).getByText("报表二组", { exact: true })).toBeVisible();
    await tab("人员业绩");
    await tab("分润对账");
    if (width <= 640) {
      const row = page.locator(".commission-records .h5-record").first();
      await row.locator(".h5-record__toggle").click();
      const original = page.getByRole("dialog", { name: "订单详情" });
      await row.getByRole("button", { name: "查看订单详情", exact: true }).click();
      await expect(original).toBeVisible();
      await original.locator(".ant-modal-close").click();
      await expect(row.getByRole("button", { name: "查看订单详情", exact: true })).toBeVisible();
    }
    if (width <= 640) await button(/^筛选/).click();
    const oldest = page.getByRole("button", { name: "最旧在前", exact: true });
    await oldest.click();
    await expect(oldest).toHaveAttribute("aria-pressed", "true");
    if (width <= 640) {
      await button(/^筛选/).click();
      await expect(oldest).toBeHidden();
      await expect(page.getByText("最旧在前", { exact: true })).toBeVisible();
    }
    const summary = button(/^人员分润汇总 ·/);
    await expect(summary).not.toContainText(/共\s*\d+\s*人/);
    await expect(summary).toHaveAttribute("aria-expanded", width <= 640 ? "false" : "true");
    if (width <= 640) await summary.click();
    const scoped = page.waitForRequest(r => r.url().includes("/reports/commission?") && r.url().includes("user_id=7"));
    await button("核对人员").click();
    const filters = new URL((await scoped).url()).searchParams;
    expect(filters.get("allocation_status")).toBe("confirmed");
    expect(filters.get("to")).toBe(end);
    await expect(summary).toHaveCount(0);
    await expect(page.getByText("HS0803", { exact: true }).first()).toBeVisible();
    await button(/返回全部人员/).click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

for (const width of [1440, 641, 640, 390, 360]) {
  test(`资金周期与投资款按月查账并返回（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    if (width === 360) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", r => r.fulfill({ json: { ...workspace["auth/me"],
      permissions: [...workspace["auth/me"].permissions, "finance.read", "report.profit.read", "investment.read", "cashflow.read.studio"],
    } }));
    await page.route("**/api/reports/analysis?*", r => r.fulfill({ json: { total: 1, items: [{ key: "HS", name: "HS", count: 4 }],
      cycle_months: new URL(r.request().url()).searchParams.has("from")
        ? [{ month: new URL(r.request().url()).searchParams.get("from")!.slice(0, 7), count: 2, total_days: 18 }]
        : [{ month: "2026-10", count: 1, total_days: 12 }, { month: "2026-11", count: 3, total_days: 12 }] } }));
    await page.route("**/api/reports/analysis-orders?*", r => r.fulfill({ json: [{ id: 3, number: "HS0100", days: 12, trade_date: "2026-10-01", day: "2026-10-13" }] }));
    const row = { month: "2026-10", investment: "0.00", withdrawal: "25.00", operating_profit: "40.00" };
    await page.route(/\/api\/reports\/investment(?:\?|$)/, r => r.fulfill({ json: { items: [new URL(r.request().url()).searchParams.has("from") ? { ...row, withdrawal: "0.00" } : row], total: row } }));
    await page.route("**/api/reports/investment-flows?*", r => r.fulfill({ json: { items: [], total: "25.00", by_source: {} } }));
    await page.goto("/#/operations");
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).first().click();
    await tab("资金与库存");
    await tab("资金效率");
    if (width <= 640) await page.getByRole("button", { name: /^筛选/ }).click();
    await page.getByRole("button", { name: "全部", exact: true }).click();
    const cycle = page.getByRole("region", { name: "平均订单周期走势" });
    await expect(cycle).toContainText("区间平均 6.00 天 · 4 单");
    const periodControls = cycle.locator(".report-trend-controls");
    await expect(periodControls.getByRole("button", { name: "查看当月订单" })).toBeVisible();
    if (width <= 640) {
      const month = periodControls.locator(".ant-select-selection-item");
      await expect(month).toHaveText("2026-11");
      expect(await month.evaluate(label => label.scrollWidth <= label.clientWidth + 1)).toBe(true);
    }
    const orders = page.waitForRequest(r => r.url().includes("/analysis-orders?"));
    await cycle.getByRole("img").click({ position: { x: 2, y: 40 } });
    expect(new URL((await orders).url()).searchParams.get("from")).toBe("2026-10-01");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("HS0100");
    await dialog.locator(".ant-modal-close").click();
    await expect(cycle).toContainText("12.00 天 · 1 单");
    const plot = cycle.getByRole("img");
    await plot.press("End");
    for (let attempt = 0; attempt < 2; attempt++) {
      await plot.press("Enter");
      await expect(page.getByRole("dialog", { name: "2026-11 · 订单周期" })).toBeVisible();
      await dialog.locator(".ant-modal-close").click();
      await page.getByRole("button", { name: "全部", exact: true }).focus();
      await plot.focus();
    }
    await page.getByRole("button", { name: "本期", exact: true }).click();
    await expect(cycle).toContainText("9.00 天 · 2 单");
    await expect(cycle.getByRole("combobox")).toHaveCount(0);
    await expect(cycle.getByRole("img")).toHaveCount(0);
    await cycle.getByRole("button", { name: "查看当月订单" }).click();
    await expect(dialog).toContainText("HS0100");
    await dialog.locator(".ant-modal-close").click();
    await page.getByRole("button", { name: "全部", exact: true }).click();
    await tab("投资与收益");
    if (width <= 640) await page.getByRole("button", { name: /^筛选/ }).click();
    const chart = page.getByRole("region", { name: "月度投资款与利润提取" });
    await expect(chart.getByRole("heading", { name: "月度走势", exact: true })).toBeVisible();
    await expect(chart.getByText("投资款", { exact: true })).toBeVisible();
    await expect(chart.getByText("利润提取", { exact: true })).toBeVisible();
    await expect(chart.locator(".chart-legend__item")).toHaveCount(2);
    const bar = chart.getByRole("button", { name: "2026-10 利润提取 25.00 元" });
    const flows = page.waitForRequest(r => r.url().includes("/investment-flows?"));
    await expect(chart.getByRole("button")).toHaveCount(1);
    await bar.click();
    expect(new URL((await flows).url()).searchParams.get("direction")).toBe("OUT");
    await dialog.locator(".ant-modal-close").click();
    await expect(bar).toHaveAttribute("aria-pressed", "true");
    await expect(bar).toBeFocused();
    await page.getByRole("button", { name: "本期", exact: true }).click();
    await expect(chart).toContainText("期间无投资款或利润提取");
    await expect(chart.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "40.00", exact: true })).toBeVisible();
    if (width <= 640) {
      await expect(chart.getByRole("heading")).toHaveCount(0);
      const record = page.locator(".h5-period-records .h5-record").first();
      const fields = record.locator(".h5-record__summary > div");
      await expect(fields).toHaveCount(4);
      await expect(record.locator(".h5-period-zero")).toHaveCount(2);
      await expect.poll(async () => fields.evaluateAll(nodes => {
        const [month, profit, investment, withdrawal] = nodes.map(node => node.getBoundingClientRect());
        return Math.abs(month.bottom - profit.bottom) <= 12 && month.right <= profit.left
          && profit.bottom <= investment.top && investment.right <= withdrawal.left;
      })).toBe(true);
    } else {
      await expect(chart.getByRole("heading", { name: "月度走势", exact: true })).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [1440, 641, 640, 390, 320]) {
  test(`月度利润构成和成交买家逐级查账（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", r => r.fulfill({ json: { ...workspace["auth/me"],
      permissions: [...workspace["auth/me"].permissions, "report.pnl.read", "report.profit.read", "customer.read",
        "finance.read", "cashflow.read", "cashflow.read.studio"],
    } }));
    let from = "", month = "";
    let emptyMetrics = false;
    await page.route("**/api/reports/monthly-pnl?*", r => {
      from = new URL(r.request().url()).searchParams.get("from")!;
      month = from.slice(0, 7);
      const row = { month, recognized_income: "120", recognized_expense: "40", net_profit: "80",
        order_profit: "60", studio_other_income: "30", studio_expense: "10", studio_net: "20", operating_profit: "80" };
      return r.fulfill({ json: { items: emptyMetrics ? [{ month, operating_profit: "0" }] : [row], total: row } });
    });
    await page.route("**/api/reports/monthly-details?*", r => r.fulfill({ json: { items: [], total: "40", by_source: {} } }));
    await page.route("**/api/reports/analysis?*", r => r.fulfill({ json: { total: 0, items: [],
      buyer_months: [{ month, count: 2 }], distinct_buyers: 2 } }));
    await page.route("**/api/reports/customer-buyers?*", r => r.fulfill({ json: [
      { customer_id: 7, name: "按月买家", customer_no: "KH0007", count: 3 }, { name: null, customer_no: null, customer_id: null, count: 1 },
    ] }));
    await page.route("**/api/reports/analysis-orders?*", r => r.fulfill({ json: [{ id: 1, number: "HS0077", day: from, profit: "5" }] }));
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await page.goto("/#/operations");
    await tab("经营损益");
    if (width < 640) {
      const record = page.locator(".monthly-records .h5-record").first();
      await expect.poll(() => record.locator(".h5-record__summary > div").evaluateAll(fields =>
        fields.map(field => field.getAttribute("data-field-key")))).toEqual([
        "month", "operating_profit", "order_profit", "studio_net",
      ]);
      await record.getByRole("button", { name: "更多字段" }).click();
      await expect(record).toContainText("核算收入");
    }
    const net = page.getByRole("region", { name: "净利润趋势" });
    await net.getByRole("button", { name: "查构成" }).click();
    const parts = net.getByRole("region", { name: "净利润构成" });
    const expense = page.waitForRequest(r => r.url().includes("metric=recognized_expense"));
    await parts.getByRole("button", { name: "40.00" }).click();
    const period = new URL((await expense).url()).searchParams;
    expect(period.get("from")).toBe(from);
    await dialog.locator(".ant-modal-close").click();
    await expect(parts).toContainText("核算收入");
    await net.getByText("经营利润", { exact: true }).click();
    await expect(page.getByRole("region", { name: "经营利润构成" })).toContainText("工作室支出");
    await page.getByRole("region", { name: "经营利润趋势" }).getByText("工作室净额", { exact: true }).click();
    const studio = page.getByRole("region", { name: "工作室净额趋势" });
    await expect(studio).toContainText("20.00 元");
    for (const [metric, amount] of [["studio_other_income", "30.00"], ["studio_expense", "10.00"]]) {
      const request = page.waitForRequest(r => r.url().includes("metric=" + metric));
      await studio.getByRole("button", { name: amount }).click();
      const filter = new URL((await request).url()).searchParams;
      expect([filter.get("from"), filter.get("to")]).toEqual([from, period.get("to")]);
      await dialog.locator(".ant-modal-close").click();
      await expect(studio).toContainText(month);
    }
    await tab("业务分析");
    await tab("客户分析");
    const buyers = page.getByRole("region", { name: "月度成交买家数" });
    await expect(buyers).toContainText(month + " · 成交买家 2 人");
    await expect(buyers.getByRole("combobox")).toHaveCount(0);
    await expect(buyers.getByRole("img")).toHaveCount(0);
    const list = page.waitForRequest(r => r.url().includes("/customer-buyers?"));
    await buyers.getByRole("button", { name: "查看买家名单" }).click();
    const params = new URL((await list).url()).searchParams;
    expect([params.get("from"), params.get("to")]).toEqual([from, period.get("to")]);
    await expect(dialog).toContainText("受限客户");
    await expect(dialog.getByRole("button", { name: "1", exact: true })).toHaveCount(0);
    const buyerList = page.getByRole("dialog", { name: /成交买家$/ });
    const orders = page.waitForRequest(r => r.url().includes("customer_id=7"));
    const entry = buyerList.getByRole("button", { name: "3", exact: true });
    await entry.click();
    expect(new URL((await orders).url()).searchParams.get("from")).toBe(from);
    const orderList = page.getByRole("dialog", { name: "按月买家 · 期内订单" });
    await expect(orderList).toContainText("HS0077");
    await orderList.locator(".ant-modal-close").click();
    await expect(entry).toBeFocused();
    await buyerList.locator(".ant-modal-close").click();
    await expect(buyers).toContainText(month);
    emptyMetrics = true;
    await page.reload();
    await tab("经营损益");
    const metricSwitch = page.locator(".profit-trend .ant-segmented-item-label");
    const empty = net.getByText("所选期间暂无有效金额");
    await expect(empty).toHaveClass(width <= 640 ? "h5-period-empty" : "muted");
    await metricSwitch.getByText("核算收支", { exact: true }).click();
    const cashflowEmpty = page.getByRole("region", { name: "核算收支趋势" }).getByText("所选期间暂无核算收支");
    await expect(cashflowEmpty).toBeVisible();
    await expect(page.locator(".profit-trend .h5-period-empty")).toHaveCount(width <= 640 ? 1 : 0);
    await metricSwitch.getByText("经营利润", { exact: true }).click();
    await expect(page.getByRole("region", { name: "经营利润趋势" })).toContainText("0.00 元");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
