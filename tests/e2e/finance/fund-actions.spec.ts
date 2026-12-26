import { defaultWorkspace } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { submitWithoutReceipt } from "../support/write-confirmation";

import { admin, base, button, capture, checks, choose, rowAction, submit, tab } from "./fund-checks";

async function proofImage(page: Page, value: string) {
  const data = await page.evaluate(value => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 640;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 640, 640);
    ctx.textAlign = "center";
    ctx.fillStyle = "#128561";
    ctx.font = "bold 60px sans-serif";
    ctx.fillText("支付成功", 320, 170);
    ctx.fillStyle = "#1c2638";
    ctx.font = "bold 98px Arial";
    ctx.fillText("¥" + value, 320, 310);
    ctx.fillStyle = "#e8edf4";
    for (const y of [400, 450, 500]) ctx.fillRect(105, y, 430, 16);
    return canvas.toDataURL().split(",")[1];
  }, value);
  return { name: "receipt-" + value + ".png", mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}

async function attachProof(dialog: Locator, amount: string) {
  await dialog.locator(".fund-proof-upload input[type=file]").setInputFiles(await proofImage(dialog.page(), amount));
  await expect(dialog.getByRole("button", { name: "使用 ¥" + amount, exact: true })).toBeVisible({ timeout: 25000 });
}

async function reviewProof(panel: Locator, key: string, count = 1) {
  const page = panel.page();
  if (page.viewportSize()!.width <= 640 && /^(SR|ZC)\d+$/.test(key)) {
    const search = panel.getByLabel("流水搜索");
    const result = page.waitForResponse(r => r.url().includes("/cashflows?") && r.url().includes(key));
    await search.fill(key);
    await search.press("Enter");
    await result;
    const row = panel.getByRole("row").filter({ has: page.locator(".h5-record") });
    await expect(row).toHaveCount(1);
    await button(row, "展开详情").tap();
  } else if (page.viewportSize()!.width <= 640) {
    const record = panel.getByRole("row").filter({ hasText: key }).first();
    await expect(record).toBeVisible();
    const expand = button(record, "展开详情");
    if (await expand.count()) await expand.tap();
  }
  const row = panel.getByRole("row").filter({ hasText: key }).first();
  const previews = row.locator("img.proof-gallery__thumb");
  await expect(previews).toHaveCount(count);
  await expect.poll(() => previews.evaluateAll(nodes => nodes.every(node => (node as HTMLImageElement).naturalWidth > 0))).toBe(true);
  const tile = row.getByRole("button", { name: "放大查看凭证1" });
  await tile.click();
  const image = page.locator(".ant-image-preview-img:visible");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(196);
  await page.locator(".ant-image-preview-close:visible").click();
  await expect(image).toBeHidden();
}

