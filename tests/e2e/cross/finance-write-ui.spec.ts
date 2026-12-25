import { fundingAccount } from "../support/funding-account";
import { fillOrderAccount } from "../support/order-account";
import { uploadDeliveryProof } from "../support/delivery-proof";
import { chooseLedgerAction, openLedgerMenu } from "../support/order-ledger";
import { submitWithoutReceipt } from "../support/write-confirmation";
import { orderParticipant } from "../support/order-participant";
import { test, expect, type Locator } from "@playwright/test";
import { navItem } from "../support/api-stub";
import { selectParty } from "../support/party-selection";

/**
 * 资金 / 返点 / 分期 UI 主写路径端到端联测（真实浏览器 + 真实后端）。
 *
 * 与 business-write.spec.ts（request fixture 直连 API）互补：本文件验证
 * 「用户在前端页面真实点击 → 填表 → 提交 → 页面反馈」这条 UI 主干，提升联调保真度。
 * 写入走真实 E2E 库，断连场景在提交后丢弃浏览器回执（8124 独立库，启动时按需补充测试数据）。
 *
 * antd Select 交互范式（本仓库实测可靠，区别于 getByRole('option')）：
 *  - antd 把下拉渲染在 body 下的 portal（.ant-select-dropdown），选项 class 为
 *    .ant-select-item-option，文本在 .ant-select-item-option-content。
 *  - getByRole('option', { name: /xxx/ }) 在本仓库 antd 版本下对中文选项不稳定（选项已
 *    可见却定位超时）。改用 `.ant-select-dropdown:not(.ant-select-dropdown-hidden).last()
 *    .ant-select-item-option`（hasText 子串）精确点击「刚打开的那个」可见下拉里的目标项；
 *    并对长列表（虚拟滚动）循环滚到底直到目标项渲染可见。
 *  - 打开 Select：定位含 label 文本的 .ant-form-item 内的 .ant-select-selector 点击。
 *    antd Form.Item label 默认带冒号（"资金账户："），故 label 用子串匹配。
 *  - MoneyInput / Input：就是 antd Input，`dialog.getByLabel('xxx').fill()` 直填
 *    （getByLabel 对带冒号/必填星号的 label 做子串匹配）。
 *  - Modal：role=dialog；提交按钮用 `getByRole('button', { name })`。
 *  - 断言以 message 文案为主（比表格分页断言更稳）。
 *  - 每个用例挂 pageerror 断言，捕获「未崩溃但抛错」类隐患。
 */

const API_BASE = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
const ADMIN = { "X-Dev-User": "admin" };

/**
 * 按表单项的**标签**精确定位（而非 hasText 整项匹配），避免 help 文案含同名子串时
 * 误命中相邻字段。典型坑：核算属性 的 help 文案含业务名词子串——
 * 若用整项 hasText 会同时命中多个字段触发 strict violation；按 label 匹配只命中目标本身。
 */
function formItemByLabel(dialog: Locator, label: string): Locator {
  // 按表单项的**标签**精确定位（而非整项 hasText），避免 help 文案含同名子串时误命中相邻字段。
  // 例：核算属性 的 help 文案含业务名词子串，整项 hasText 会同时命中多项；
  // 仅匹配「label 文本」只命中目标本身。用 CSS :has() 单次选择器（廉价、点击稳定），
  // 不取 .filter({has})（嵌套 JS 查询在重载下反复求值，导致 .ant-select-selector 迟迟不 actionable）。
  return dialog.locator(`.ant-form-item:has(.ant-form-item-label:has-text(${JSON.stringify(label)}))`);
}

/** 按表单项标签定位其首个 input 并填入值（覆盖金额/比例/日期等受控输入）。
 *  比 getByLabel 更稳：直接走 form-item 容器 → input，不受 antd 冒号/后缀/多 Modal 影响。
 *  注：弹窗入场动画（transform: scale）或紧随下拉关闭的回流瞬间，受控 input 可能被量到 0 宽，
 *  常规 fill 会因「不可见」被拒；用 force 跳过可见性校验（值仍经 onChange 进入表单状态）。
 *  布局稳定后输入框宽度正常，故这是对瞬态时序的兜底，而非掩盖布局缺陷。 */
async function fillByLabel(dialog: Locator, label: string, value: string): Promise<void> {
  const control = formItemByLabel(dialog, label).locator("input").first();
  await control.fill(value, { force: true });
}

