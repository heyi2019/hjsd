import { expect, test, type Page } from "@playwright/test";
import { profitAllocationResponse } from "../../../fixtures/shared/api/api-responses";
import { navItem } from "../../support/api-stub";
import { installUiMock } from "../../support/ui-mock";
import { uiResponse } from "../../support/ui-data";

test.beforeEach(installUiMock);

test("普通员工(employee)看不到经营中心与资金中心导航", { tag: "@core" }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem("hj.dev-user", "employee");
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  // 先等员工工作台和可用导航渲染，再验证受限入口，防止空页面误通过。
  await Promise.all([
    expect(page.getByTestId("workbench-personal-customers")).toHaveAttribute("role", "button"),
    ...["工作台", "业务中心", "客户中心"].map(label => expect(navItem(page, label)).toBeVisible()),
  ]);
  await expect(page.locator(".nav-item", { hasText: /^(经营中心|资金中心)$/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

// 每次均从新文档取得会话，避免用上一个角色保留的页签或汇总做断言。
async function openAs(page: Page, path: string, permissions: string[], ownerScope = "SELF", role = "CUSTOM_REVIEW") {
  const user = uiResponse("auth/me", new URLSearchParams()) as object;
  await page.goto("about:blank");
  await page.unroute("**/api/auth/me*");
  await page.route("**/api/auth/me*", route => route.fulfill({
    json: { ...user, role, permissions, owner_scope: ownerScope },
  }));
  await page.goto("/#/" + path);
}

test("PC 和 H5 订单利润独立授权，通用导出不开放分项报表导出", { tag: "@mock-ui" }, async ({ page }) => {
  await page.route("**/api/reports/order-profit/export.csv*", route =>
    route.fulfill({ contentType: "text/csv", body: "订单号,利润\n" }));
  const read = ["finance.read", "report.profit.read"];
  const exportButton = page.getByRole("button", { name: "导出", exact: true });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, "operations", [...read, "report.export"]);
    await expect(page.getByText("所选区间无订单", { exact: true })).toBeVisible();
    if (width === 390) await page.getByRole("button", { name: "筛选", exact: true }).click();
    await expect(page.getByRole("tab", { name: "分润对账" })).toHaveCount(0);
    await expect(exportButton).toHaveCount(0);
    await openAs(page, "operations", [...read, "report.profit.export"]);
    await expect(page.getByText("所选区间无订单", { exact: true })).toBeVisible();
    if (width === 390) await page.getByRole("button", { name: "筛选", exact: true }).click();
    const download = page.waitForEvent("download");
    await exportButton.click();
    expect((await download).suggestedFilename()).toContain("订单利润明细");
  }
});

test("PC 和 H5 分润对账按本人、团队及全部范围发送查询", { tag: "@mock-ui" }, async ({ page }) => {
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const scope of ["SELF", "TEAM", "ALL"]) {
      const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api/reports/commission");
      await openAs(page, "operations", ["report.read"], scope);
      const query = new URL((await response).url()).searchParams;
      expect(query.get("mine")).toBe(scope === "ALL" ? null : "true");
      expect(query.get("all_people")).toBe(scope === "ALL" ? "true" : null);
      await expect(page.getByText("所选区间无分润记录", { exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: "经营总览" })).toHaveCount(0);
    }
  }
});

