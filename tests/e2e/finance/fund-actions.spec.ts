import { defaultWorkspace } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { submitWithoutReceipt } from "../support/write-confirmation";
import { orderParticipant } from "../support/order-participant";
import { admin, base, button, capture, checks, choose, rowAction, submit, tab } from "./fund-checks";

async function quickEntry(page: Page, info: TestInfo, label: string, status: string) {
  await page.goto("/");
  if (page.viewportSize()!.width <= 640) {
    await button(page, "自定义工作台").click();
    const drawer = page.getByRole("dialog", { name: "自定义工作台" });
    await drawer.getByRole("checkbox", { name: label }).check();
    await button(drawer, "保存布局").click();
    await expect(drawer).toBeHidden();
  }
  const dialog = page.getByRole("dialog");
  let resume!: () => void;
  const pause = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/pools", async route => {
    await pause;
    await route.fulfill({ status: 503, json: { detail: "账户加载失败" } });
  });
  try {
    await page.reload();
    await button(page, label).click();
    await expect(dialog.getByText(status)).toBeVisible();
    await expect(dialog).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath(label + "加载.png"), animations: "disabled" });
  } finally {
    resume();
  }
  const retry = button(dialog.getByRole("alert"), "重新加载");
  await expect(retry).toBeVisible();
  await page.unroute("**/api/pools");
  await retry.click();
  return dialog;
}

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
  await expect.poll(() => tile.evaluate(node => {
    const square = node.getBoundingClientRect();
    const eye = node.querySelector(".anticon-eye")!.getBoundingClientRect();
    return Math.abs(square.width - square.height) < 0.5
      && Math.abs(eye.x + eye.width / 2 - square.x - square.width / 2) < 0.5
      && Math.abs(eye.y + eye.height / 2 - square.y - square.height / 2) < 0.5;
  })).toBe(true);
  await tile.click();
  const image = page.locator(".ant-image-preview-img:visible");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(196);
  await page.locator(".ant-image-preview-close:visible").click();
  await expect(image).toBeHidden();
}

async function withRequiredProof(request: APIRequestContext, scope: "REFUND" | "STUDIOEXP", run: () => Promise<void>) {
  const url = base + "/order-form-fields";
  const response = await request.get(url, { headers: admin, params: { order_type_code: scope } });
  expect(response.ok(), await response.text()).toBeTruthy();
  const preset = (await response.json()).find((item: { field_key: string }) => item.field_key === "proof_images");
  expect(preset).toMatchObject({ is_custom: false, is_active: true, required: false, section: "FINANCE" });
  const field = url + "/" + preset.id;
  try {
    const required = await request.patch(field, { headers: admin, data: { required: true } });
    expect(required.ok(), await required.text()).toBeTruthy();
    await run();
  } finally {
    expect((await request.patch(field, { headers: admin, data: { required: preset.required } })).ok()).toBeTruthy();
  }
}

async function expectProofRequired(dialog: Locator) {
  await expect(dialog.locator(".fund-proof-field.ant-form-item-has-error")).toBeVisible();
  await expect(dialog.getByText("支付凭证必填", { exact: true })).toBeHidden();
  await expect.poll(() => dialog.locator(".fund-proof-heading strong").evaluate(node =>
    getComputedStyle(node, "::after").content)).toContain("*");
}