test.describe("资金/返点/分期 UI 主写路径", () => {
  test("押金客户搜索重新打开时等待本次结果", async ({ page }) => {
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "押金", exact: true }).click();
    await page.getByRole("button", { name: "新增占用" }).click();
    const dialog = page.getByRole("dialog", { name: "新增押金占用" });
    let reopened = false;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/customers/options?*", async route => {
      // 第一次打开期间的自动补读同样失败，重新打开后才返回新数据。
      if (!reopened) return route.fulfill({ status: 503, json: { detail: "客户搜索失败" } });
      await pending;
      await route.fulfill({ json: [{ id: 987, customer_no: "CUS0987", display_name: "本次客户" }] });
    });
    const customer = dialog.getByRole("combobox", { name: /客户/ });
    await customer.click();
    const unavailable = page.getByRole("alert").filter({ hasText: "后端服务未连接或启动异常" });
    await expect(unavailable).toBeVisible();
    await customer.press("Escape");
    await expect(customer).toHaveAttribute("aria-expanded", "false");
    reopened = true;
    await customer.click();
    await expect(unavailable).toHaveCount(0);
    await expect(page.getByText("正在搜索…")).toBeVisible();
    release();
    await expect(page.getByTitle("CUS0987 · 本次客户", { exact: true })).toBeVisible();
    await page.getByTitle("CUS0987 · 本次客户", { exact: true }).click();
  });

  test("资金中心·工作室收入登记、展示并删除误登记", { tag: "@core" }, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const incomeItem = `工作室收入测试-${Date.now()}`;
    expect((await request.post(`${API_BASE}/option-sets/STUDIO_INCOME_ITEM/items`, { headers: ADMIN, data: { label: incomeItem } })).status()).toBe(201);

    await page.goto("/");
    await navItem(page, "资金中心").click();
    await page.getByRole("tab", { name: "工作室运营" }).click();
    await page.getByRole("button", { name: "记一笔" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("投资款荷包", { exact: true })).toBeVisible();
    await dialog.locator(".ant-segmented-item").filter({ hasText: "收入" }).click();
    await dialog.getByRole("combobox", { name: /科目/ }).click();
    await page.getByTitle(incomeItem, { exact: true }).last().click();

    await dialog.getByRole("button", { name: "登记入账" }).click();
    const amountError = dialog.locator(".ant-form-item-has-error").filter({ has: page.getByLabel("金额") });
    await expect(amountError).toBeVisible();
    const labelOffset = await amountError.evaluate((item) => {
      const label = item.querySelector(".ant-form-item-label")!.getBoundingClientRect();
      const control = item.querySelector(".ant-form-item-control-input")!.getBoundingClientRect();
      return Math.abs(label.top + label.height / 2 - control.top - control.height / 2);
    });
    expect(labelOffset).toBeLessThanOrEqual(1);

    await dialog.getByLabel("金额").fill("10.00");
    const note = `E2E 工作室收入 ${Date.now()}`;
    await dialog.getByLabel("备注").fill(note);
    // 提示在回执确认后短暂出现，临时库核验完成时可能已经消失。
    const [flow] = await Promise.all([
      submitWithoutReceipt(page, "/api/cashflows", dialog.getByRole("button", { name: "登记入账" })),
      expect(page.getByText("收入已登记")).toBeVisible({ timeout: 10000 }),
    ]);
    expect(flow.ledger_type).toBe("STUDIO");
    expect(flow.direction).toBe("IN");

    await page.getByRole("tab", { name: "资金明细" }).click();
    await page.getByRole("button", { name: "全部" }).click();
    await page.getByRole("searchbox", { name: "流水搜索" }).fill(note);
    await page.getByRole("searchbox", { name: "流水搜索" }).press("Enter");
    await expect(page.getByRole("row").filter({ hasText: flow.flow_no })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: note })).toHaveCount(1);

    await page.getByRole("tab", { name: "工作室运营" }).click();
    const originalRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: new RegExp(`^${flow.flow_no}(?: 凭证)?$`) }) });
    await expect(originalRow).toBeVisible();
    await originalRow.getByRole("button", { name: "删除" }).click();
    const deleteDialog = page.getByRole("dialog", { name: "删除工作室收支" });
    await expect(deleteDialog).toContainText(flow.flow_no);
    await expect(deleteDialog).toContainText("10.00");
    const edit = await request.put(`${API_BASE}/cashflows/${flow.id}`, {
      headers: ADMIN,
      data: {
        pool_id: flow.pool_id, occurred_on: flow.occurred_on, direction: flow.direction,
        accounting_attribute: flow.accounting_attribute, category: flow.category, amount: "25.00", note,
      },
    });
    expect(edit.status(), await edit.text()).toBe(200);
    const deletePath = `/api/cashflows/${flow.id}`;
    const waitForDelete = () => page.waitForResponse(
      (r) => new URL(r.url()).pathname === deletePath && r.request().method() === "DELETE",
    );
    const conflict = waitForDelete();
    await deleteDialog.getByRole("button", { name: "确认删除" }).click();
    expect((await conflict).status()).toBe(409);
    await expect(deleteDialog).toHaveCount(0);
    await expect(originalRow).toContainText("25.00");

    await originalRow.getByRole("button", { name: "删除" }).click();
    await expect(deleteDialog).toContainText("25.00");
    let deleteStatus: number | undefined;
    await page.route((url) => url.pathname === deletePath, async (route) => {
      if (deleteStatus !== undefined || route.request().method() !== "DELETE") return route.fallback();
      deleteStatus = (await route.fetch()).status();
      await route.abort("timedout");
    });
    await deleteDialog.getByRole("button", { name: "确认删除" }).click();
    await expect(deleteDialog.getByRole("alert")).toBeVisible();
    expect(deleteStatus).toBe(204);

    const retry = waitForDelete();
    await deleteDialog.getByRole("button", { name: "确认删除" }).click();
    expect((await retry).status()).toBe(404);
    await expect(deleteDialog).toHaveCount(0);
    await expect(originalRow).toHaveCount(0);
    await page.getByRole("tab", { name: "资金明细" }).click();
    await expect(page.getByText("没有符合条件的资金流水，请调整筛选条件")).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: note })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("押金登记及部分释放逐笔保留流水和操作人", { tag: "@core" }, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const suffix = Date.now();
    const partyResponse = await request.post(`${API_BASE}/counterparties`, { headers: ADMIN, data: { display_name: `押金房东-${suffix}`, type: "PEER" } });
    expect(partyResponse.status()).toBe(201);
    const party = await partyResponse.json();
    const customerResponse = await request.post(`${API_BASE}/customers`, { headers: ADMIN, data: { display_name: `押金客户-${suffix}` } });
    expect(customerResponse.status()).toBe(201);
    const { customer } = await customerResponse.json();
    await page.goto("/");
    await navItem(page, "资金中心").click();
    await page.getByRole("tab", { name: "押金", exact: true }).click();
    await page.getByRole("button", { name: "新增占用" }).click();
    const depositDialog = page.getByRole("dialog", { name: "新增押金占用" });
    await depositDialog.getByRole("combobox", { name: /资金(池|账户)/ }).locator("xpath=ancestor::div[contains(@class,'ant-select-selector')]").click();
    await page.getByTitle("投资款荷包", { exact: true }).last().click();
    await depositDialog.getByRole("combobox", { name: "押金性质" }).locator("xpath=ancestor::div[contains(@class,'ant-select-selector')]").click();
    await page.getByTitle("工作室运营押金", { exact: true }).last().click();
    await depositDialog.getByLabel("占用金额").fill("37.00");
    const partySearch = depositDialog.getByRole("combobox", { name: /合作方/ });
    await partySearch.click();
    await partySearch.fill(party.counterparty_no);
    await page.getByRole("option").filter({ hasText: party.counterparty_no }).click();
    const customerSearch = depositDialog.getByRole("combobox", { name: /客户/ });
    await customerSearch.click();
    await customerSearch.fill(customer.customer_no);
    await page.getByRole("option").filter({ hasText: customer.customer_no }).click();
    await expect(depositDialog.getByLabel("来源订单编号")).toHaveCount(0);
    const deposit = await submitWithoutReceipt(page, "/api/deposits", depositDialog.getByRole("button", { name: "确认占用" }));
    expect(deposit).toMatchObject({ ledger_type: "STUDIO", counterparty_id: party.id, customer_id: customer.id, source_order_id: null });
    const hold = deposit.action_history.find((action: { action: string }) => action.action === "HOLD");
    expect(hold.operator_user_ids.length).toBeGreaterThan(0);

    const row = page.getByRole("row").filter({ hasText: hold.flow_no });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "释放" }).click();
    const releaseDialog = page.getByRole("dialog", { name: "押金释放" });
    await releaseDialog.getByLabel("释放金额").fill("12.00");
    const releasePath = `/api/deposits/${deposit.id}/returns`;
    // 核单也不可达时保留原草稿，人工重试必须沿用原键。
    await page.route("**" + releasePath + "/confirmation", route => route.abort("timedout"), { times: 1 });
    let lostResponse: { key: string | null; flowNo: string } | undefined;
    await page.route((url) => url.pathname === releasePath, async (route) => {
      if (lostResponse || route.request().method() !== "POST") return route.fallback();
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      const history = (await upstream.json()).action_history;
      lostResponse = {
        key: await route.request().headerValue("idempotency-key"),
        flowNo: history.find((action: { action: string }) => action.action === "RETURN").flow_no,
      };
      await route.abort("timedout");
    });
    await releaseDialog.getByRole("button", { name: "确认释放" }).click();
    await expect(releaseDialog.getByRole("alert")).toBeVisible();
    expect(lostResponse?.key).toMatch(/^[0-9a-f]{32}$/);
    const released = page.waitForResponse((r) => r.url().endsWith(`/deposits/${deposit.id}/returns`) && r.request().method() === "POST");
    await releaseDialog.getByRole("button", { name: "确认释放" }).click();
    const releaseResponse = await released;
    expect(releaseResponse.status()).toBe(200);
    const updated = await releaseResponse.json();
    expect(updated.returned_amount).toBe("12.00");
    expect(updated.remaining_amount).toBe("25.00");
    const release = updated.action_history.find((action: { action: string }) => action.action === "RETURN");
    expect(await releaseResponse.request().headerValue("idempotency-key")).toBe(lostResponse?.key);
    expect(release.flow_no).toBe(lostResponse?.flowNo);
    expect(release.operator_user_ids.length).toBeGreaterThan(0);
    await expect(row).toContainText(release.flow_no);

    const statusUrl = `${API_BASE}/pools/${deposit.pool_id}/status`;
    const disabled = await request.patch(statusUrl, { headers: ADMIN, data: { status: "DISABLED" } });
    expect(disabled.status()).toBe(200);
    try {
      await page.reload();
      await navItem(page, "资金中心").click();
      await page.getByRole("tab", { name: "押金", exact: true }).click();
      const historicalRow = page.getByRole("row").filter({ hasText: hold.flow_no });
      await expect(historicalRow).toBeVisible();
      await historicalRow.getByRole("button", { name: "释放" }).click();
      const historicalDialog = page.getByRole("dialog", { name: "押金释放" });
      await historicalDialog.getByLabel("释放金额").fill("5.00");
      const historicalRelease = page.waitForResponse((r) => r.url().endsWith(`/deposits/${deposit.id}/returns`) && r.request().method() === "POST");
      await historicalDialog.getByRole("button", { name: "确认释放" }).click();
      const response = await historicalRelease;
      expect(response.status()).toBe(200);
      const afterDisabled = await response.json();
      expect(afterDisabled.returned_amount).toBe("17.00");
      expect(afterDisabled.remaining_amount).toBe("20.00");
      await expect(historicalRow).toContainText("17.00");
    } finally {
      await request.patch(statusUrl, { headers: ADMIN, data: { status: "ACTIVE" } });
    }
    expect(errors).toEqual([]);
  });

  test("财务随押金新建合作方、引用同一档案并结清部分退回的押金", async ({ page, request, baseURL }) => {
    const suffix = Date.now();
    const poolName = `押金账户-${suffix}`;
    const partyName = `押金平台-${suffix}`;
    const customerName = `押金客户-${suffix}`;
    const partySource = `押金合作来源-${suffix}`;
    const customerSource = `押金客户来源-${suffix}`;
    expect((await request.post(`${API_BASE}/option-sets/SUPPLIER_SOURCE/items`, { headers: ADMIN, data: { label: partySource } })).status()).toBe(201);
    expect((await request.post(`${API_BASE}/option-sets/CUSTOMER_SOURCE/items`, { headers: ADMIN, data: { label: customerSource } })).status()).toBe(201);
    const username = `deposit_fin_${suffix}`;
    const poolResponse = await request.post(`${API_BASE}/pools`, { headers: ADMIN, data: { name: poolName } });
    expect(poolResponse.status()).toBe(201);
    const pool = await poolResponse.json();
    const userResponse = await request.post(`${API_BASE}/users`, { headers: ADMIN, data: {
      username, display_name: "押金验收财务", password: "initial-deposit-123", role: "FINANCE", pool_ids: [pool.id],
    } });
    expect(userResponse.status()).toBe(201);
    const login = await request.post(`${API_BASE}/auth/login`, { data: { username, password: "initial-deposit-123" } });
    expect(login.status()).toBe(200);
    const changed = await request.post(`${API_BASE}/auth/change-password`, {
      headers: { Authorization: `Bearer ${(await login.json()).access_token}` },
      data: { old_password: "initial-deposit-123", new_password: "changed-deposit-123" },
    });
    expect(changed.status()).toBe(200);
    const headers = { Authorization: `Bearer ${(await changed.json()).access_token}` };
    // E2E 前端采用开发态角色标识。实际 API 调用始终使用仅授权本账户的财务凭证。
    await page.addInitScript(() => localStorage.setItem("hj.dev-user", "finance"));
    await page.route((url) => url.origin === new URL(baseURL!).origin && url.pathname.startsWith("/api/"),
      (route) => route.continue({ headers: { ...route.request().headers(), ...headers } }));
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "押金", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新增押金占用" });
    async function openDeposit(amount: string) {
      await page.getByRole("button", { name: "新增占用" }).click();
      await dialog.getByRole("combobox", { name: /资金(池|账户)/ }).click();
      await page.getByTitle(poolName, { exact: true }).click();
      await dialog.getByLabel("占用金额").fill(amount);
      await expect(dialog.getByLabel("占用金额")).toHaveValue(amount);
    }
    async function submitDeposit() {
      const posted = page.waitForResponse((r) => r.url().endsWith("/api/deposits") && r.request().method() === "POST");
      await dialog.getByRole("button", { name: "确认占用" }).click();
      const response = await posted;
      expect(response.status(), await response.text()).toBe(201);
      await expect(dialog).toBeHidden();
      return response.json();
    }

    await openDeposit("1000.00");
    await dialog.getByRole("combobox", { name: /合作方/ }).click();
    await dialog.getByRole("combobox", { name: /合作方/ }).fill(partyName);
    await page.getByRole("button", { name: `新建合作方：${partyName}` }).click();
    await expect(dialog.getByLabel("合作方名称")).toHaveValue(partyName);
    await formItemByLabel(dialog, "合作方分类").locator(".ant-select-selector").click();
    await page.getByTitle("平台", { exact: true }).click({ timeout: 10000 });
    await formItemByLabel(dialog, "合作方来源").locator(".ant-select-selector").click();
    await page.getByTitle(partySource, { exact: true }).click({ timeout: 10000 });
    const customerSearch = dialog.getByRole("combobox", { name: /客户/ });
    await customerSearch.click();
    await customerSearch.fill(customerName);
    await page.getByRole("button", { name: `新建客户：${customerName}` }).click();
    await expect(dialog.getByLabel("客户名称")).toHaveValue(customerName);
    await formItemByLabel(dialog, "客户来源").locator(".ant-select-selector").click();
    await page.getByTitle(customerSource, { exact: true }).click();
    await expect(dialog.getByLabel("占用金额")).toHaveValue("1000.00");
    const first = await submitDeposit();
    expect(first).toMatchObject({ ledger_type: "BUSINESS", paid_amount: "1000.00", remaining_amount: "1000.00", status: "PAID" });
    expect(first.counterparty_no).toMatch(/^CP\d+$/);
    expect(first.customer_no).toMatch(/^CUS\d+$/);
    expect(first.customer_name).toBe(customerName);
    const hold = first.action_history.find((action: { action: string }) => action.action === "HOLD");
    const firstRow = page.getByRole("row").filter({ hasText: hold.flow_no });
    await expect(firstRow).toContainText(first.counterparty_no);

    await openDeposit("50.00");
    const search = dialog.getByRole("combobox", { name: /合作方/ });
    await search.click();
    await search.fill(partyName.slice(2, 6));
    await expect(page.getByRole("option").filter({ hasText: first.counterparty_no })).toBeVisible();
    await search.fill(first.counterparty_no);
    await page.getByRole("option").filter({ hasText: first.counterparty_no }).click();
    const second = await submitDeposit();
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ counterparty_id: first.counterparty_id, counterparty_no: first.counterparty_no });
    const archived = await request.get(`${API_BASE}/counterparties/page`, { headers, params: { keyword: partyName } });
    expect(archived.ok()).toBeTruthy();
    expect((await archived.json()).total).toBe(1);

    await firstRow.getByRole("button", { name: "释放" }).click();
    const release = page.getByRole("dialog", { name: "押金释放" });
    await release.getByLabel("释放金额").fill("800.00");
    await submitWithoutReceipt(page, `/api/deposits/${first.id}/returns`, release.getByRole("button", { name: "确认释放" }), 200, headers);
    await expect(firstRow).toContainText(/部分退[还回]/);
    await firstRow.getByRole("button", { name: "登记损失" }).click();
    const loss = page.getByRole("dialog", { name: "登记押金损失" });
    await loss.getByLabel("损失金额").fill("200.00");
    await loss.getByLabel("费用分类").fill("平台违约金");
    await loss.getByLabel("损失原因").fill("平台扣留剩余保证金");
    await submitWithoutReceipt(page, `/api/deposits/${first.id}/losses`, loss.getByRole("button", { name: "确认损失" }), 200, headers);
    await expect(firstRow).toContainText("已损失");
    await expect(firstRow.getByRole("button", { name: "释放" })).toBeDisabled();
    const ledger = await request.get(`${API_BASE}/deposits/page`, { headers });
    expect(ledger.ok()).toBeTruthy();
    const settled = (await ledger.json()).items.find((item: { id: number }) => item.id === first.id);
    expect(settled).toMatchObject({
      returned_amount: "800.00", lost_amount: "200.00", remaining_amount: "0.00", status: "LOST", available_actions: [],
    });
    expect(settled.action_history.map((item: { action: string; amount: string }) => [item.action, item.amount]))
      .toEqual([["HOLD", "1000.00"], ["RETURN", "800.00"], ["LOSS", "200.00"]]);
    const balances = await request.get(`${API_BASE}/pools/balances`, { headers });
    expect(balances.ok()).toBeTruthy();
    // 结清的第一笔净支出 200 元，第二笔仍占用 50 元。
    expect((await balances.json()).items).toEqual([expect.objectContaining({
      pool_id: pool.id, expense: "1050.00", income: "800.00", cash_balance: "-250.00", deposit_held: "50.00",
    })]);
  });

  test("手机押金登记可新建并通过修改名称重新搜索", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "押金", exact: true }).click();
    await page.getByRole("button", { name: "新增占用" }).click();
    const form = page.locator(".deposit-modal:visible");
    const search = form.getByRole("combobox", { name: /合作方/ });
    await search.fill("手机合作方");
    await page.getByRole("button", { name: "新建合作方：手机合作方" }).click();
    await expect(form.getByLabel("合作方名称")).toHaveValue("手机合作方");
    await expect(form.getByRole("combobox", { name: /合作方分类/ })).toBeVisible();
    await expect(form.getByRole("combobox", { name: /合作方来源/ })).toBeVisible();
    await form.getByLabel("合作方名称").press("End");
    await form.getByLabel("合作方名称").press("Backspace");
    await expect(form.getByRole("combobox", { name: /合作方/ })).toHaveValue("手机合作");
    await expect(form.getByRole("combobox", { name: /合作方/ })).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type("甲");
    await expect(form.getByRole("combobox", { name: /合作方/ })).toHaveValue("手机合作甲");
    await expect(form.getByLabel("合作方名称")).toHaveCount(0);
    await form.getByRole("combobox", { name: /合作方/ }).fill("重新输入合作方");
    await expect(page.getByRole("button", { name: "新建合作方：重新输入合作方" })).toBeVisible();
    const customer = form.getByRole("combobox", { name: /客户/ });
    await customer.fill("手机客户");
    await page.getByRole("button", { name: "新建客户：手机客户" }).click();
    await expect(form.getByLabel("客户名称")).toHaveValue("手机客户");
    await expect(form.getByRole("combobox", { name: /客户来源/ })).toBeVisible();
    await form.getByLabel("客户名称").fill("");
    await expect(form.getByRole("combobox", { name: /客户/ })).toBeVisible();
  });

  test("订单台账登记返点并生成收入流水", { tag: "@core" }, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // 买号返点关联 HS 订单；用唯一账号快照建单，避免依赖共享库存夹具。
    const order = await request.post(`${API_BASE}/orders`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { order_type: "HS", ...orderParticipant("HS"), account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-rebate-${Date.now()}`, game_type: "王者荣耀" }, trade_date: "2026-10-21", form_extra: { business_responsible_ids: [1] } },
    });
    expect(order.status(), await order.text()).toBe(201);
    const orderBody = (await order.json()) as { id: number; order_no: string };
    const orderNo = orderBody.order_no;
    const evt = await request.post(`${API_BASE}/orders/${orderBody.id}/events`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type: "BUY", pool_id: await fundingAccount(request, API_BASE), amount: "100.00", occurred_on: "2026-10-21" },
    });
    expect(evt.status()).toBe(201);

    await page.goto("/#/business/ledger");
    await page.getByLabel("搜索订单").fill(orderNo);
    await page.getByLabel("搜索订单").press("Enter");
    const orderRow = page.getByRole("row").filter({ hasText: orderNo }).first();
    await chooseLedgerAction(orderRow, "返点");
    const dialog = page.getByRole("dialog", { name: "登记返点" });
    await expect(dialog).toBeVisible();
    await fillByLabel(dialog, "返点金额", "10.00");
    const posted = page.waitForResponse((r) => r.url().endsWith("/rebates") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "确认登记" }).click();
    const response = await posted;
    expect(response.status()).toBe(201);
    expect((await response.json()).source_order_id).toBe(orderBody.id);
    await expect(page.getByText("返点已登记")).toBeVisible({ timeout: 10000 });
    expect(errors).toEqual([]);
  });

  test("业务中心·分期：登记收款", async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // 每次创建独立账号，保留测试凭证后仍可重复运行。
    const order = await request.post(`${API_BASE}/orders`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: {
        order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-10-21",
        account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-payment-${Date.now()}`, game_type: "王者荣耀" },
        form_extra: { business_responsible_ids: [1] },
      },
    });
    expect(order.status()).toBe(201);
    const orderId = (await order.json()).id as number;
    const buy = await request.post(`${API_BASE}/orders/${orderId}/events`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type: "BUY", pool_id: await fundingAccount(request, API_BASE), amount: "1200.00", occurred_on: "2026-10-21" },
    });
    expect(buy.status()).toBe(201);
    const inst = await request.post(`${API_BASE}/installments/stock-sale`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: {
        order_id: orderId,
        contract_type: "STOCK_SALE",
        principal: "1200.00",
        down_payment: "0.00",
        periods: 3,
        per_period: "400.00",
        first_due_on: "2026-10-21",
        paid_on: "2026-10-21",
      },
    });
    expect(inst.status()).toBe(201);
    const instNo = (await inst.json()).inst_no as string;

    await page.goto("/");
    await navItem(page, "业务中心").click();
    await page.getByRole("tab", { name: "分期与回款", exact: true }).click();
    // 分期面板只剩「分期出售」Tab（代分期已下线），STOCK_SALE 合约直接在默认 Tab 内渲染。

    const row = page.locator(".ant-table-row", { hasText: instNo }).first();
    await expect(row).toBeVisible({ timeout: 10000 });
    await row.getByRole("button", { name: "登记收款" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("本次实收").fill("400.00");
    const paid = page.waitForResponse((response) => /\/installments\/\d+\/payments$/.test(response.url()) && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "确认收款" }).click();
    const response = await paid;
    expect(response.status()).toBe(200);
    const payment = (await response.json()).installment.operation_operators.find(
      (operation: { operation_key: string }) => operation.operation_key.startsWith("PAY:"),
    );
    expect(payment.period_no).toBe(1);
    expect(payment.flow_no).toBeTruthy();
    await expect(page.getByText("收款已登记")).toBeVisible({ timeout: 10000 });
    await row.locator(".ant-table-row-expand-icon").click();
    const receipt = page.getByRole("table", { name: "动作明细" }).getByRole("row").filter({ hasText: payment.flow_no });
    for (const value of ["收款", "第1期", "收入", "400.00"]) await expect(receipt).toContainText(value);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: instNo, exact: true }).click();
    const dialogDetails = page.getByRole("dialog", { name: "合约详情" });
    await expect(dialogDetails.getByRole("table", { name: "动作明细" })).toBeVisible();
    await expect(receipt).toContainText("400.00");
    await expect(receipt).toContainText("收入");
    expect(errors).toEqual([]);
  });
});