async function reconciliation(page: Page, request: APIRequestContext, info: TestInfo) {
  const { create, get, balance, audit } = checks(request, info);
  await page.goto("/#/funds");
  const dialog = page.getByRole("dialog");
  for (const convert of [false, true]) {
    const name = (convert ? "实盘" : "核销") + crypto.randomUUID().slice(0, 6);
    const pool = await create("/pools", { name });
    await page.reload();
    const panel = await tab(page, "对账");
    await button(panel, "新增对账").click();
    await choose(dialog, "资金账户", name);
    await dialog.getByLabel("账面余额").fill("50");
    await attachProof(dialog, "50.00");
    await expect(dialog.locator(".reconciliation-modal__difference strong")).toHaveText("50.00");
    await dialog.getByLabel("差异原因").fill("期初实盘差异");
    const entry = await submit(dialog, /提交对账/, "/reconciliations", 201, info.outputPath("资金对账.png"));
    const path = "/reconciliations/" + entry.id;
    expect(entry.status).toBe("OPEN");
    await reviewProof(panel, name);
    await balance(pool.id, "仅登记差异", 0);
    if (!convert) {
      await rowAction(panel, name, /^核\s*销$/);
      await dialog.getByLabel("处理说明").fill("核对后保留原账户余额");
      await checkModalSelects(dialog, 1, "inspect");
      await submit(dialog, /确认核销/, path + "/resolve", 200, info.outputPath("核销差异.png"));
      await balance(pool.id, "核销后", 0);
      await audit(entry.id, "RECONCILIATION_CREATE", "RECONCILIATION_RESOLVE");
      continue;
    }
    await rowAction(panel, name, /转为校准/);
    await submit(dialog, /确认转为校准/, path + "/calibrate", 200, info.outputPath("差异转校准.png"));
    await balance(pool.id, "转校准", 5000);
    await create("/cashflows", { pool_id: pool.id, occurred_on: entry.reconciled_on, direction: "IN", category: "OTHER", amount: "7" });
    await balance(pool.id, "后续入账", 5700);
    await rowAction(panel, name, /更正余额/);
    await dialog.getByLabel("正确余额").fill("52");
    await dialog.getByLabel("更正原因").fill("实盘补录两元");
    await submit(dialog, /确认更正/, path + "/corrections", 201, info.outputPath("更正校准余额.png"));
    await balance(pool.id, "更正保留后续收入", 5900);
    const snapshots = await get("/balance-snapshots?pool_id=" + pool.id);
    expect(snapshots).toEqual([expect.objectContaining({ reconciliation_id: entry.id, balance: "0.00" })]);
    const flows = await get("/cashflows?pool_id=" + pool.id);
    expect(flows.items).toHaveLength(1);
    await audit(entry.id, "RECONCILIATION_CREATE", "RECONCILIATION_RESOLVE", "CALIBRATION_CORRECT");
    const trend = (await tab(page, "总览")).locator(".daily-funds-trend-card");
    await trend.getByText("可用余额", { exact: true }).click();
    await trend.getByRole("combobox", { name: "余额趋势账户" }).click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(trend).toContainText("期末余额 59.00 元");
    await trend.getByRole("combobox", { name: "查看余额明细日期" }).click();
    await page.getByRole("option", { name: entry.reconciled_on + " · 余额校准", exact: true }).click();
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText("59.00");
  }
}