test("PC 和 H5 凭证查看、核实和订单更改分别授权", { tag: "@mock-ui" }, async ({ page }) => {
  const read = ["finance.read", "reconciliation.read", "cashflow.read", "order.read"];
  const path = "funds?tab=reconciliations&proof=all";
  const row = {
    flow_no: "SR00015", order_id: 7, account_id: 3, order_no: "HS0010", ledger_type: "BUSINESS",
    pool_id: 1, pool_name: "测试账户", amount: "4500.00", proof_amount: "4815.00", difference: "315.00",
    issues: ["mismatch"],
    proof_files: ["2000.00", "1800.00", "1015.00"].map((amount, i) => ({ id: 71 + i, file_name: "付款.png", amounts: [amount] })), version: "v1", notified: false, occurred_on: "2026-12-01",
    reviewed_at: null, reviewed_by: null, reason: null,
  };
  await page.route("**/api/attachments/{71,72,73}/thumbnail*", r => r.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#176deb"/><text x="10" y="34" fill="white" font-size="22">¥' + row.proof_files[Number(r.request().url().split("/attachments/")[1].split("/")[0]) - 71].amounts[0] + '</text></svg>',
  }));
  await page.route("**/api/reconciliations/proof-checks?*", r => r.fulfill({ json: { items: [row], total: 1 } }));
  const confirm = page.getByRole("button", { name: "核实无误" });
  const edit = page.getByRole("button", { name: "有误，去更改" });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, path, read);
    await expect(page.getByText(row.flow_no, { exact: true })).toBeVisible();
    await expect(page.getByText(/图3 1,?015.00/)).toBeVisible();
    await expect(page.getByText(/图1 2,?000.00/)).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    await openAs(page, path, [...read, "reconciliation.resolve"]);
    await expect(confirm).toBeVisible();
    await expect(edit).toHaveCount(0);
    await confirm.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(row.flow_no);
    await dialog.getByRole("button", { name: /取\s*消/ }).click();
    await expect(dialog).toHaveCount(0);
    await openAs(page, path, [...read, "order.update"]);
    await expect(edit).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await openAs(page, path.replace("all", row.flow_no), [...read, "order.update", "reconciliation.resolve"]);
    const details = page.locator(".proof-check__breakdown");
    await expect(details).toContainText(/图3 1,?015.00/);
    expect(await details.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await expect(edit).toBeVisible();
    await expect(confirm).toBeVisible();
    if (process.env.PROOF_PREVIEW) {
      await page.locator(".proof-check__files img").first().evaluate((image: HTMLImageElement) => image.decode());
      await page.screenshot({ path: process.env.PROOF_PREVIEW + "/" + width + ".png" });
    }
  }
});

test("PC 和 H5 工资管理同时要求本人和全员查看，查看全员不自动开放编辑", { tag: "@mock-ui" }, async ({ page }) => {
  const read = ["payroll.read", "payroll.read.all"];
  const create = page.getByRole("button", { name: "新增工资项目" });
  const projects = page.getByRole("heading", { name: "工资项目" });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const grants of [["payroll.read", "payroll.manage"], read]) {
      await openAs(page, "funds?tab=payroll", grants);
      await expect(projects).toBeVisible();
      await expect(create).toHaveCount(0);
      await expect(page.getByRole("button", { name: "发薪日设置" })).toHaveCount(0);
    }
    await openAs(page, "funds?tab=payroll", [...read, "payroll.manage"]);
    await expect(projects).toBeVisible();
    await create.click();
    await expect(page.getByRole("dialog")).toContainText("新增工资项目");
  }
});

test("PC 和 H5 资本收支的查看、注资和提取利润分别生效", { tag: "@mock-ui" }, async ({ page }) => {
  const empty = { items: [], total: "0.00" };
  await page.route("**/api/reports/capital-ledger*", route => route.fulfill({ json: { IN: empty, OUT: empty } }));
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const grants of [[], ["studio.invest"], ["studio.withdraw"], ["studio.invest", "studio.withdraw"]]) {
      await openAs(page, "funds?tab=capital", ["investment.read", "cashflow.read.studio", ...grants], "ALL");
      const ledger = page.locator(".finance-capital-ledger");
      await expect(ledger).toBeVisible();
      await expect(ledger.getByRole("button", { name: "注资", exact: true })).toHaveCount(Number(grants.includes("studio.invest")));
      await expect(ledger.getByRole("button", { name: "提取利润", exact: true })).toHaveCount(Number(grants.includes("studio.withdraw")));
    }
  }
});

test("PC 和 H5 切换工作室后返回工作台并按新工作室重新读取汇总", { tag: "@mock-ui" }, async ({ page }) => {
  const profile = uiResponse("auth/me", new URLSearchParams()) as object;
  const teams = [{ id: 11, name: "工作室甲" }, { id: 22, name: "工作室乙" }];
  const summary = uiResponse("workbench/summary", new URLSearchParams()) as object;
  const personalOrders = page.getByTestId("workbench-personal-orders");
  await page.route("**/api/workbench/summary*", route => {
    const team = route.request().headers()["x-team-id"];
    return route.fulfill({ json: { ...summary, personal_orders: team === "11" ? 137 : team === "22" ? 284 : 0 } });
  });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("about:blank");
    await page.unroute("**/api/auth/me*");
    await page.route("**/api/auth/me*", route => route.fulfill({
      json: { ...profile, role: "CUSTOM_SUPER_ADMIN", id: width, team_ids: [], team_choices: teams },
    }));
    await page.goto("/#/workbench");
    await expect(personalOrders).toContainText("137");
    const me = page.locator('[data-nav-key="me"]');
    if (width === 390) await me.click();
    await page.getByRole("button", { name: "切换工作室，当前工作室甲" }).click();
    await page.getByRole("menuitem", { name: "工作室乙" }).click();
    await page.getByRole("button", { name: "确认切换" }).click();
    await expect(page).toHaveURL(/#\/workbench$/);
    await expect(personalOrders).toContainText("284");
    await expect(personalOrders).not.toContainText("137");
    if (width === 390) await me.click();
    await expect(page.getByRole("button", { name: "切换工作室，当前工作室乙" })).toBeVisible();
  }
});