test("回收分期部分收款后退款回库，再售按实际流水核算", { tag: "@core" }, async ({ page, request }) => {
  page.setDefaultTimeout(10000);
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const gameAccount = `recovery-cancel-${suffix}`;
  const game = `回收分期-${suffix}`;
  const buyer = `分期买家-${suffix}`;
  const beforeMonthly = await (await request.get(`${base}/reports/monthly-pnl`, { headers })).json();
  const beforeDataCenter = await (await request.get(`${base}/reports/data-center`, { headers })).json();
  const money = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pools = await (await request.get(`${base}/pools`, { headers })).json() as Array<{ id: number; name: string }>;
  const downPaymentPool = pools.find(pool => pool.name === "投资款荷包");
  const paymentPool = pools.find(pool => pool.name === "利润荷包");
  expect(downPaymentPool).toBeTruthy();
  expect(paymentPool).toBeTruthy();
  expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  const buyerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: buyer } });
  expect(buyerResponse.status()).toBe(201);
  const sellerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: `回收客户-${suffix}` } });
  expect(sellerResponse.status()).toBe(201);
  await page.goto("/");
  await page.getByText("自营·回收").first().click();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, gameAccount);
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await create.getByLabel("有无二次").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("无", { exact: true }).click();
  await selectParty(page, request, create, "customer", `回收客户-${suffix}`);
  await create.locator("#recovery_price").fill("100");
  await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await create.getByRole("button", { name: "创建订单" }).click();
  const orderResponse = await created;
  expect(orderResponse.status()).toBe(201);
  const order = await orderResponse.json();

  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  const stock = page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) });
  await stock.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出回收账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  await expect(sale.locator(".fund-proof-heading")).toHaveCount(0);
  await sale.getByLabel("首付金额").fill("50");
  await expect(sale.locator(".fund-proof-heading strong")).toHaveText("支付凭证");
  await expect(sale.getByLabel("资金账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]")).toContainText("投资款荷包");
  await sale.getByLabel("分期期数").fill("1");
  await sale.getByLabel("每期金额").fill("150");
  const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  const saleResponse = await sold;
  expect(saleResponse.status()).toBe(201);
  const installment = await saleResponse.json();
  await page.goto("/#/business/collections");
  const row = page.getByRole("row").filter({ hasText: installment.inst_no });
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.locator(".contract-menu:visible").getByRole("button", { name: "换绑交付" })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  await row.getByRole("button", { name: "登记收款" }).click();
  const payment = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
  let paymentRequests = 0;
  page.on("request", r => { if (r.url().endsWith(`/installments/${installment.id}/payments`) && r.method() === "POST") paymentRequests += 1; });
  await payment.getByLabel("本次实收").fill("0.00");
  await payment.getByRole("button", { name: "确认收款" }).click();
  await expect(payment.getByText("本次实收必须大于 0").first()).toBeVisible();
  expect(paymentRequests).toBe(0);
  await payment.getByLabel("本次实收").fill("50");
  await payment.locator('.ant-form-item:has(.ant-form-item-label:has-text("本次收款账户")) .ant-select-selector').click();
  await page.getByTitle("利润荷包", { exact: true }).last().click();
  const paid = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
  await payment.getByRole("button", { name: "确认收款" }).click();
  expect((await paid).status()).toBe(200);
  await expect(payment).toBeHidden();
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.locator(".contract-menu:visible").getByRole("button", { name: "换绑交付" })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const beforeCancel = page.getByRole("row").filter({ hasText: order.order_no }).first();
  const beforeMenu = await openLedgerMenu(beforeCancel);
  await expect(beforeMenu.getByRole("menuitem", { name: "分润配置" })).toBeDisabled();
  await beforeMenu.getByRole("menuitem", { name: "终止分期", exact: true }).click();
  const cancel = page.getByRole("dialog", { name: `取消 · ${installment.inst_no}` });
  await cancel.getByRole("button", { name: "确认取消" }).click();
  await expect(cancel.getByText(/请填写实际退款金额|请输入实际退款金额/).first()).toBeVisible();
  await cancel.getByLabel("实际退款金额").fill("50");
  await cancel.getByRole("button", { name: "确认取消" }).click();
  await expect(cancel.locator(".ant-form-item-explain-error").filter({ hasText: "请选择退款账户" }).first()).toBeVisible();
  await cancel.getByLabel("退款账户").click();
  await page.getByTitle("利润荷包", { exact: true }).last().click();
  await expect(cancel.getByTitle("利润荷包", { exact: true })).toBeVisible();
  await cancel.locator(".fund-proof-upload input[type=file]").setInputFiles({
    name: "分期退款.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  });
  await cancel.getByLabel("取消原因").fill("客户申请退款回库");
  await expect(cancel.getByLabel("取消原因")).toHaveValue("客户申请退款回库");
  const cancelled = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/order-cancel`) && r.request().method() === "POST");
  await cancel.getByRole("button", { name: "确认取消" }).click();
  const cancelResponse = await cancelled;
  expect(cancelResponse.status()).toBe(200);
  expect(cancelResponse.request().postDataJSON().proof_images).toHaveLength(1);
  expect(Number((await cancelResponse.json()).refund_amount)).toBe(50);
  await expect(cancel).toBeHidden();
  const afterMenu = await openLedgerMenu(beforeCancel);
  await expect(afterMenu.getByRole("menuitem", { name: "分润配置" })).toBeDisabled();
  const cancelledFlows = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  const paymentAndRefunds = cancelledFlows.items
    .filter((flow: { category: string }) => ["INSTALLMENT_PAYMENT", "REFUND"].includes(flow.category))
    .map((flow: { direction: string; pool_id: number; amount: string }) => `${flow.direction}:${flow.pool_id}:${flow.amount}`)
    .sort();
  expect(paymentAndRefunds).toEqual([
    `IN:${downPaymentPool!.id}:50.00`, `IN:${paymentPool!.id}:50.00`,
    `OUT:${paymentPool!.id}:50.00`,
  ].sort());
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await expect(stock).toBeVisible();
  // 回库时支出 100 + 退款 50，减去首付与实收各 50。
  await expect(stock.getByRole("cell", { name: "50.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: order.order_no })).toHaveCount(0);

  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await stock.getByRole("button", { name: "售出" }).click();
  const resale = page.getByRole("dialog", { name: "售出回收账号" });
  await selectParty(page, request, resale, "customer", buyer);
  await resale.getByLabel("售出金额").fill("250");
  const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
  await resale.getByRole("button", { name: "确认售出" }).click();
  expect((await resold).status()).toBe(201);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const flows = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(flows).toHaveCount(5);
  await expect(flows.getByRole("cell", { name: "50.00", exact: true })).toHaveCount(3);
  for (const name of ["投资款荷包", "利润荷包"]) {
    const poolFlows = flows.filter({ hasText: name }).filter({ has: page.getByRole("cell", { name: "50.00", exact: true }) });
    await expect(poolFlows).toHaveCount(name === "利润荷包" ? 2 : 1);
    await expect(poolFlows.filter({ has: page.getByRole("cell", { name: "收入", exact: true }) })).toHaveCount(1);
    await expect(poolFlows.filter({ has: page.getByRole("cell", { name: "支出", exact: true }) })).toHaveCount(name === "利润荷包" ? 1 : 0);
  }
  await expect(flows.getByRole("cell", { name: "250.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  const report = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(report.getByRole("cell", { name: "350.00", exact: true })).toBeVisible();
  await expect(report.getByRole("cell", { name: "150.00", exact: true })).toBeVisible();
  await expect(report.getByRole("cell", { name: "200.00", exact: true })).toBeVisible();

  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const ledger = page.getByRole("row").filter({ hasText: order.order_no }).first();
  await ledger.getByRole("button", { name: "分润配置" }).click();
  const allocation = page.getByRole("dialog", { name: `分润 · ${order.order_no}` });
  const viewResponse = await request.get(`${base}/orders/${order.id}/profit-allocations`, { headers });
  expect(viewResponse.status()).toBe(200);
  const allocationView = await viewResponse.json();
  expect(allocationView.allocation_allowed).toBe(true);
  expect(Number(allocationView.order_profit)).toBe(200);
  const companyRate = Number(allocationView.company_rate);
  await allocation.getByLabel("比例").nth(0).fill((100 - companyRate).toFixed(2));
  await expect(allocation.getByLabel("金额").nth(0)).toHaveValue((200 * (100 - companyRate) / 100).toFixed(2));
  const allocationSaved = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/profit-allocations`) && r.request().method() === "PUT");
  await allocation.locator(".ant-modal-footer .ant-btn-primary").click();
  expect((await allocationSaved).status()).toBe(200);
  await expect(allocation).toBeHidden();

  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "人员业绩" }).click();
  await page.getByRole("tab", { name: "分润对账" }).click();
  await page.getByText("全员分润", { exact: true }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const commission = page.getByRole("row").filter({ hasText: order.order_no }).first();
  await expect(commission).toContainText("200.00");
  await page.getByRole("tab", { name: "经营总览" }).click();
  await page.getByRole("tab", { name: "经营损益" }).click();
  const month = String(allocationView.sale_date).slice(0, 7);
  const monthly = page.getByRole("row").filter({ hasText: month }).first();
  const previousMonth = beforeMonthly.items.find((item: { month: string }) => item.month === month);
  await expect(monthly).toContainText(money(Number(previousMonth?.sales_income ?? 0) + 350));
  await expect(monthly).toContainText(money(Number(previousMonth?.cost ?? 0) + 150));
  await expect(monthly).toContainText(money(Number(previousMonth?.net_profit ?? 0) + 200));
  await page.getByRole("tab", { name: "经营概况" }).click();
  const soldCost = page.getByText("售出成本", { exact: true }).locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ui-stat ')][1]");
  await expect(soldCost).toContainText(money(Number(beforeDataCenter.sold_cost) + 100));
  const saleProfit = page.getByText("订单利润", { exact: true }).locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ui-stat ')][1]");
  await expect(saleProfit).toContainText(money(Number(beforeDataCenter.account_sale_profit) + 200));
});

