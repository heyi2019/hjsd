import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { workflow, button } from "../support/modal-workflows";

async function parties(page: Page, request: APIRequestContext, info: TestInfo, partner: boolean) {
  const { mobile, tag, btn, dialog, tab, send, choose, call, go, click } = workflow(page, request, info);
  const path = partner ? "/counterparties" : "/customers";
  const label = partner ? "合作方" : "客户";
  const name = tag + label;
  const field = partner ? "名称" : "名字";
  const targetName = tag + "目标";
  const target = await call(path, { display_name: targetName, ...(partner && { type: "PEER", source: "E2E" }) });
  const visit = async () => {
    await go("customers");
    if (partner) await tab(/^合作方/);
  };
  await visit();
  await btn(mobile ? "新建" : "新建" + label);
  await dialog.getByLabel(field, { exact: true }).fill(name);
  if (partner) await choose("", false, 1);
  const data = await send("新建" + label, /建\s*档/, path);
  const source = partner ? data : data.customer;
  const id = source.id;
  await expect(dialog).toBeHidden();
  const open = async (search: string, action: string) => {
    await visit();
    if (mobile) {
      await btn(new RegExp(search));
      await btn("操作");
      await click(page.getByRole("menuitem", { name: action, exact: true }));
      return;
    }
    const row = page.locator("tr").filter({ hasText: search }).first();
    if (partner) return btn(action, row);
    if (action === "编辑") {
      await btn("详情", row);
      return btn(action, page.locator(".ant-drawer:visible"));
    }
    await btn("更多客户操作", row);
    await click(button(page.locator(".ant-popover:visible"), action));
  };
  await open(name, "编辑");
  await checkModalSelects(dialog, partner ? 2 : 7, "inspect");
  await dialog.getByLabel(field, { exact: true }).fill(name + "修订");
  await send("编辑" + label, /保\s*存/, path + "/" + id);
  await expect(dialog).toBeHidden();
  expect((await call(path + "/" + id)).display_name).toBe(name + "修订");
  await open(name + "修订", "合并");
  await choose(targetName);
  const reason = dialog.getByLabel("合并原因");
  await click(reason);
  await reason.fill("同一档案重复登记");
  await expect(reason).toHaveValue("同一档案重复登记");
  await send("合并" + label, "确认合并", path + "/" + id + "/merge");
  const after = await call(path + "/" + id);
  expect(after.status).toBe("MERGED");
  expect(after.merged_into_id).toBe(partner ? target.id : target.customer.id);
}

async function leads(page: Page, request: APIRequestContext, info: TestInfo) {
  const { mobile, tag, btn, dialog, tab, send, choose, call, go } = workflow(page, request, info);
  const name = tag + "需求方";
  const customer = (await call("/customers", { display_name: name })).customer;
  const order = await call("/orders", { order_type: "DG", trade_date: "2026-10-17",
    customer_roles: [{ customer_id: customer.id, role: "CONSIGNOR" }], account_snapshot: { game_account: tag, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
    form_extra: { business_responsible_ids: [1] } });
  const visit = async () => { await go("customers"); await tab("客户需求池"); };
  await visit();
  await btn(mobile ? "新建" : "新增需求");
  await choose(name);
  await choose("找号", false, 1);
  await dialog.getByLabel("需求目标").fill(tag + "收号");
  const lead = await send("新增需求", "创建需求", "/leads");
  expect(lead.status).toBe("OPEN");
  const path = "/leads/" + lead.id;
  const open = async (number: string, action: string) => {
    await visit();
    if (mobile) {
      await btn(new RegExp(name));
      await btn(action);
    } else await btn(action, page.locator("tr").filter({ hasText: number }).first());
  };
  await open(lead.lead_no, "关闭");
  await dialog.getByLabel("关闭原因").fill("客户暂停");
  await send("关闭需求", "确认关闭", path + "/close");
  expect((await call(path)).status).toBe("CLOSED");
  await open(lead.lead_no, "编辑");
  await checkModalSelects(dialog, 3, "inspect");
  await dialog.getByLabel("需求目标").fill(tag + "修订");
  await send("编辑需求", "保存资料", path);
  expect((await call(path)).target).toBe(tag + "修订");
  const next = await call("/leads", { customer_id: customer.id, request_type: "FIND_ACCOUNT", target: tag + "成交" });
  await open(next.lead_no, "转单");
  await choose(order.order_no);
  await send("需求转单", "确认转单", "/leads/" + next.id + "/convert");
  expect(await call("/leads/" + next.id)).toMatchObject({ status: "CONVERTED", converted_order_id: order.id });
}

async function chat(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, go, btn, call, dialog, shot } = workflow(page, request, info);
  const name = tag + "交易群";
  const account = tag + "账号";
  const task = await call("/wechat/sync-tasks", { account, device_id: "e2e-device", items: [{
    source_id: tag, name, kind: "GROUP", requested_since: "1970-01-01", requested_until: "2100-01-01T00:00:00Z",
  }] });
  await call("/wechat/sync-tasks/" + task.id + "/items/" + task.items[0].id + "/batches", {
    account, conversation: tag, name, kind: "GROUP",
    messages: [{ server_id: tag, sent_at: Math.floor(Date.now() / 1000), sender: "测试", kind: "text", content: tag + "购买意向" }],
  });
  const visit = async () => {
    await go("workbench/acquisition");
    await btn("查看聊天", page.getByRole("row").filter({ hasText: name }).first());
    await expect(dialog.getByText(tag + "购买意向", { exact: true })).toBeVisible();
  };
  await visit();
  if (page.viewportSize()!.width <= 640) {
    const target = tag + "跟进客户";
    await call("/customers", { display_name: target });
    await checkModalSelects(dialog.locator(".wechat-chat-dialog__customers"), 1, { 关联客户: target });
    const saved = page.waitForResponse(response => response.url().endsWith("/customers") && response.request().method() === "PUT");
    await btn("保存关联", dialog);
    expect((await saved).ok()).toBeTruthy();
    await expect(dialog.getByRole("combobox", { name: "跟进对象" })).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "页码" }).first()).toBeVisible();
    await checkModalSelects(dialog, 4, "inspect");
  }
  const followup = dialog.getByRole("region", { name: "人工跟进" });
  await followup.getByLabel("跟进内容").fill(tag + "跟进记录");
  await shot("微信会话");
  const posted = page.waitForResponse(r => r.url().endsWith("/followups") && r.request().method() === "POST");
  await btn("添加跟进", followup);
  const saved = await posted;
  expect(saved.status(), await saved.text()).toBe(201);
  await expect(followup.getByLabel("跟进内容")).toHaveValue("");
  const records = await call(new URL(saved.url()).pathname.slice(4));
  expect(records.items.filter((r: { note: string }) => r.note === tag + "跟进记录")).toHaveLength(1);
  await expect(followup.getByText(tag + "跟进记录", { exact: true })).toBeVisible();
  await visit();
  await expect(followup.getByText(tag + "跟进记录", { exact: true })).toBeVisible();
}