test("PC 和 H5 分润直达按查看与管理权限区分读取、编辑及取消", { tag: "@mock-ui" }, async ({ page }) => {
  const path = "business/ledger?allocation_order_id=13";
  const saved = profitAllocationResponse([
    { id: 1, order_id: 13, user_id: 9, role: "SALES", allocation_type: "SELL", allocation_rate: "60", allocation_amount: "30.00" },
    { id: 2, order_id: 13, user_id: null, role: "OWNER", allocation_type: "COMPANY", allocation_rate: "40", allocation_amount: "20.00" },
  ], { revision: "saved", order_profit: "50.00", allocatable_profit: "30.00" });
  const requests: string[] = [];
  await page.route("**/api/users/options*", route => route.fulfill({ json: [
    { id: 9, username: "staff9", display_name: "测试经办人", is_active: true },
  ] }));
  await page.route("**/api/orders/13/profit-allocations*", route => {
    requests.push(route.request().method());
    return route.fulfill({ json: saved });
  });
  const dialog = page.getByRole("dialog").first();
  const edit = dialog.getByRole("button", { name: /^编\s*辑$/ });
  const cancel = dialog.getByRole("button", { name: "取消分润", exact: true });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    requests.length = 0;
    await openAs(page, path, ["order.read", "order.allocation.manage"]);
    await expect(page.getByText("HS0010", { exact: true }).first()).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual([]);
    await openAs(page, path, ["order.read", "order.allocation.read"]);
    await expect(dialog.getByText("查看订单详情", { exact: true })).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(cancel).toHaveCount(0);
    await openAs(page, path, ["order.read", "order.allocation.read", "order.allocation.manage"]);
    await expect(edit).toBeVisible();
    await cancel.click();
    await page.getByRole("button", { name: "保留分润", exact: true }).click();
    await expect(cancel).toBeVisible();
    expect(requests).toEqual(["GET", "GET"]);
  }
});

test("PC 和 H5 经办人打开本人凭证提醒仅标记已读", { tag: "@mock-ui" }, async ({ page }) => {
  const read = ["notification.read", "finance.center", "finance.read", "reconciliation.read", "cashflow.read"];
  const row = {
    flow_no: "SR00015", ledger_type: "BUSINESS", pool_id: 1, pool_name: "测试账户",
    amount: "4500.00", proof_amount: "4815.00", difference: "315.00",
    issues: ["mismatch"], proof_files: [], version: "v1", notified: false, occurred_on: "2026-12-01",
    reviewed_at: null, reviewed_by: null, reason: null,
  };
  let reads = 0;
  await page.route("**/api/reconciliations/proof-checks?*", r => r.fulfill({ json: { items: [row], total: 1 } }));
  await page.route("**/api/reconciliations/proof-checks/SR00015/read", r => {
    reads++;
    return r.fulfill({ json: { ok: true, read_at: "2026-12-31T17:50:00" } });
  });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, "workbench", read, "SELF", "OPERATOR");
    const notice = page.locator(".notification__proof:visible").filter({ hasText: row.flow_no }).first();
    await expect(notice).toContainText("金额不符");
    await notice.scrollIntoViewIfNeeded();
    const layout = await notice.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const summary = getComputedStyle(el.querySelector(".notification__proof-summary")!);
      return { inside: rect.left >= 0 && rect.right <= innerWidth, font: parseFloat(summary.fontSize), gap: parseFloat(summary.columnGap) };
    });
    expect(layout.inside).toBe(true);
    expect(layout.font).toBeGreaterThanOrEqual(12);
    expect(layout.gap).toBeGreaterThan(0);
    await notice.click();
    await expect(page).toHaveURL(/proof=SR00015/);
    await expect(page.getByText("待核实凭证")).toBeVisible();
    await expect(page.getByRole("button", { name: /核实无误|通知核实/ })).toHaveCount(0);
  }
  expect(reads).toBe(2);
});