test("资金收支在 PC 与 H5 分别保护明细和登记草稿，明细保存不新增流水", async ({ page, request }, info) => {
  const account = "收支草稿-" + crypto.randomUUID().slice(0, 8);
  const pool_id = await fundingAccount(request, API_BASE);
  const day = "2026-11-01";
  const post = async (path: string, data: object) => {
    const result = await request.post(API_BASE + path, {
      data, headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    });
    expect(result.ok(), await result.text()).toBeTruthy();
    return result.json();
  };
  const order = await post("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: day, form_extra: { business_responsible_ids: [1] },
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: account, game_type: "王者荣耀" },
  });
  await post(`/orders/${order.id}/events`, { event_type: "BUY", pool_id, occurred_on: day, amount: "100", operator_user_ids: [1] });
  await post(`/orders/${order.id}/cashflows`, {
    pool_id, occurred_on: day, direction: "OUT", category: "OTHER", amount: "9.80", note: "手续费", operator_user_ids: [1],
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    if (width === 390) {
      await page.getByRole("button", { name: new RegExp(order.order_no) }).first().click();
      await page.locator(".inventory-h5-detail").getByRole("button", { name: "操作", exact: true }).click();
      await page.getByRole("menuitem", { name: "资金收支" }).click();
    } else {
      await page.getByRole("row").filter({ hasText: account }).first().getByRole("button", { name: "资金收支" }).click();
    }
    const dialog = page.getByRole("dialog", { name: /资金收支/ });
    const table = dialog.getByRole("table", { name: "资金明细表" });
    const close = dialog.locator(".ant-modal-close");
    const confirm = page.getByRole("dialog", { name: "放弃未保存的修改？" });
    const amount = width === 390 ? "15.00" : "12.00";
    await table.getByRole("button", { name: "编辑" }).click();
    await expect.poll(async () => {
      const save = await table.getByRole("button", { name: "保存", exact: true }).boundingBox();
      const cancel = await table.getByRole("button", { name: "取消", exact: true }).boundingBox();
      return !!save && !!cancel && Math.abs(save.y - cancel.y) <= 2 && save.x + save.width <= cancel.x;
    }, { message: "明细编辑的保存和取消应并排显示" }).toBe(true);
    await table.getByLabel("编辑金额").fill(amount);
    const register = dialog.locator(width === 390 ? ".h5-form-submit" : ".registration-actions .ant-btn-primary");
    await expect(register).toBeDisabled();
    await close.click();
    await confirm.getByRole("button", { name: "继续编辑" }).click();
    await expect(table.getByLabel("编辑金额")).toHaveValue(amount);
    const draft = dialog.getByLabel("金额", { exact: true });
    await draft.fill("37.00");
    await table.getByRole("button", { name: "保存", exact: true }).click();
    await expect(table.getByText(`¥${amount}`, { exact: true })).toBeVisible();
    await expect(draft).toHaveValue("37.00");
    await page.screenshot({ path: info.outputPath((width === 390 ? "H5" : "PC") + "资金收支.png"), animations: "disabled" });
    await close.click();
    await confirm.getByRole("button", { name: "放弃修改" }).click();
    await expect(dialog).toBeHidden();
    const details = await request.get(`${API_BASE}/orders/${order.id}/cashflow-details?scope=manual&include_summary=true`, { headers: ADMIN });
    expect((await details.json()).items).toMatchObject([{ amount, note: "手续费" }]);
  }
  // 测试单退出库存，后续用例读取的在途成本不包含本单。
  await post(`/orders/${order.id}/events`, { event_type: "SELL", pool_id, occurred_on: day, amount: "115", operator_user_ids: [1] });
});