async function transferAndSalary(page: Page, request: APIRequestContext, info: TestInfo) {
  const { get, create, balance, audit, save } = checks(request, info);
  const suffix = crypto.randomUUID().slice(0, 6);
  const pools: { id: number; name: string }[] = await get("/pools");
  const source = pools.find(pool => pool.name === "利润荷包")!;
  const target = pools.find(pool => pool.name === "投资款荷包")!;
  const amount = page.viewportSize()!.width <= 640 ? 61 : 60;
  const before = await balance(source.id, "划出前");
  const initial = await balance(target.id, "划入前");
  await page.goto("/#/funds");
  await button(await tab(page, "总览"), /^划\s*转$/).click();
  const dialog = page.getByRole("dialog");
  await choose(dialog, "转出资金账户", source.name);
  await choose(dialog, "转入资金账户", target.name);
  await dialog.locator(".fund-proof-upload input[type=file]").setInputFiles(await proofImage(page, amount.toFixed(2)));
  await expect(dialog.getByText("已填入识别金额，请核对后提交")).toBeVisible({ timeout: 25000 });
  await expect(dialog.getByLabel("划转金额")).toHaveValue(amount.toFixed(2));
  await dialog.locator(".fund-proof-upload input[type=file]").setInputFiles(await proofImage(page, amount.toFixed(2)));
  await expect(dialog.getByLabel("划转金额")).toHaveValue((amount * 2).toFixed(2));
  await dialog.locator(".fund-proof-remove").last().click();
  await expect(dialog.getByLabel("划转金额")).toHaveValue(amount.toFixed(2));
  const post = button(dialog, "确认划转");
  await capture(dialog, post, info.outputPath("资金划转.png"));
  const transfer = await submitWithoutReceipt(page, "/api/transfers", post);
  expect(transfer.cashflows).toHaveLength(2);
  for (const flow of transfer.cashflows) {
    expect((await get("/attachments?entity_type=cashflow&entity_id=" + flow.flow_no)).items).toHaveLength(1);
  }
  await expect(dialog).toBeHidden();
  await balance(source.id, "划出后", before - amount * 100);
  await balance(target.id, "划入后", initial + amount * 100);
  await audit(transfer.transfer_id, "TRANSFER_CREATE");

  // 联跑时其他订单用例会留下待分润的售出单。历史补录期不受其影响，期次边界仍取自系统配置。
  const { start } = await get("/payroll/period?on=2026-09-01");
  const project = await create("/payroll/projects", { name: "绩效" + suffix, kind: "BONUS" });
  const deduction = await create("/payroll/projects", { name: "考勤" + suffix, kind: "DEDUCTION" });
  const teamId = (await defaultWorkspace(request)).id;
  const employee = (name: string, id: string) => create("/users", {
    team_ids: [teamId],
    username: "salary_" + id + suffix, display_name: name + suffix, role: "VIEWER", password: "salary-init-321",
  });
  const paid = await employee("领薪", "a");
  const zero = await employee("结算", "b");
  const path = "/payroll/periods/" + start + "/employees/";
  for (const person of [paid, zero]) {
    await create(path + person.id + "/items", { project_id: deduction.id, amount: "5" });
  }
  await page.reload();
  const panel = await tab(page, "工资发放");
  const mobile = page.viewportSize()!.width <= 640;
  if (mobile) await panel.locator(".ui-filter-toggle").tap();
  const date = panel.getByLabel("选择工资期次日期");
  await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await expect(date).toBeEnabled();
  await date.click();
  await date.fill(start);
  await date.press("Enter");
  await expect(panel.locator(".payroll-period")).toContainText(start);
  if (mobile) await panel.locator(".ui-filter-toggle").tap();
  const confirmation = page.waitForResponse(r => r.url().endsWith(path + zero.id + "/settle"));
  await rowAction(panel, zero.display_name, /确认结算/);
  const confirmed = await confirmation;
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const settled = await get(path + zero.id);
  expect(settled.locked_at).toBeTruthy();
  expect(Number(settled.next_carry)).toBe(5);
  await balance(target.id, "负数结转不产生流水", initial + amount * 100);
  await rowAction(panel, paid.display_name, /奖金\/扣款/);
  await checkModalSelects(dialog, 1, "inspect");
  await choose(dialog, "工资项目", project.name);
  await dialog.getByLabel("金额", { exact: true }).fill("35");
  const item = await submit(dialog, /^确\s*认(登记)?$/, path + paid.id + "/items", 201, info.outputPath("工资登记.png"));
  await audit(item.id, "PAYROLL_ITEM_CREATE");
  await balance(target.id, "登记奖金不产生流水", initial + amount * 100);
  await rowAction(panel, paid.display_name, /登记发放/);
  await checkModalSelects(dialog, 1, "inspect");
  await choose(dialog, "付款账户", target.name);
  await attachProof(dialog, "30.00");
  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/payments"));
  const payment = await submit(dialog, /^确\s*认(登记发放)?$/, path + paid.id + "/payments", 201, info.outputPath("工资发放.png"));
  const paymentRequest = await sent;
  expect(paymentRequest.postDataJSON().proof_images).toHaveLength(1);
  const replay = await request.post(base + path + paid.id + "/payments", {
    headers: { ...admin, "Idempotency-Key": paymentRequest.headers()["idempotency-key"] },
    data: paymentRequest.postDataJSON(),
  });
  expect(replay.status()).toBe(201);
  expect(await replay.json()).toEqual(payment);
  await balance(target.id, "工资重复提交仅入账一次", initial + amount * 100 - 3000);
  const result = await get(path + paid.id);
  expect(result.payments).toHaveLength(1);
  expect(result.payments[0]).toMatchObject({ gross_amount: "35.00", deduction_amount: "5.00", amount: "30.00" });
  expect(Number(result.remaining)).toBe(0);
  await audit(payment.id, "PAYROLL_PAYMENT");
  save({ period: start, paid: result.paid, carry: settled.next_carry, transfer: transfer.transfer_id });
}