async function studio(page: Page, request: APIRequestContext, info: TestInfo) {
  await withRequiredProof(request, "STUDIOEXP", async () => {
    const { get, create, balance, audit } = checks(request, info);
    const category = "活动收入" + Date.now().toString().slice(-5);
    await create("/option-sets/STUDIO_INCOME_ITEM/items", { label: category });
    const pool = (await get("/pools")).find((item: { is_default: boolean }) => item.is_default);
    const start = await balance(pool.id, "登记前");
    const dialog = await quickEntry(page, info, "工作室收支", "正在加载登记资料…");
    await expect(dialog.locator("strong").filter({ hasText: /^支付凭证$/ })).toBeVisible();
    await dialog.locator(".ant-segmented-item").filter({ hasText: "收入" }).click();
    await choose(dialog, "科目", category);
    const post = button(dialog, "登记入账");
    await post.click();
    await expect(dialog.locator(".ant-form-item-has-error").first()).toBeVisible();
    const amount = dialog.getByLabel("金额", { exact: true });
    const input = dialog.locator(".fund-proof-upload input[type=file]");
    await expectProofRequired(dialog);
    await amount.fill("23.50");
    await input.setInputFiles([await proofImage(page, "23.50"), await proofImage(page, "88.66")]);
    await expect(dialog.getByRole("button", { name: "使用 ¥88.66" })).toBeVisible({ timeout: 25000 });
    await expect(dialog.getByRole("button", { name: "使用 ¥23.50" })).toBeVisible({ timeout: 25000 });
    await expect(amount).toHaveValue("23.50");
    const selected = dialog.getByRole("button", { name: "使用 ¥23.50" });
    const other = dialog.getByRole("button", { name: "使用 ¥88.66" });
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await other.click();
    await expect(amount).toHaveValue("88.66");
    await expect(other).toHaveAttribute("aria-pressed", "true");
    await selected.click();
    await expect(amount).toHaveValue("23.50");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    const tiles = dialog.locator(".fund-proof-tile, .fund-proof-upload .ant-upload-select");
    await expect(tiles).toHaveCount(3);
    const desktop = page.viewportSize()!.width > 640;
    const upload = dialog.locator(".fund-proof-upload .ant-upload-select");
    if (desktop) {
      await expect.poll(() => tiles.evaluateAll(nodes => {
        const add = nodes.find(node => node.matches(".ant-upload-select"))!.getBoundingClientRect();
        const first = nodes.find(node => node.matches(".fund-proof-tile"))!.getBoundingClientRect();
        return add.right <= first.left && Math.abs(add.top - first.top) <= 1;
      })).toBe(true);
    } else {
      await expect.poll(() => tiles.evaluateAll(nodes => {
        const tops = nodes.map(node => node.getBoundingClientRect().top);
        return Math.max(...tops) - Math.min(...tops);
      })).toBeLessThanOrEqual(1);
    }
    await capture(dialog, post, info.outputPath("工作室登记.png"));
    await input.setInputFiles(await proofImage(page, "32.00"));
    await expect(upload).toBeVisible();
    await input.setInputFiles(await proofImage(page, "50.00"));
    await expect(dialog.getByRole("button", { name: "使用 ¥50.00" })).toBeVisible({ timeout: 25000 });
    await expect(dialog.locator(".fund-proof-tile")).toHaveCount(4);
    await expect(upload).toBeVisible();
    await expect(amount).toHaveValue("23.50");
    await dialog.getByRole("button", { name: "使用合计 ¥194.16" }).click();
    await expect(amount).toHaveValue("194.16");
    await capture(dialog, post, info.outputPath("追加凭证.png"));
    const flow = await submitWithoutReceipt(page, "/api/cashflows", post);
    expect(flow).toMatchObject({ ledger_type: "STUDIO", direction: "IN", amount: "194.16" });
    await expect(dialog).toBeHidden();
    await balance(pool.id, "收入入账", start + 19416);
    await page.goto("/#/funds");
    const panel = await tab(page, "工作室运营");
    await reviewProof(panel, category, 4);
    await rowAction(panel, category, /^编\s*辑$/);
    await dialog.getByLabel("金额", { exact: true }).fill("24.80");
    await checkModalSelects(dialog, 3, "inspect");
    const edited = await submit(dialog, /保存修改/, "/cashflows/" + flow.id, 200, info.outputPath("工作室编辑.png"));
    expect(edited).toMatchObject({ flow_no: flow.flow_no, amount: "24.80" });
    await balance(pool.id, "编辑后", start + 2480);
    await rowAction(panel, category, /^删\s*除$/);
    await expect(dialog).toContainText("24.80");
    if (page.viewportSize()!.width <= 640) {
      await expect(dialog.locator(".studio-delete-amount")).toContainText("收入金额¥24.80");
      await expect(dialog.locator(".studio-delete-details dd")).toHaveText([flow.flow_no, flow.occurred_on, pool.name]);
      await expect(dialog.getByText("删除后将重新计算收支合计和账户余额。")).toBeVisible();
      await button(dialog, /^取\s*消$/).click();
      await expect(dialog).toBeHidden();
      await balance(pool.id, "取消删除后", start + 2480);
      await rowAction(panel, category, /^删\s*除$/);
    }
    await submit(dialog, /确认删除/, "/cashflows/" + flow.id, 204, info.outputPath("工作室删除.png"));
    await expect(panel.getByText(flow.flow_no, { exact: true })).toHaveCount(0);
    await balance(pool.id, "删除后", start);
    await audit(flow.flow_no, "CASHFLOW_CREATE", "CASHFLOW_UPDATE", "CASHFLOW_DELETE");
  });
}