test("PC 和 H5 消息待办凭证信息紧凑排列", { tag: "@mock-ui" }, async ({ page }) => {
  const row = {
    flow_no: "SR00015", order_no: "HS0010", ledger_type: "BUSINESS", pool_id: 1, pool_name: "测试账户",
    amount: "2900.00", proof_amount: "3200.00", difference: "300.00", issues: ["mismatch"],
    proof_files: [{ id: 71, amounts: ["2200.00"] }, { id: 72, amounts: ["1000.00"] }],
    version: "v1", notified: false, occurred_on: "2026-12-01", reviewed_at: null,
  };
  await page.route("**/api/reconciliations/proof-checks?*", r => r.fulfill({ json: { items: [row], total: 1 } }));
  let desktopArtwork: string | null = null;
  for (const width of [1366, 640, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, "workbench", ["notification.read", "finance.center", "finance.read", "reconciliation.read", "cashflow.read", "installment.read", "inventory.read"], "SELF", "OPERATOR");
    if (width === 1366) desktopArtwork = await page.locator(".workbench-tasks .task-art").getAttribute("src");
    if (width === 390) {
      await expect(page.locator(".h5-latest-messages")).toHaveCount(2);
      const shells = await page.locator(".h5-latest-messages").evaluateAll(elements => elements.map(el => {
        const style = getComputedStyle(el);
        const heading = el.querySelector("header h3")!;
        const action = el.querySelector("header button")!.getBoundingClientRect();
        const panel = el.getBoundingClientRect();
        const header = el.querySelector("header")!.getBoundingClientRect();
        return { background: style.backgroundColor, border: style.borderRadius, padding: style.padding, shadow: style.boxShadow,
          headingFont: getComputedStyle(heading).font, headingLeft: heading.getBoundingClientRect().left - panel.left,
          panelLeft: panel.left, panelRight: panel.right, headerHeight: Math.round(header.height),
          actionTop: action.top - header.top, actionRight: panel.right - action.right, actionHeight: Math.round(action.height) };
      }));
      expect(shells).toHaveLength(2);
      expect(shells[0]).toEqual(shells[1]);
      const header = page.locator(".h5-pending-tasks > header");
      await expect(header.getByRole("heading", { name: "待处理事项" })).toBeVisible();
      await expect(header.getByRole("button", { name: "我的待办" })).toHaveAttribute("aria-expanded", "false");
      await page.getByText("查看业务总览", { exact: true }).click();
      const overviewContract = page.getByTestId("workbench-overdue-installments");
      const reminderContract = page.locator(".h5-pending-tasks .ui-stat").filter({ hasText: "逾期合约" });
      await expect(overviewContract).toHaveCount(0);
      await expect(reminderContract).toBeVisible();
      const contractStyle = (el: Element) => {
        const style = getComputedStyle(el);
        const { left, right, height } = el.getBoundingClientRect();
        return { background: style.background, radius: style.borderRadius, padding: style.padding,
          left: Math.round(left), right: Math.round(right), height: Math.round(height), value: el.querySelector(".ui-stat__value")?.textContent };
      };
      await expect(reminderContract).toBeVisible();
      const overviewInventory = page.getByTestId("workbench-inventory-overdue");
      const reminderInventory = page.locator(".h5-pending-tasks .ui-stat").filter({ hasText: "在库超期账号" });
      await expect(reminderInventory).toBeVisible();
      const artwork = reminderInventory.locator("img");
      await expect(artwork).toBeVisible();
      expect(await artwork.getAttribute("src")).toBe(desktopArtwork);
      await artwork.evaluate((image: HTMLImageElement) => image.decode());
      await expect(overviewInventory).toHaveCount(0);
      const left = await reminderContract.evaluate(contractStyle);
      const right = await reminderInventory.evaluate(contractStyle);
      expect(left.height).toBe(right.height);
      expect(left.right).toBeLessThan(right.left);
      expect(right.right).toBeLessThanOrEqual(width);
    }
    await page.getByRole("button", { name: /我的待办/ }).click();
    const row = page.getByRole("region", { name: "我的待办" }).locator(".notification__proof");
    await expect(row).toContainText("差额 +300.00");
    const layout = await row.evaluate(el => {
      const title = el.querySelector(".notification__title")!.getBoundingClientRect();
      const summary = el.querySelector(".notification__proof-summary")!.getBoundingClientRect();
      const time = el.querySelector(".notification__time")!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return { gap: summary.top - title.bottom, height: box.height, inside: box.left >= 0 && box.right <= innerWidth, time: time.height };
    });
    expect(layout.inside).toBe(true);
    expect(layout.time).toBeGreaterThan(0);
    expect(layout.gap).toBeGreaterThanOrEqual(0);
    expect(layout.gap).toBeLessThan(24);
    expect(layout.height).toBeLessThan(200);
    const todo = page.getByRole("region", { name: "我的待办" });
    if (width <= 640) await page.getByRole("button", { name: "查看全部消息" }).click();
    const inbox = page.getByRole("region", { name: "我的消息" });
    const overview = page.getByRole("heading", { name: "异常概览" });
    await expect(overview).toBeVisible();
    const bounds = await overview.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const next = el.nextElementSibling!.getBoundingClientRect();
      return { inside: rect.left >= 0 && rect.right <= innerWidth, gap: next.top - rect.bottom,
        font: parseFloat(getComputedStyle(el).fontSize) };
    });
    expect(bounds.inside).toBe(true);
    expect(bounds.gap).toBeGreaterThanOrEqual(0);
    expect(bounds.font).toBeCloseTo(13, 1);
    await expect(inbox.getByRole("tab", { name: /^库存/ })).toHaveCount(1);
    await expect(todo.getByRole("tab")).toHaveText(["全部 1", "合约 0", "资金 1"]);
    await todo.getByRole("tab", { name: /^合约/ }).click();
    await expect(row).toHaveCount(0);
    await todo.getByRole("tab", { name: /^资金/ }).click();
    await expect(row).toContainText("差额 +300.00");
    if (width <= 640) {
      await page.getByRole("button", { name: "收起消息" }).click();
      await page.getByRole("button", { name: "我的待办" }).click();
      await expect(row).toBeHidden();
    }
  }
});