async function links(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, dialog, call, go, btn, tab, send, choose } = workflow(page, request, info);
  const customer = (await call("/customers", { display_name: tag + "关联客户" })).customer;
  const partner = await call("/counterparties", { type: "PEER", display_name: tag + "关联同行", source: "E2E" });
  const pool_id = (await call("/pools")).find((r: { is_default: boolean }) => r.is_default).id;
  const day = "2026-10-17";
  for (const [type, key, role] of [["HS", "customer_id", "SELLER"], ["TH", "supplier_nickname", "PEER"], ["DG", "customer_id", "CONSIGNOR"]]) {
    const field = (await call("/order-form-fields?order_type_code=" + type)).find((r: { field_key: string }) => r.field_key === key);
    const change = (required: boolean) => call("/order-form-fields/" + field.id, { required }, "PATCH");
    if (field.required) await change(false);
    try {
      const order = await call("/orders", { order_type: type, trade_date: day,
        account_snapshot: { game_password: "test", game_account: tag + type, game_type: "王者荣耀", channel_region: "测试区" },
        form_extra: { business_responsible_ids: [1] } });
      const path = "/orders/" + order.id;
      if (type !== "DG") await call(path + "/events", { event_type: "BUY", amount: "10", pool_id, occurred_on: day, operator_user_ids: [1] });
      await go("business/ledger");
      await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
      if (mobile) await btn(new RegExp(order.order_no));
      await btn(new RegExp("补关联.*" + order.order_no));
      const peer = role === "PEER";
      const target = peer ? partner : customer;
      await choose(target.display_name);
      await send(type + "补关联", "确认关联", path + (peer ? "/counterparty-roles" : "/customer-roles"));
      await expect(dialog).toBeHidden();
      const row = await call(path + "/ledger-row");
      const parties = peer ? row.counterparties : row.customers;
      const linked = parties.filter((r: { role: string }) => r.role === role);
      expect(linked).toHaveLength(1);
      expect(linked[0].id).toBe(target.id);
    } finally {
      if (field.required) await change(true);
    }
  }
  const depositAmount = mobile ? "21.37" : "21.36";
  const deposit = await call("/deposits", { pool_id, amount: depositAmount, paid_on: day, note: tag, operator_user_ids: [1] });
  await go("funds");
  await tab("押金");
  const row = page.locator(`.finance-deposit-records tr[data-row-key="${deposit.id}"]`);
  await expect(row).toContainText(depositAmount);
  if (mobile) await btn("展开详情", row);
  await btn("补关联", row);
  await choose(partner.display_name);
  await send("押金补关联", "确认关联", "/deposits/" + deposit.id + "/counterparty");
  const after = (await call("/deposits/page")).items.find((r: { id: number }) => r.id === deposit.id);
  expect(after).toMatchObject({ counterparty_id: partner.id, paid_amount: depositAmount });
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 三种订单及押金补关联只写入选定档案", ({ page, request }, info) => links(page, request, info));
  test("PC 客户新建编辑与合并回读目标档案", ({ page, request }, info) => parties(page, request, info, false));
  test("PC 合作方新建编辑与合并回读目标档案", ({ page, request }, info) => parties(page, request, info, true));
  test("PC 需求新建关闭编辑和转单回读订单", ({ page, request }, info) => leads(page, request, info));
  test("PC 微信会话保存人工跟进后重新打开", ({ page, request }, info) => chat(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 三种订单及押金补关联只写入选定档案", { tag: "@h5-select" }, ({ page, request }, info) => links(page, request, info));
  test("H5 客户新建编辑与合并回读目标档案", { tag: "@h5-select" }, ({ page, request }, info) => parties(page, request, info, false));
  test("H5 合作方新建编辑与合并回读目标档案", { tag: "@h5-select" }, ({ page, request }, info) => parties(page, request, info, true));
  test("H5 需求新建关闭编辑和转单回读订单", { tag: "@h5-select" }, ({ page, request }, info) => leads(page, request, info));
  test("H5 微信会话保存人工跟进后重新打开", { tag: "@h5-select" }, ({ page, request }, info) => chat(page, request, info));
});