async function orderProofs(page: Page, request: APIRequestContext, info: TestInfo) {
  await withRequiredProof(request, "REFUND", async () => {
    const { get, create } = checks(request, info);
    const day = (await get("/finance/overview")).period.as_of;
    const pool = (await get("/pools")).find((item: { is_default: boolean }) => item.is_default);
    const account = "proof-" + crypto.randomUUID().slice(0, 8);
    const order = await create("/orders", {
      order_type: "HS", ...orderParticipant("HS"), trade_date: day,
      account_snapshot: { game_account: account, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
      initial_buy: { amount: "100", pool_id: pool.id, occurred_on: day },
      form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
    });
    const mobile = page.viewportSize()!.width <= 640;
    for (const action of ["资金收支", "返点"]) {
      await page.goto("/#/business/inventory");
      await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
      if (mobile) {
        await page.getByRole("button", { name: new RegExp(order.order_no) }).first().click();
        await page.locator(".inventory-h5-detail").getByRole("button", { name: "操作", exact: true }).click();
        await page.getByRole("menuitem", { name: action }).click();
      } else {
        await page.getByRole("row").filter({ hasText: account }).first().getByRole("button", { name: action, exact: true }).click();
      }
      const dialog = page.getByRole("dialog", { name: new RegExp(action) });
      const rebate = action === "返点";
      if (!rebate) await expect(dialog.locator("strong").filter({ hasText: /^支付凭证$/ })).toBeVisible();
      const amount = rebate ? "10.00" : "23.50";
      await dialog.getByLabel(rebate ? "返点金额" : "金额", { exact: true }).fill(amount);
      if (!rebate) await dialog.getByLabel("收支备注").fill("手续费");
      const post = rebate ? button(dialog, "确认登记")
        : dialog.locator(mobile ? ".h5-form-submit" : ".registration-actions .ant-btn-primary");
      if (!rebate) {
        await post.click();
        await expectProofRequired(dialog);
      }
      await attachProof(dialog, amount);
      const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(rebate ? "/rebates" : "/cashflows"));
      await post.click();
      const saved = await response;
      expect(saved.status(), await saved.text()).toBe(201);
      await page.goto("/#/funds");
      const flows = (await get("/cashflows?order_id=" + order.id)).items.filter((flow: { amount: string }) => flow.amount === amount);
      expect(flows).toHaveLength(1);
      const details = await tab(page, "资金明细");
      await reviewProof(details, flows[0].flow_no);
      if (!mobile) {
        const row = details.getByRole("row").filter({ hasText: flows[0].flow_no });
        const link = row.getByRole("button", { name: order.order_no, exact: true });
        await link.click();
        const detail = page.getByRole("dialog", { name: "订单详情" });
        await expect(detail).toContainText(account);
        await expect(detail).toContainText(order.order_no);
        await detail.getByRole("button", { name: /关闭|Close/ }).first().click();
        await expect(detail).toBeHidden();
        await expect(link).toBeVisible();
      }
    }
    await create("/orders/" + order.id + "/events", {
      event_type: "SELL", amount: "115", pool_id: pool.id, occurred_on: day, operator_user_ids: [1],
    });
  });
}

