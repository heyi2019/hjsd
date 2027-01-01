import { fundingAccount } from "../support/funding-account";
import { fillOrderAccount } from "../support/order-account";
import { uploadDeliveryProof } from "../support/delivery-proof";
import { chooseLedgerAction, openLedgerMenu, searchLedger } from "../support/order-ledger";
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

  test("资金中心·工作室收入登记、展示并删除误登记", { tag: "@core" }, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const incomeItem = `工作室收入测试-${Date.now()}`;
    const [item] = await Promise.all([
      request.post(`${API_BASE}/option-sets/STUDIO_INCOME_ITEM/items`, { headers: ADMIN, data: { label: incomeItem } }),
      page.goto("/"),
    ]);
    expect(item.status()).toBe(201);
    await navItem(page, "资金中心").click();
    await page.getByRole("tab", { name: "工作室运营" }).click();
    await page.getByRole("button", { name: "记一笔" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTitle("投资款荷包", { exact: true })).toBeVisible();
    await dialog.locator(".ant-segmented-item").filter({ hasText: "收入" }).click();
    await dialog.getByRole("combobox", { name: /科目/ }).click();
    await page.getByTitle(incomeItem, { exact: true }).last().click();

    await dialog.getByRole("button", { name: "登记入账" }).click();
    const amountError = dialog.locator(".ant-form-item-has-error").filter({ has: page.getByLabel("金额") });
    await expect(amountError).toBeVisible();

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
    const cashflows = page.getByRole("tabpanel", { name: "资金明细" });
    const search = cashflows.getByRole("searchbox", { name: "流水搜索" });
    await expect(search).toBeVisible();
    await cashflows.getByRole("button", { name: "全部", exact: true }).click();
    await search.fill(note);
    await search.press("Enter");
    await expect(cashflows.getByRole("row").filter({ hasText: flow.flow_no })).toBeVisible();
    await expect(cashflows.getByRole("row").filter({ hasText: note })).toHaveCount(1);

    await page.getByRole("tab", { name: "工作室运营" }).click();
    const originalRow = page.getByRole("tabpanel", { name: "工作室运营" })
      .getByRole("row").filter({ has: page.getByText(flow.flow_no, { exact: true }) });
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

    // 操作记录默认只展示最近一笔，用这次建档的客户定位同一条押金。
    const row = page.getByRole("row").filter({ hasText: customer.display_name });
    await expect(row).toContainText(hold.flow_no);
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
    await row.getByRole("button", { name: "展开其余 1 条" }).click();
    await expect(row).toContainText(hold.flow_no);
    await expect(row).toContainText(release.flow_no);

    const statusUrl = `${API_BASE}/pools/${deposit.pool_id}/status`;
    const disabled = await request.patch(statusUrl, { headers: ADMIN, data: { status: "DISABLED" } });
    expect(disabled.status()).toBe(200);
    try {
      await page.reload();
      await navItem(page, "资金中心").click();
      await page.getByRole("tab", { name: "押金", exact: true }).click();
      await expect(row).toContainText(release.flow_no);
      await row.getByRole("button", { name: "释放" }).click();
      const historicalDialog = page.getByRole("dialog", { name: "押金释放" });
      await historicalDialog.getByLabel("释放金额").fill("5.00");
      const historicalRelease = page.waitForResponse((r) => r.url().endsWith(`/deposits/${deposit.id}/returns`) && r.request().method() === "POST");
      await historicalDialog.getByRole("button", { name: "确认释放" }).click();
      const response = await historicalRelease;
      expect(response.status()).toBe(200);
      const afterDisabled = await response.json();
      expect(afterDisabled.returned_amount).toBe("17.00");
      expect(afterDisabled.remaining_amount).toBe("20.00");
      await expect(row).toContainText("17.00");
    } finally {
      await request.patch(statusUrl, { headers: ADMIN, data: { status: "ACTIVE" } });
    }
    expect(errors).toEqual([]);
  });

  test("订单台账登记返点并生成收入流水", { tag: "@core" }, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // 买号返点关联 HS 订单；用唯一账号快照建单，避免依赖共享库存夹具。
    const [order, pool_id] = await Promise.all([request.post(`${API_BASE}/orders`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { order_type: "HS", ...orderParticipant("HS"), account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-rebate-${Date.now()}`, game_type: "王者荣耀" }, trade_date: "2026-10-21", form_extra: { business_responsible_ids: [1] } },
    }), fundingAccount(request, API_BASE), page.goto("/#/business/ledger")]);
    expect(order.status(), await order.text()).toBe(201);
    const orderBody = (await order.json()) as { id: number; order_no: string };
    const orderNo = orderBody.order_no;
    const evt = await request.post(`${API_BASE}/orders/${orderBody.id}/events`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type: "BUY", pool_id, amount: "100.00", occurred_on: "2026-10-21" },
    });
    expect(evt.status()).toBe(201);

    await searchLedger(page, orderNo, "enter");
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
});

test("回收分期部分收款后退款回库，再售按实际流水核算", { tag: "@core" }, async ({ page, request }) => {
  page.setDefaultTimeout(10000);
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const gameAccount = `recovery-cancel-${suffix}`;
  async function searchStock() {
    const input = page.getByRole("searchbox", { name: "搜索库存账号" });
    await input.fill(gameAccount);
    await input.press("Enter");
  }
  const game = `回收分期-${suffix}`;
  const buyer = `分期买家-${suffix}`;
  const [beforeMonthly, beforeDataCenter, pools] = await Promise.all([
    request.get(`${base}/reports/monthly-pnl`, { headers }).then(r => r.json()),
    request.get(`${base}/reports/data-center`, { headers }).then(r => r.json()),
    request.get(`${base}/pools`, { headers }).then(r => r.json() as Promise<Array<{ id: number; name: string }>>),
  ]);
  const money = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
  await searchStock();
  const stock = page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) });
  await stock.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出回收账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  const proofTitles = sale.locator(".fund-proof-heading strong");
  await expect(proofTitles).toHaveText(["业务凭证"]);
  await expect(proofTitles).toBeVisible();
  await sale.getByLabel("首付金额").fill("50");
  await expect(proofTitles).toHaveCount(2);
  await expect(proofTitles.filter({ hasText: /^支付凭证$/ })).toBeVisible();
  await expect(proofTitles.filter({ hasText: /^业务凭证$/ })).toBeVisible();
  await expect(sale.getByLabel("资金账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]")).toContainText("投资款荷包");
  await sale.getByLabel("分期期数").fill("2");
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
  const submitCancel = cancel.getByRole("button", { name: /确认终止分期|确认退款/ });
  await submitCancel.click();
  await expect(cancel.getByText(/请填写实际退款金额|请输入实际退款金额/).first()).toBeVisible();
  await cancel.getByLabel("实际退款金额").fill("50");
  await submitCancel.click();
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
  await submitCancel.click();
  const cancelResponse = await cancelled;
  expect(cancelResponse.status()).toBe(200);
  expect(cancelResponse.request().postDataJSON().proof_images).toHaveLength(1);
  expect(Number((await cancelResponse.json()).refund_amount)).toBe(50);
  await expect(cancel).toBeHidden();
  const [afterMenu, cancelledResponse] = await Promise.all([
    openLedgerMenu(beforeCancel),
    request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } }),
  ]);
  await expect(afterMenu.getByRole("menuitem", { name: "分润配置" })).toBeDisabled();
  expect(cancelledResponse.ok()).toBeTruthy();
  const cancelledFlows = await cancelledResponse.json();
  const paymentAndRefunds = cancelledFlows.items
    .filter((flow: { category: string }) => ["INSTALLMENT_PAYMENT", "REFUND"].includes(flow.category))
    .map((flow: { direction: string; pool_id: number; amount: string }) => `${flow.direction}:${flow.pool_id}:${flow.amount}`)
    .sort();
  expect(paymentAndRefunds).toEqual([
    `IN:${downPaymentPool!.id}:50.00`, `IN:${paymentPool!.id}:50.00`,
    `OUT:${paymentPool!.id}:50.00`,
  ].sort());
  await page.goto("/#/business/inventory");
  await searchStock();
  await expect(stock).toBeVisible();
  // 回库时支出 100 + 退款 50，减去首付与实收各 50。
  await expect(stock.getByRole("cell", { name: "50.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: order.order_no })).toHaveCount(0);

  await page.goto("/#/business/inventory");
  await searchStock();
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
  const [viewResponse] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "GET"
      && new URL(r.url()).pathname === `/api/orders/${order.id}/profit-allocations`),
    ledger.getByRole("button", { name: "分润配置" }).click(),
  ]);
  const allocation = page.getByRole("dialog", { name: `分润 · ${order.order_no}` });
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
  const soldCost = page.getByRole("button", { name: /^售出成本/ }).first();
  await expect(soldCost).toContainText(money(Number(beforeDataCenter.sold_cost) + 100));
  const saleProfit = page.getByRole("button", { name: /^订单利润/ }).first();
  await expect(saleProfit).toContainText(money(Number(beforeDataCenter.account_sale_profit) + 200));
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
  const transit = page.getByRole("button", { name: /^在途成本/ }).first();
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

test("提号分期自动逾期并延期后收款交付，资金和利润按实收核算", { tag: "@core" }, async ({ page, browser, request, reducedMotion }) => {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const account = `pickup-extend-${suffix}`;
  const game = `提号延期-${suffix}`;
  const buyer = `延期买家-${suffix}`;
  const [gameResponse, buyerResponse, supplierResponse] = await Promise.all([
    request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } }),
    request.post(`${base}/customers`, { headers, data: { display_name: buyer } }),
    request.post(`${base}/counterparties`, { headers, data: { type: "PEER", display_name: `延期供货方-${suffix}`, source: "E2E" } }),
  ]);
  expect(gameResponse.status()).toBe(201);
  expect(buyerResponse.status()).toBe(201);
  expect(supplierResponse.status()).toBe(201);
  const supplierRecord = await supplierResponse.json();
  // 浏览器在历史业务日建单和售出，服务端始终使用真实日期判定逾期。
  const saleTime = new Date(Date.now() - 3 * 86400000);
  const due = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  await page.clock.setFixedTime(saleTime);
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
  await page.getByTitle(`${supplierRecord.counterparty_no} · 延期供货方-${suffix}`, { exact: true }).click();
  expect((await supplierLoaded).status()).toBe(200);
  // 收到响应头时，合作方资料可能尚未写回表单。等待建单校验实际使用的值。
  await expect(create.locator("#supplier_nickname")).toHaveValue(`延期供货方-${suffix}`);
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
  await sale.getByLabel("分期期数").fill("2");
  await sale.getByLabel("每期金额").fill("150");
  await sale.getByLabel("第 2 期到期日").fill(due);
  await sale.getByLabel("第 2 期到期日").press("Tab");
  const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  const saleResponse = await sold;
  expect(saleResponse.status()).toBe(201);
  const installment = await saleResponse.json();
  await page.clock.setFixedTime(new Date());
  const collections = "/#/business/collections?filters=all";
  const row = page.locator(".ant-table-row").filter({ hasText: installment.inst_no });
  const phone = await browser.newPage({
    isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
    reducedMotion,
  });
  try {
    // 两端同时读取售出后的逾期状态，核对完毕后才允许延期。
    await Promise.all([page.goto(collections), phone.goto(new URL(collections, page.url()).href)]);
    await expect(row).toContainText("逾期");
    await expect(page.getByRole("button", { name: /标记逾期/ })).toHaveCount(0);
    const metric = phone.getByRole("button", { name: /逾期合约/ });
    await expect(metric).toBeVisible();
    await expect(phone.getByRole("button", { name: /标记逾期/ })).toHaveCount(0);
    const filtered = phone.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/installments" && url.searchParams.get("status") === "OVERDUE";
    });
    await metric.tap();
    expect((await filtered).status()).toBe(200);
    const card = phone.getByRole("button", { name: new RegExp(installment.inst_no) });
    await expect(phone.locator(".contract-h5-row").filter({ has: card })).toContainText("第2期逾期未收");
    await card.tap();
    const schedule = phone.locator(".h5-contract-drawer .h5-contract-schedule");
    await expect(schedule.getByText("第 1 期（首付）", { exact: true })).toBeVisible();
    await expect(schedule.getByText("第 2 期", { exact: true })).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await phone.close();
  }
  await row.locator(".ant-table-row-expand-icon").click();
  const period = page.locator(".ant-table-expanded-row tr.ant-table-row").filter({ has: page.getByText("第 2 期", { exact: true }) });
  await period.getByRole("button", { name: "延期" }).click();
  const extend = page.getByRole("dialog", { name: "延期 · 第 2 期" });
  await extend.getByLabel(/(?:延期|展期)原因/).fill("客户申请调整还款日");
  await extend.getByLabel("新到期日").fill(due);
  await extend.getByLabel("新到期日").press("Tab");
  await extend.getByRole("button", { name: "确认延期" }).click();
  await expect(extend.getByText("新到期日必须晚于原到期日")).toBeVisible();
  const schedules = await (await request.get(`${base}/installments/${installment.id}/schedules`, { headers })).json();
  const unchanged = schedules.find((schedule: { period_no: number }) => schedule.period_no === 1);
  expect(unchanged.due_on).toBe(due);
  expect(unchanged.status).toBe("PENDING");
  expect(unchanged.display_status).toBe("OVERDUE");
  const before = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(before.items).toHaveLength(2);
  await extend.getByLabel("新到期日").fill("2099-01-01");
  await extend.getByLabel("新到期日").press("Tab");
  const extended = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/schedules/1/extend`) && r.request().method() === "POST");
  await extend.getByRole("button", { name: "确认延期" }).click();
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