async function roles(page: Page, request: APIRequestContext, info: TestInfo) {
  test.setTimeout(110000);
  const { get, create, balance } = checks(request, info);
  const mobile = page.viewportSize()!.width <= 640;
  const click = mobile ? "tap" : "click";
  const { name, permissions } = (await get("/roles")).find((r: { code: string }) => r.code === "FINANCE");
  const username = "fund_" + crypto.randomUUID().slice(0, 8);
  const pool = await create("/pools", { name: "授权账户" + username.slice(-4) });
  const password = "initial-fund-123";
  await create("/users", { username, display_name: "资金验收", password, role: "FINANCE", team_ids: [(await defaultWorkspace(request)).id], pool_ids: [pool.id] });
  const login = await request.post(base + "/auth/login", { data: { username, password } });
  expect(login.status()).toBe(200);
  const change = await request.post(base + "/auth/change-password", {
    headers: { Authorization: "Bearer " + (await login.json()).access_token },
    data: { old_password: password, new_password: "changed-fund-123" },
  });
  expect(change.status()).toBe(200);
  const headers = { Authorization: "Bearer " + (await change.json()).access_token };
  await page.goto(mobile ? "/#/settings/roles" : "/#/settings");
  if (!mobile) await page.getByRole("tab", { name: "角色与权限" }).click();
  const editor = page.getByRole("region", { name: "编辑角色" });
  const group = editor.getByRole("group", { name: "资金中心" });
  async function setPermissions(grant: boolean) {
    const row = page.locator(".roles-panel").getByRole("row").filter({ hasText: name });
    await button(row, /^编\s*辑$/)[click]();
    await editor.getByText("全部权限", { exact: true }).click();
    await expect(group.getByRole("checkbox")).toHaveCount(36);
    for (const [label, checked] of [
      ["登记押金", grant], ["工作室押金 · 登记", false], ["补关联押金合作方", false], ["释放押金", false], ["编辑押金", false], ["登记押金损失", false],
      ["新增工作室收支", !grant], ["删除工作室收支", false], ["编辑工作室收支", false],
      ["登记对账", !grant], ["校准余额", grant], ["核销差异", false], ["更正校准", false],
      ["查看本人工资", grant], ["查看全员工资", grant], ["确认工资结算", grant], ["编辑工资", false], ["发放工资", false], ["资金划转", grant],
    ] as const) {
      const box = group.getByRole("checkbox", { name: label, exact: true });
      if (await box.isChecked() !== checked) await group.getByText(label, { exact: true })[click]();
      await expect(box).toBeChecked({ checked });
    }
    await group.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(grant ? "分项授权.png" : "撤权.png"), animations: "disabled" });
    const saved = page.waitForResponse(r => r.url().endsWith("/roles/FINANCE") && r.request().method() === "PUT");
    await button(editor, /^保\s*存$/)[click]();
    expect((await saved).status()).toBe(200);
    await expect(editor).toBeHidden();
    const me = await (await request.get(base + "/auth/me", { headers })).json();
    expect(me.permissions.includes("deposit.post")).toBe(grant);
    expect(me.permissions).not.toContain("deposit.post.studio");
    expect(me.permissions.includes("studio.create")).toBe(!grant);
    expect(me.permissions.includes("payroll.read.all")).toBe(grant);
    expect(me.permissions.includes("payroll.confirm")).toBe(grant);
    expect(me.permissions).not.toContain("payroll.manage");
  }

  const worker = await page.context().browser()!.newPage({ viewport: page.viewportSize(), hasTouch: mobile, isMobile: mobile, serviceWorkers: "block" });
  worker.setDefaultTimeout(12000);
  const origin = new URL(page.url()).origin;
  try {
    await worker.addInitScript(() => localStorage.setItem("hj.dev-user", "finance"));
    await worker.route(url => url.origin === origin && url.pathname.startsWith("/api/"),
      route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
    async function shortcuts(deposit: boolean) {
      await worker.goto(origin + "/");
      if (mobile) {
        await button(worker, "自定义工作台").tap();
        const drawer = worker.getByRole("dialog", { name: "自定义工作台" });
        await expect(drawer.getByRole("checkbox", { name: deposit ? "押金" : "工作室收支" })).toBeVisible();
        await expect(drawer.getByRole("checkbox", { name: deposit ? "工作室收支" : "押金" })).toHaveCount(0);
        await button(drawer, "保存布局").tap();
        await expect(drawer).toBeHidden();
      } else {
        await expect(button(worker, deposit ? "押金" : "工作室收支")).toBeVisible();
        await expect(button(worker, deposit ? "工作室收支" : "押金")).toHaveCount(0);
      }
      await worker.goto(origin + "/#/funds");
    }
    await setPermissions(true);
    await shortcuts(true);
    const salary = await tab(worker, "工资发放");
    await expect(salary.locator(".payroll-period")).toContainText("至");
    await expect(button(salary, "新增工资项目")).toHaveCount(0);
    await expect(button(await tab(worker, "工作室运营"), "记一笔")).toHaveCount(0);
    const panel = await tab(worker, "对账");
    await button(panel, "校准余额")[click]();
    const dialog = worker.getByRole("dialog");
    await choose(dialog, "资金账户", pool.name);
    await dialog.getByLabel("账面余额").fill("99");
    await dialog.getByLabel("账面余额").blur();
    await expect(dialog.getByRole("checkbox", { name: "以此余额校准" })).toBeVisible();
    await checkModalSelects(dialog, 2, "inspect");
    await dialog.getByLabel("差异原因").fill("仅授权直接校准");
    await expect(button(dialog, "确认校准余额")).toBeDisabled();
    await dialog.getByText("以此余额校准", { exact: true })[click]();
    await submit(dialog, /确认校准余额/, "/reconciliations", 201, info.outputPath("单独校准.png"));
    await balance(pool.id, "仅校准权限", 9900);
    await button(await tab(worker, "押金"), "新增占用")[click]();
    await dialog.getByLabel("占用金额").fill("8");
    await choose(dialog, "资金账户", pool.name);
    await setPermissions(false);
    const rejected = worker.waitForResponse(r => r.url().endsWith("/deposits") && r.request().method() === "POST");
    await button(dialog, /^(确认占用|提\s*交)$/)[click]();
    expect((await rejected).status()).toBe(403);
    await expect(dialog.getByRole("alert").first()).toBeVisible();
    await worker.screenshot({ path: info.outputPath("撤权拒绝.png"), animations: "disabled" });
    await balance(pool.id, "撤权拒绝未扣款", 9900);
    await worker.goto("about:blank");
    await shortcuts(false);
    await expect(button(await tab(worker, "工作室运营"), "记一笔")).toBeEnabled();
    await expect(button(await tab(worker, "押金"), "新增占用")).toHaveCount(0);
    await expect(worker.getByRole("tab", { name: "工资发放" })).toHaveCount(0);
    await expect(button(await tab(worker, "总览"), /^划\s*转$/)).toHaveCount(0);
    await button(await tab(worker, "对账"), "新增对账")[click]();
    await dialog.getByLabel("账面余额").fill("100");
    await choose(dialog, "资金账户", pool.name);
    await expect(dialog.locator(".reconciliation-modal__difference strong")).toHaveText("1.00");
    await expect(dialog.getByText("以此余额校准")).toHaveCount(0);

    const personal = await request.put(base + "/roles/FINANCE", {
      headers: admin, data: { name, permissions: ["finance.read", "payroll.read", "payroll.manage", "payroll.confirm", "payroll.pay"] },
    });
    expect(personal.status()).toBe(200);
    await worker.reload();
    const loaded = worker.waitForResponse(r => r.url().includes("/payroll/periods/"));
    const own = await tab(worker, "工资发放");
    const period = await (await loaded).json();
    expect(period.items).toEqual([]);
    await expect(own.locator(".payroll-period")).toContainText(period.period_start);
    await expect(own.getByText("种子用户1", { exact: true })).toHaveCount(0);
    await expect(own.getByRole("button", { name: /登记奖金|新增工资项目|发薪日设置|确认结算|登记发放/ })).toHaveCount(0);
    await worker.screenshot({ path: info.outputPath("本人范围.png"), animations: "disabled" });
  } catch (error) {
    await worker.screenshot({ path: info.outputPath("worker-error.png") });
    throw error;
  } finally {
    await worker.close();
    const restore = await request.put(base + "/roles/FINANCE", { headers: admin, data: { name, permissions } });
    expect(restore.status()).toBe(200);
  }
}