test("回收入库登记买号返点后售出，在途成本与利润按流水核算", { tag: "@core" }, async ({ page, request }) => {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const account = `hs-inbound-rebate-${suffix}`;
  const game = `回收返点-${suffix}`;
  const buyer = `返点买家-${suffix}`;
  expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  const buyerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: buyer } });
  expect(buyerResponse.status()).toBe(201);
  const sellerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: `回收上家-${suffix}` } });
  expect(sellerResponse.status()).toBe(201);
  await page.goto("/");
  await page.getByText("自营·回收").first().click();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, account);
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await create.getByLabel("有无二次").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("无", { exact: true }).click();
  await selectParty(page, request, create, "customer", `回收上家-${suffix}`);
  await create.locator("#recovery_price").fill("100");
  await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  const order = await submitWithoutReceipt(page, "/api/orders", create.getByRole("button", { name: "创建订单" }));
  await expect(create).toBeHidden();
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
  const row = page.getByRole("row").filter({ has: page.getByText(account, { exact: true }) });
  await expect(row).toBeVisible();
  const transit = page.getByText("在途成本", { exact: true }).locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ui-stat ')][1]");
  await expect(transit).toContainText("100.00");
  await row.getByRole("button", { name: "返点", exact: true }).click();
  const rebate = page.getByRole("dialog", { name: "登记返点" });
  await expect(rebate.getByLabel(/^买号返点/)).toBeChecked();
  await rebate.getByLabel("返点金额").fill("-1");
  await rebate.getByRole("button", { name: "确认登记" }).click();
  await expect(rebate.getByText("返点金额不能为负数")).toBeVisible();
  const before = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(before.items).toHaveLength(1);
  await rebate.getByLabel("返点金额").fill("20");
  const registered = await submitWithoutReceipt(page, "/api/rebates", rebate.getByRole("button", { name: "确认登记" }));
  expect(registered.rebate_type).toBe("BUY");
  await expect(rebate).toBeHidden();
  await expect(transit).toContainText("80.00");
  await row.getByRole("button", { name: "资金收支", exact: true }).click();
  const expense = page.getByRole("dialog", { name: /资金收支/ });
  await expense.getByLabel("金额", { exact: true }).fill("30");
  await expense.getByPlaceholder("请输入收支备注").fill("账号作图支出");
  await expense.locator('.ant-form-item:has(.ant-form-item-label:has-text("资金账户")) .ant-select-selector').click();
  await page.getByTitle("投资款荷包", { exact: true }).last().click();
  await submitWithoutReceipt(page, `/api/orders/${order.id}/cashflows`, expense.getByRole("button", { name: "保存", exact: true }));
  await expect(expense).toBeHidden();
  await expect(transit).toContainText("110.00");
  await row.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出回收账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  const sold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  expect((await sold).status()).toBe(201);
  await expect(row).toHaveCount(0);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const flows = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(flows).toHaveCount(4);
  for (const amount of ["20.00", "30.00", "100.00", "200.00"]) await expect(flows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const profit = page.getByRole("row").filter({ hasText: order.order_no });
  for (const amount of ["20.00", "90.00", "130.00", "220.00"]) await expect(profit.getByRole("cell", { name: amount, exact: true })).toBeVisible();
});