async function stockDeposit(page: Page, request: APIRequestContext, info: TestInfo) {
  const { get, create } = checks(request, info);
  const before = await get("/finance/overview");
  const day = before.period.as_of;
  const pool = await create("/pools", { name: "在途核对" + Date.now() });
  const party = await create("/counterparties", { display_name: "关联押金" + Date.now(), type: "PEER" });
  // 整个浏览器回归共用临时库，按本次买号、交押金前后的增量核对。
  const order = await create("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: day,
    account_snapshot: { game_account: "stock-deposit-" + Date.now(), game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
    initial_buy: { amount: "3000", pool_id: pool.id, occurred_on: day },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const deposit = await create("/deposits", {
    pool_id: pool.id, amount: "500", paid_on: day, counterparty_id: party.id, source_order_id: order.id, operator_user_ids: [1],
  });
  const current = await get("/finance/overview");
  const cents = (amount: string) => BigInt(amount.replace(".", ""));
  expect(cents(current.in_transit_cost) - cents(before.in_transit_cost)).toBe(300000n);
  expect(cents(current.deposit_held) - cents(before.deposit_held)).toBe(50000n);
  expect(cents(current.available) - cents(before.available)).toBe(-350000n);
  expect(current.total_funds).toBe(before.total_funds);

  await page.goto("/#/funds");
  const panel = await tab(page, "总览");
  const metrics = page.locator(".finance-capital, .h5-funds-capital");
  for (const [label, value] of [["在途成本", current.in_transit_cost], ["押金占用", current.deposit_held]]) {
    const amount = metrics.locator(".ui-stat").filter({ hasText: label }).locator(".ui-money");
    await expect.poll(async () => (await amount.innerText()).replace(/[¥,]/g, "")).toBe(value);
  }
  await expect(panel).not.toContainText(/在途净额|重复押金/);
  const release = await request.post(base + "/deposits/" + deposit.id + "/returns", {
    headers: { ...admin, "Idempotency-Key": crypto.randomUUID() },
    data: { amount: "500", released_on: day, operator_user_ids: [1] },
  });
  expect(release.status(), await release.text()).toBe(200);
  const returned = await get("/finance/overview");
  expect(returned.deposit_held).toBe(before.deposit_held);
  expect(returned.in_transit_cost).toBe(current.in_transit_cost);
  expect(returned.total_funds).toBe(before.total_funds);
  await create("/orders/" + order.id + "/events", {
    event_type: "SELL", amount: "3000", pool_id: pool.id, occurred_on: day, operator_user_ids: [1],
  });
  const sold = await get("/finance/overview");
  expect(sold.in_transit_cost).toBe(before.in_transit_cost);
  expect(sold.available).toBe(before.available);
  expect(sold.total_funds).toBe(before.total_funds);
}

async function deposits(page: Page, request: APIRequestContext, info: TestInfo) {
  const { get, create, balance, audit } = checks(request, info);
  const pool = (await get("/pools")).find((item: { is_default: boolean }) => item.is_default);
  const start = await balance(pool.id, "占用前");
  const dialog = await quickEntry(page, info, "押金", "正在加载资金账户…");
  const party = await create("/counterparties", { display_name: "押金验收" + Date.now(), type: "PEER" });
  const search = dialog.getByRole("combobox", { name: /合作方/ });
  await search.click();
  await search.fill(party.counterparty_no);
  await page.getByTitle(party.counterparty_no + " · " + party.display_name, { exact: true }).click();
  await dialog.getByLabel("占用金额").fill("37");
  await attachProof(dialog, "37.00");
  const post = button(dialog, /^(确认占用|提\s*交)$/);
  await capture(dialog, post, info.outputPath("押金占用.png"));
  const deposit = await submitWithoutReceipt(page, "/api/deposits", post);
  await expect(dialog).toBeHidden();
  const path = "/deposits/" + deposit.id;
  const tag = deposit.counterparty_no;
  expect(tag).toBeTruthy();
  await balance(pool.id, "占用", start - 3700);
  await page.goto("/#/funds");
  const panel = await tab(page, "押金");
  await rowAction(panel, tag, /^编\s*辑$/);
  await dialog.getByLabel("占用金额").fill("40");
  await checkModalSelects(dialog, 6, "inspect");
  const edited = await submit(dialog, /保存修改/, path, 200, info.outputPath("押金编辑.png"));
  expect(edited.paid_amount).toBe("40.00");
  await balance(pool.id, "更正占用", start - 4000);
  await rowAction(panel, tag, /^释\s*放$/);
  await dialog.getByLabel("释放金额").fill("32");
  await attachProof(dialog, "32.00");
  await checkModalSelects(dialog, 1, "inspect");
  const release = button(dialog, "确认释放");
  await capture(dialog, release, info.outputPath("押金释放.png"));
  const partial = await submitWithoutReceipt(page, "/api" + path + "/returns", release, 200);
  expect(partial.remaining_amount).toBe("8.00");
  await expect(dialog).toBeHidden();
  await balance(pool.id, "部分释放", start - 800);
  await rowAction(panel, tag, /登记损失/);
  await dialog.getByLabel("损失金额").fill("8");
  await attachProof(dialog, "8.00");
  await dialog.getByLabel("费用分类").fill("押金扣减");
  await dialog.getByLabel("损失原因").fill("平台扣减剩余押金");
  await checkModalSelects(dialog, 1, "inspect");
  const loss = button(dialog, "确认损失");
  await capture(dialog, loss, info.outputPath("押金损失.png"));
  await submitWithoutReceipt(page, "/api" + path + "/losses", loss, 200);
  await expect(dialog).toBeHidden();
  await balance(pool.id, "损失不重复支出", start - 800);
  const current = (await get("/deposits/page")).items.find((item: { id: number }) => item.id === deposit.id);
  expect(current).toMatchObject({ paid_amount: "40.00", returned_amount: "32.00", lost_amount: "8.00", remaining_amount: "0.00" });
  await audit(deposit.id, "DEPOSIT_CREATE", "DEPOSIT_UPDATE", "DEPOSIT_RELEASE", "DEPOSIT_LOSS");
  const flows = (await get("/cashflows?pool_id=" + pool.id)).items.filter(
    (flow: { source_type: string; source_id: string }) => flow.source_type === "DEPOSIT" && flow.source_id === String(deposit.id));
  expect(flows).toHaveLength(3);
  const details = await tab(page, "资金明细");
  for (const flow of flows) await reviewProof(details, flow.flow_no);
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
  }
}

async function duplicateTransfer(page: Page, request: APIRequestContext, info: TestInfo, dark = false) {
  if (dark) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
  const { get, balance } = checks(request, info);
  const pools: { id: number; name: string }[] = await get("/pools");
  const source = pools.find(pool => pool.name === "利润荷包")!;
  const target = pools.find(pool => pool.name === "投资款荷包")!;
  const amount = (page.viewportSize()!.width <= 640 ? 13 : 12) + (dark ? 10 : 0);
  const before = await balance(source.id, "重复划转前");
  const initial = await balance(target.id, "重复划入前");
  const open = async () => {
    await page.goto("/#/funds");
    await button(await tab(page, "总览"), /^划\s*转$/).click();
    const dialog = page.getByRole("dialog", { name: /^(资金账户)?划转$/ });
    await choose(dialog, "转出资金账户", source.name);
    await choose(dialog, "转入资金账户", target.name);
    await dialog.getByLabel("划转金额").fill(String(amount));
    return dialog;
  };
  const first = await open();
  await submit(first, /^确认划转$/, "/transfers", 201, info.outputPath("首笔划转.png"));
  await expect(first).toBeHidden();
  const second = await open();
  await button(second, "确认划转").click();
  if (dark) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const prompt = page.getByRole("dialog").filter({ hasText: "可能重复登记" });
  const back = button(prompt, "返回核对");
  await expect(back).toBeFocused();
  await expect(page.getByText("资金账户划转已登记")).toHaveCount(0);
  await expect(button(prompt, "确认是另一笔")).toBeInViewport({ ratio: 1 });
  await capture(prompt, back, info.outputPath("可能重复登记.png"));
  await back.press("Enter");
  await expect(prompt).toBeHidden();
  await balance(source.id, "返回核对不再扣款", before - amount * 100);
  await balance(target.id, "返回核对不再入账", initial + amount * 100);
  await button(second, "确认划转").click();
  const confirmed = page.waitForResponse(response => response.url().endsWith("/api/transfers") && response.status() === 201);
  await button(page, "确认是另一笔").click();
  expect((await confirmed).request().headers()["x-duplicate-confirmation"]).toBeTruthy();
  await expect(second).toBeHidden();
  await balance(source.id, "确认另一笔后扣款", before - amount * 200);
  await balance(target.id, "确认另一笔后入账", initial + amount * 200);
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

test.describe("PC 资金中心", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("PC 订单资金收支与返点凭证按流水回看", async ({ page, request }, info) => {
    await orderProofs(page, request, info);
  });
  test("PC 工作室快捷登记失败重试、入账、编辑和删除核对余额与审计", async ({ page, request }, info) => {
    await studio(page, request, info);
  });
  test("PC 在库订单的押金单独统计，退回及售出后资金总额守恒", async ({ page, request }, info) => {
    await stockDeposit(page, request, info);
  });
  test("PC 押金快捷登记、编辑、释放和损失只按实际收支入账", async ({ page, request }, info) => {
    await deposits(page, request, info);
  });
  test("PC 对账核销、差异转校准和更正保留快照与后续流水", async ({ page, request }, info) => {
    await reconciliation(page, request, info);
  });
  test("PC 重复划转返回不记账，确认另一笔只增加一组流水", async ({ page, request }, info) => {
    await duplicateTransfer(page, request, info);
  });
  test("PC 划转双向过账、工资负数结转、奖金扣款与实发核对流水和审计", async ({ page, request }, info) => {
    await transferAndSalary(page, request, info);
  });
  test("PC 资金角色分项授权、快捷入口和打开押金后撤权即时拒绝", async ({ page, request }, info) => {
    await roles(page, request, info);
  });
});

test.describe("H5 资金中心", () => {
  // WebKit 的 Service Worker 会绕过用于模拟资料加载失败和回执丢失的路由。
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  test("H5 订单资金收支与返点凭证按流水回看", async ({ page, request }, info) => {
    await orderProofs(page, request, info);
  });
  test("H5 工作室快捷登记失败重试、入账、编辑和删除核对余额与审计", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await studio(page, request, info);
  });
  test("H5 在库订单的押金单独统计，退回及售出后资金总额守恒", async ({ page, request }, info) => {
    await stockDeposit(page, request, info);
  });
  test("H5 押金快捷登记、编辑、释放和损失只按实际收支入账", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await deposits(page, request, info);
  });
  test("H5 对账核销、差异转校准和更正保留快照与后续流水", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await reconciliation(page, request, info);
  });
  test("H5 重复划转返回不记账，确认另一笔只增加一组流水", async ({ page, request }, info) => {
    await duplicateTransfer(page, request, info);
  });
  test("H5 划转双向过账、工资负数结转、奖金扣款与实发核对流水和审计", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await transferAndSalary(page, request, info);
  });
  test("H5 资金角色分项授权、快捷入口和打开押金后撤权即时拒绝", { tag: "@h5-select" }, async ({ page, request }, info) => {
    await roles(page, request, info);
  });
});

test("PC 深色窄窗重复划转优先聚焦返回核对", async ({ page, request }, info) => {
  // 1440 × 900 桌面在 200% 缩放时提供的 CSS 布局空间。
  await page.setViewportSize({ width: 720, height: 450 });
  await duplicateTransfer(page, request, info, true);
});

test.describe("H5 深色窄屏资金中心", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 680 } });
  test("H5 深色窄屏重复划转可以返回核对和确认另一笔", async ({ page, request }, info) => {
    await duplicateTransfer(page, request, info, true);
  });
});