async function correctCapital(page: Page, request: APIRequestContext, info: TestInfo, incoming: boolean) {
  const { create, get, balance } = checks(request, info);
  const pool = await create("/pools", { name: "资本更正" + Date.now() });
  const category = incoming ? "投资款" : "利润提取";
  const today = (await get("/finance/overview")).period.as_of;
  const flow = await create("/cashflows", { pool_id: pool.id, ledger_type: "STUDIO", category, amount: "85.00",
    direction: incoming ? "IN" : "OUT", occurred_on: today, operator_user_ids: [1] });
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "投资与收益" }).click();
  const period = page.getByRole("button", { name: new RegExp(today.slice(0, 7) + " " + category) });
  await period.click();
  const number = page.getByRole("button", { name: new RegExp(flow.flow_no) });
  await number.click();
  await button(page, "编辑" + category).click();
  const dialog = page.getByRole("dialog", { name: "编辑" + category });
  await dialog.getByLabel("金额", { exact: true }).fill("70.00");
  await expect.poll(() => dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const updated = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/cashflows/" + flow.id));
  await button(dialog, "保存修改").click();
  expect((await updated).status()).toBe(200);
  await balance(pool.id, "更正原流水", incoming ? 7000 : -7000);
  await number.click();
  await button(page, "删除" + category).click();
  const confirm = page.getByRole("dialog", { name: "删除" + category });
  await expect(confirm).toContainText("70.00");
  const deleted = page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith("/cashflows/" + flow.id));
  await button(confirm, "确认删除").click();
  expect((await deleted).status()).toBe(204);
  await expect(number).toHaveCount(0);
  await balance(pool.id, "误录删除后", 0);
}