test("提号分期逾期回收后重新售出，回收估值不生成现金流水", async ({ page, request }) => {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const account = `pickup-recover-${suffix}`;
  const game = `提号回收-${suffix}`;
  const buyer = `分期买家-${suffix}`;
  expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  const buyerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: buyer } });
  expect(buyerResponse.status()).toBe(201);
  const supplierResponse = await request.post(`${base}/counterparties`, { headers, data: { type: "PEER", display_name: `供货方-${suffix}`, source: "E2E" } });
  expect(supplierResponse.status()).toBe(201);
  const supplierRecord = await supplierResponse.json();
  await page.goto("/");
  await page.getByRole("button", { name: /^提号/ }).click();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, account);
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await create.locator("#th_purchase_amount").fill("100");
  await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  await create.locator("#counterparty_id").click();
  await create.locator("#counterparty_id").fill(supplierRecord.counterparty_no);
  const supplierLoaded = page.waitForResponse((response) => response.url().endsWith(`/counterparties/${supplierRecord.id}`) && response.request().method() === "GET");
  await page.getByTitle(`${supplierRecord.counterparty_no} · 供货方-${suffix}`, { exact: true }).click();
  expect((await supplierLoaded).status()).toBe(200);
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await create.getByRole("button", { name: "创建订单" }).click();
  const createResponse = await created;
  expect(createResponse.status()).toBe(201);
  const original = await createResponse.json();
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
  const stock = page.getByRole("row").filter({ has: page.getByText(account, { exact: true }) });
  await stock.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出提号账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  await sale.getByLabel("首付金额").fill("50");
  await sale.getByLabel("分期期数").fill("1");
  await sale.getByLabel("每期金额").fill("150");
  await sale.getByLabel("第 1 期到期日").fill("2020-01-01");
  await sale.getByLabel("第 1 期到期日").press("Tab");
  const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  const soldResponse = await sold;
  expect(soldResponse.status()).toBe(201);
  const installment = await soldResponse.json();

  await page.goto("/#/business/collections");
  const row = page.getByRole("row").filter({ hasText: installment.inst_no });
  // 合约按到期日实时展示逾期，手动标记前即可登记回收。
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("button", { name: "登记回收" })).toBeEnabled();
  await row.getByRole("button", { name: "更多" }).click();
  const overdue = page.waitForResponse(r => r.url().includes("/installments/mark-overdue") && r.request().method() === "POST");
  await page.getByRole("button", { name: "标记逾期" }).click();
  expect((await overdue).status()).toBe(200);
  await row.getByRole("button", { name: "更多" }).click();
  await page.getByRole("button", { name: "登记违约" }).click();
  const defaultDialog = page.getByRole("dialog", { name: `登记违约 · ${installment.inst_no}` });
  await expect(defaultDialog.getByText("违约期间可继续收款或登记回收。追偿收齐并确认结清后，可办理换绑交付。")).toBeVisible();
  await defaultDialog.getByLabel("违约原因").fill("客户逾期未付款");
  const marked = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/default`) && r.request().method() === "POST");
  await defaultDialog.getByRole("button", { name: "确认登记违约" }).click();
  expect((await marked).status()).toBe(200);
  await expect(defaultDialog).toBeHidden();
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.locator(".contract-menu:visible").getByRole("button", { name: "换绑交付" })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  await row.getByRole("button", { name: "登记收款" }).click();
  const defaultPayment = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
  await defaultPayment.getByLabel("本次实收").fill("40");
  const paidAfterDefault = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
  await defaultPayment.getByRole("button", { name: "确认收款" }).click();
  const defaultPaymentResponse = await paidAfterDefault;
  expect(defaultPaymentResponse.status()).toBe(200);
  const defaultPaymentResult = await defaultPaymentResponse.json();
  expect(defaultPaymentResult.installment.status).toBe("DEFAULTED");
  expect(Number(defaultPaymentResult.installment.paid_amount)).toBe(90);
  expect(Number(defaultPaymentResult.installment.remaining_receivable)).toBe(110);
  await expect(defaultPayment).toBeHidden();
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.locator(".contract-menu:visible").getByRole("button", { name: "换绑交付" })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  await row.getByRole("button", { name: "更多" }).click();
  await page.getByRole("button", { name: "登记回收" }).click();
  const recovery = page.getByRole("dialog", { name: `逾期回收 · ${installment.inst_no}` });
  await expect(recovery.getByText("回收成本为账号估值，不产生现金流水。确认后原合约结案，生成新库存订单；回收估值不抵减坏账。")).toBeVisible();
  const flowsBeforeRecovery = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: original.id } })).json();
  await recovery.getByLabel("回收成本").fill("-1");
  await recovery.getByLabel("回收说明").fill("账号按估值回收");
  await recovery.getByRole("button", { name: "确认回收" }).click();
  await expect(recovery.getByText("请输入非负金额，最多两位小数")).toBeVisible();
  const dispositions = await (await request.get(`${base}/installments/${installment.id}/dispositions`, { headers })).json();
  expect(dispositions).toHaveLength(0);
  const flowsAfterRejection = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: original.id } })).json();
  expect(flowsAfterRejection.items).toEqual(flowsBeforeRecovery.items);
  await recovery.getByLabel("回收成本").fill("80");
  const recovered = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/recover`) && r.request().method() === "POST");
  await recovery.getByRole("button", { name: "确认回收" }).click();
  const recoverResponse = await recovered;
  expect(recoverResponse.status()).toBe(200);
  const disposition = await recoverResponse.json();
  expect(disposition.related_order_id).not.toBe(original.id);
  const recoverRequest = recoverResponse.request();
  const replay = await request.post(`${base}/installments/${installment.id}/recover`, {
    headers: { ...headers, "Idempotency-Key": recoverRequest.headers()["idempotency-key"] },
    data: recoverRequest.postDataJSON(),
  });
  expect(replay.status()).toBe(200);
  expect(await replay.json()).toEqual(disposition);
  expect(await (await request.get(`${base}/installments/${installment.id}/dispositions`, { headers })).json()).toHaveLength(1);
  await expect(row.getByRole("cell", { name: "110.00", exact: true })).toBeVisible();
  const contracts = await (await request.get(`${base}/installments`, { headers })).json();
  const closed = contracts.items.find((item: { id: number }) => item.id === installment.id);
  expect(closed.status).toBe("CLOSED");
  expect(Number(closed.bad_debt_amount)).toBe(110);
  expect(Number(closed.remaining_receivable)).toBe(0);
  const newOrder = await (await request.get(`${base}/orders/${disposition.related_order_id}`, { headers })).json();
  expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: newOrder.id } })).json()).items).toHaveLength(0);
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
  await expect(stock).toBeVisible();
  // 回收估值计入利润核算，新库存订单尚无现金支出。
  await expect(stock.getByRole("cell", { name: "0.00", exact: true })).toBeVisible();
  await stock.getByRole("button", { name: "售出" }).click();
  const resale = page.getByRole("dialog", { name: "售出提号账号" });
  await selectParty(page, request, resale, "customer", buyer);
  await resale.getByLabel("售出金额").fill("150");
  const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${newOrder.id}/stock-sale`) && r.request().method() === "POST");
  await resale.getByRole("button", { name: "确认售出" }).click();
  expect((await resold).status()).toBe(201);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(original.order_no);
  await search.press("Enter");
  const originalFlows = page.getByRole("row").filter({ hasText: original.order_no });
  await expect(originalFlows).toHaveCount(3);
  await expect(originalFlows.getByRole("cell", { name: "40.00", exact: true })).toBeVisible();
  await expect(originalFlows.getByRole("cell", { name: "50.00", exact: true })).toBeVisible();
  await expect(originalFlows.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
  await search.fill(newOrder.order_no);
  await search.press("Enter");
  const resaleFlows = page.getByRole("row").filter({ hasText: newOrder.order_no });
  await expect(resaleFlows).toHaveCount(1);
  await expect(resaleFlows.getByRole("cell", { name: "150.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  const originalReport = page.getByRole("row").filter({ hasText: original.order_no });
  for (const amount of ["170.00", "100.00", "70.00"]) await expect(originalReport.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  const resaleReport = page.getByRole("row").filter({ hasText: newOrder.order_no });
  for (const amount of ["150.00", "80.00", "70.00"]) await expect(resaleReport.getByRole("cell", { name: amount, exact: true })).toBeVisible();
});

test("提号分期逾期展期后收款交付，资金和利润按实收核算", { tag: "@core" }, async ({ page, request }) => {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const account = `pickup-extend-${suffix}`;
  const game = `提号展期-${suffix}`;
  const buyer = `展期买家-${suffix}`;
  expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  const buyerResponse = await request.post(`${base}/customers`, { headers, data: { display_name: buyer } });
  expect(buyerResponse.status()).toBe(201);
  const supplierResponse = await request.post(`${base}/counterparties`, { headers, data: { type: "PEER", display_name: `展期供货方-${suffix}`, source: "E2E" } });
  expect(supplierResponse.status()).toBe(201);
  const supplierRecord = await supplierResponse.json();
  await page.goto("/");
  await page.getByRole("button", { name: /^提号/ }).click();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, account);
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await create.locator("#th_purchase_amount").fill("100");
  await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  await create.locator("#counterparty_id").click();
  await create.locator("#counterparty_id").fill(supplierRecord.counterparty_no);
  const supplierLoaded = page.waitForResponse((response) => response.url().endsWith(`/counterparties/${supplierRecord.id}`) && response.request().method() === "GET");
  await page.getByTitle(`${supplierRecord.counterparty_no} · 展期供货方-${suffix}`, { exact: true }).click();
  expect((await supplierLoaded).status()).toBe(200);
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await create.getByRole("button", { name: "创建订单" }).click();
  const createResponse = await created;
  expect(createResponse.status()).toBe(201);
  const order = await createResponse.json();
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
  const stock = page.getByRole("row").filter({ has: page.getByText(account, { exact: true }) });
  await stock.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出提号账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  await sale.getByLabel("首付金额").fill("50");
  await sale.getByLabel("分期期数").fill("1");
  await sale.getByLabel("每期金额").fill("150");
  await sale.getByLabel("第 1 期到期日").fill("2020-01-01");
  await sale.getByLabel("第 1 期到期日").press("Tab");
  const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  const saleResponse = await sold;
  expect(saleResponse.status()).toBe(201);
  const installment = await saleResponse.json();
  await page.goto("/#/business/collections");
  const row = page.locator(".ant-table-row").filter({ hasText: installment.inst_no });
  const overdue = page.waitForResponse(r => r.url().includes("/installments/mark-overdue") && r.request().method() === "POST");
  await page.getByRole("button", { name: "标记逾期" }).click();
  expect((await overdue).status()).toBe(200);
  await expect(row).toContainText("逾期");
  await row.locator(".ant-table-row-expand-icon").click();
  const period = page.locator(".ant-table-expanded-row tr.ant-table-row").filter({ has: page.getByText("第 1 期", { exact: true }) });
  await period.getByRole("button", { name: "展期" }).click();
  const extend = page.getByRole("dialog", { name: "期次展期 · 第 1 期" });
  await extend.getByLabel("展期原因").fill("客户申请调整还款日");
  await extend.getByLabel("新到期日").fill("2020-01-01");
  await extend.getByLabel("新到期日").press("Tab");
  const rejected = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/schedules/1/extend`) && r.request().method() === "POST");
  await extend.getByRole("button", { name: "确认展期" }).click();
  expect((await rejected).status()).toBe(422);
  await expect(extend.getByText("展期后的到期日必须晚于原到期日")).toBeVisible();
  const schedules = await (await request.get(`${base}/installments/${installment.id}/schedules`, { headers })).json();
  const unchanged = schedules.find((schedule: { period_no: number }) => schedule.period_no === 1);
  expect(unchanged.due_on).toBe("2020-01-01");
  expect(unchanged.status).toBe("OVERDUE");
  const before = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(before.items).toHaveLength(2);
  await extend.getByLabel("新到期日").fill("2099-01-01");
  await extend.getByLabel("新到期日").press("Tab");
  const extended = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/schedules/1/extend`) && r.request().method() === "POST");
  await extend.getByRole("button", { name: "确认展期" }).click();
  const extension = await extended;
  expect(extension.status()).toBe(200);
  const extensionResult = await extension.json();
  expect(extensionResult.due_on).toBe("2099-01-01");
  const extensionRequest = extension.request();
  const replay = await request.post(`${base}/installments/${installment.id}/schedules/1/extend`, {
    headers: { ...headers, "Idempotency-Key": extensionRequest.headers()["idempotency-key"] },
    data: extensionRequest.postDataJSON(),
  });
  expect(replay.status()).toBe(200);
  expect(await replay.json()).toEqual(extensionResult);
  await expect(extend).toBeHidden();
  await expect(row).toContainText("还款中");
  const after = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(after.items).toEqual(before.items);
  await row.getByRole("button", { name: "登记收款" }).click();
  const pay = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
  await pay.getByLabel("本次实收").fill("150");
  const paid = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
  await pay.getByRole("button", { name: "确认收款" }).click();
  const payment = await paid;
  expect(payment.status()).toBe(200);
  expect((await payment.json()).installment.status).toBe("SETTLED");
  await row.getByRole("button", { name: "换绑交付" }).click();
  const delivery = page.getByRole("dialog", { name: `换绑交付 · ${installment.inst_no}` });
  await uploadDeliveryProof(delivery);
  const delivered = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/deliver`) && r.request().method() === "POST");
  await delivery.getByRole("button", { name: "确认交付" }).click();
  expect((await delivered).status()).toBe(200);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const flows = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(flows).toHaveCount(3);
  for (const amount of ["50.00", "100.00", "150.00"]) await expect(flows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const profit = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(profit.getByRole("cell", { name: "200.00", exact: true })).toBeVisible();
  await expect(profit.getByRole("cell", { name: "100.00", exact: true })).toHaveCount(2);
});