test("PC 和 H5 待办直接办理、未读同步及展开偏好", { tag: "@mock-ui" }, async ({ page }) => {
  const row = { id: 402, title: "催收提醒", message: "跟进合约 FQ0002", notification_type: "INSTALLMENT_FOLLOWUP",
    entity_type: "installment_followup", entity_id: "2", contract_no: "FQ0002", created_at: "2026-12-01T09:00:00" };
  let read = false;
  await page.route("**/api/notifications/todo-counts*", r => r.fulfill({ json: { sale: 0, contract: 1, funds: 0 } }));
  await page.route("**/api/notifications/inbox?*", r => r.fulfill({ json: {
    items: [{ ...row, read_at: read ? row.created_at : null }], next_cursor: null,
  } }));
  await page.route("**/api/notifications/read", r => {
    read = true;
    return r.fulfill({ json: { read_ids: [402], read_at: row.created_at, next_read_id: null } });
  });
  for (const width of [1366, 390]) {
    read = false;
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, "workbench", ["notification.read", "installment.read", "installment.pay"]);
    const toggle = page.getByRole("button", { name: "我的待办" });
    await expect(toggle).toContainText("1");
    await expect(page.getByText(/有 1 项待办，其中 1 项需及时跟进/)).toBeVisible();
    await toggle.click();
    await page.getByRole("button", { name: "查看全部消息" }).click();
    const todo = page.getByRole("region", { name: "我的待办" });
    const quick = todo.getByRole("button", { name: "去跟进", exact: true });
    await expect(quick).toBeVisible();
    await page.reload();
    await expect(quick).toBeVisible();
    await expect(page.getByRole("button", { name: "收起消息" })).toBeVisible();
    const box = await quick.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    const inbox = page.getByRole("region", { name: "我的消息" });
    await expect(inbox.getByText("未读", { exact: true })).toBeVisible();
    await quick.click();
    await expect(inbox.getByText("已读", { exact: true })).toBeAttached();
    await expect(todo.getByText("已读", { exact: true })).toBeAttached();
    await expect(page.getByRole("dialog").first()).toBeVisible();
  }
});