test.describe("PC 资金中心", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("PC 投资明细更正及删除原注资流水", async ({ page, request }, info) => {
    await correctCapital(page, request, info, true);
  });
  test("PC 对账核销、差异转校准和更正保留快照与后续流水", async ({ page, request }, info) => {
    await reconciliation(page, request, info);
  });
  test("PC 划转双向过账、工资负数结转、奖金扣款与实发核对流水和审计", async ({ page, request }, info) => {
    await transferAndSalary(page, request, info);
  });
});

test.describe("H5 资金中心", () => {
  // WebKit 的 Service Worker 会绕过用于模拟资料加载失败和回执丢失的路由。
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  test("H5 划转双向过账、工资负数结转、奖金扣款与实发核对流水和审计", async ({ page, request }, info) => {
    await transferAndSalary(page, request, info);
  });
  test("H5 投资明细更正及删除原利润提取流水", async ({ page, request }, info) => {
    await correctCapital(page, request, info, false);
  });
  test("H5 对账核销、差异转校准和更正保留快照与后续流水", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await reconciliation(page, request, info);
  });
  test("H5 资金角色分项授权、快捷入口和打开押金后撤权即时拒绝", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await roles(page, request, info);
  });
});

async function depositEditWithProfile(page: Page, request: APIRequestContext, info: TestInfo) {
  const { get } = checks(request, info);
  const pools: { id: number; status: string }[] = await get("/pools");
  const pool = pools.find(item => item.status === "ACTIVE")!;
  const item = {
    id: 98765, pool_id: pool.id, ledger_type: "BUSINESS", counterparty_id: 987, counterparty_no: "CP0987",
    source_order_id: 7, paid_amount: "500.00", returned_amount: "0.00", remaining_amount: "500.00",
    expected_release_on: "2026-11-01", paid_on: "2026-10-01", status: "PAID", available_actions: ["EDIT"],
  };
  // 只模拟本页字段和押金，既不改全局配置也不生成新的资金流水。
  await page.route("**/api/order-form-fields?*", route => {
    const scope = new URL(route.request().url()).searchParams.get("order_type_code");
    if (scope === "FUNDDEPOSIT") return route.fulfill({ json: ["source_order_id", "expected_release_on"]
      .map((field_key, id) => ({ id, field_key, is_active: false })) });
    return route.continue();
  });
  await page.route("**/api/option-sets", async route => {
    const data = await (await route.fetch()).json();
    data.items.push({ code: "CUSTOMER_SOURCE", options: [{ value: "source_02", label: "客户推荐", is_default: true }] });
    await route.fulfill({ json: data });
  });
  await page.route("**/api/deposits/page?*", route => route.fulfill({ json: {
    items: [item], total: 1, limit: 10, offset: 0, totals: { held: "500.00", paid: "500.00", returned: "0.00", lost: "0.00" },
  } }));
  const target = "/api/deposits/" + item.id;
  await page.route("**" + target, route => route.fulfill({ json: item }));
  await page.goto("/#/funds");
  await rowAction(await tab(page, "押金"), "CP0987", /^编\s*辑$/);
  const dialog = page.getByRole("dialog", { name: "编辑押金占用" });
  await expect(dialog.getByLabel("来源订单编号")).toHaveCount(0);
  await dialog.getByLabel("说明").fill("调整说明");
  const customer = dialog.getByRole("combobox", { name: /^客户\s*[:：]?$/ });
  await customer.click();
  const fields = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/order-form-fields" && url.searchParams.get("order_type_code") === "CUSTOMER";
  });
  await customer.fill("新客户");
  await button(page, "新建客户：新客户").click();
  const config = await fields;
  expect(config.status()).toBe(200);
  await expect(dialog.getByLabel("客户名称")).toHaveValue("新客户");
  await expect(dialog.getByText("客户推荐", { exact: true })).toBeVisible();
  const save = button(dialog, "保存修改");
  await expect(save).toBeEnabled();
  for (const field of await config.json()) {
    if (field.is_custom && !field.required && !field.required_when) {
      await expect(dialog.getByLabel(field.label, { exact: true })).toHaveCount(0);
    }
  }
  await expect.poll(() => dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("押金客户建档.png"), animations: "disabled" });
  const sent = page.waitForRequest(req => req.method() === "PUT" && req.url().endsWith(target));
  await save.click();
  const payload = (await sent).postDataJSON();
  expect(payload).toMatchObject({
    source_order_id: 7, expected_release_on: "2026-11-01", note: "调整说明",
  });
  expect(payload.customer_input).toEqual({ display_name: "新客户", source: "source_02" });
  await expect(dialog).toBeHidden();
}

test.describe("PC 押金编辑", () => {
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  test("PC 押金编辑保留隐藏订单且验证客户扩展字段", async ({ page, request }, info) => {
    await depositEditWithProfile(page, request, info);
  });
});

test.describe("H5 押金编辑", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  test("H5 押金编辑保留隐藏订单且验证客户扩展字段", async ({ page, request }, info) => {
    await depositEditWithProfile(page, request, info);
  });
});
