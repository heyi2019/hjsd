import { defaultWorkspace } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { importWorkbook } from "../support/import-workbook";
import { orderParticipant } from "../support/order-participant";
import { api, workflow } from "../support/modal-workflows";

async function imported(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, settings, call, btn, dialog, send } = workflow(page, request, info);
  const number = (await call("/sequences")).find((r: { prefix: string }) => r.prefix === "DG").next_number;
  const user = await call("/auth/me");
  await settings("订单导入");
  await page.getByRole("radio", { name: "带详情导入" }).check();
  await page.getByRole("checkbox", { name: "订单详情" }).click();
  const buffer = importWorkbook({
    主订单信息: [["业务类型", "入库操作人", "入库时间", "回收价", "提号价"], ["代挂", user.username, "2026-10-17", "", ""]],
    详情信息: [[], [], ["主表行号", "订单备注"], [2, "原备注"]],
  });
  await page.getByLabel("选择订单文件").setInputFiles({
    name: tag + ".xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer,
  });
  await btn("预检文件");
  if (page.viewportSize()!.width <= 640) {
    await btn("编辑");
    await checkModalSelects(dialog, 2, "inspect");
    await btn(/^取\s*消$/, dialog);
    await expect(dialog).toBeHidden();
  }
  await btn("编辑详情");
  await checkModalSelects(dialog, 1, "inspect");
  await dialog.getByLabel("订单备注").fill(tag + "重检备注");
  await send("修改导入行", "保存并重新预检", "/order-imports/preview");
  await expect(dialog).toBeHidden();
  const done = page.waitForResponse(r => r.url().endsWith("/order-imports/execute"));
  await btn("确认导入");
  const response = await done;
  expect(response.ok(), await response.text()).toBeTruthy();
  const list = await call("/orders?keyword=" + number);
  const order = list.items.find((r: { order_no: string }) => r.order_no === number);
  expect(await call("/orders/" + order.id)).toMatchObject({ note: tag + "重检备注", owner_id: user.id });
  const history = (await call("/order-imports/history")).find((r: { file_name: string }) => r.file_name === tag + ".xlsx");
  expect(history.created).toBe(1);
  await call("/order-imports/history/" + history.id + "/revert", {});
  expect((await call("/orders?keyword=" + number)).items).toHaveLength(0);
}

async function signInAs(page: Page, request: APIRequestContext, info: TestInfo, username: string) {
  const { call } = workflow(page, request, info);
  const first = await call("/auth/login", { username, password: "first-pass-1" });
  const change = await request.post(api + "/auth/change-password", { headers: { Authorization: "Bearer " + first.access_token },
    data: { old_password: "first-pass-1", new_password: "second-pass-2" } });
  expect(change.status()).toBe(200);
  const token = (await change.json()).access_token;
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
  await page.route("**/api/**", route => route.continue({ headers: { ...route.request().headers(), Authorization: "Bearer " + token } }));
  return token;
}

async function restricted(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, call, go, btn, click, tab, dialog, shot, choose, send } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const name = tag + "受限";
  const permissions = ["customer.read", "counterparty.read", "lead.read", "lead.close"];
  const role = await call("/roles", { name, permissions });
  const rolePath = "/roles/" + role.code;
  await go(mobile ? "settings/roles" : "settings");
  if (!mobile) await tab("角色与权限");
  const row = page.locator(".roles-panel").getByRole("row").filter({ hasText: name });
  await btn(/^编\s*辑$/, row);
  const editor = page.getByRole("region", { name: "编辑角色" });
  await editor.getByText("全部权限", { exact: true }).click();
  await expect(editor.getByRole("checkbox")).toHaveCount(136);
  for (const label of ["新建合作方", "使用 AI 找号", "使用微博铺货"]) {
    await click(editor.getByText(label, { exact: true }));
    await expect(editor.getByRole("checkbox", { name: label, exact: true })).toBeChecked();
  }
  await shot("工作台授权", editor.getByRole("group", { name: "工作台" }));
  await editor.getByRole("group", { name: "客户中心" }).scrollIntoViewIfNeeded();
  await shot("角色授权", editor);
  const saved = page.waitForResponse(r => r.url().endsWith(rolePath) && r.request().method() === "PUT");
  await btn(/^保\s*存$/, editor);
  const result = await saved;
  expect(result.status()).toBe(200);
  expect((await result.json()).permissions.sort()).toEqual([...permissions, "counterparty.create", "ai-finder.use", "weibo.use"].sort());

  const username = "acl_" + crypto.randomUUID().slice(0, 7);
  await call("/users", { username, display_name: username, password: "first-pass-1", role: role.code, owner_scope: "ALL", team_ids: [team.id] });
  const leadName = tag + "委托";
  const customer = (await call("/customers", { display_name: leadName })).customer;
  const lead = await call("/leads", { customer_id: customer.id, request_type: "FIND_ACCOUNT", target: tag + "需求" });
  await signInAs(page, request, info, username);
  await go("workbench");
  const finder = page.getByRole("button", { name: "AI 找号", exact: true });
  await expect(finder.first()).toBeVisible();
  await go("customers");
  const create = (entity: string) => page.getByRole("button", { name: mobile ? "新建" : "新建" + entity, exact: true });
  await expect(page.getByRole("tab", { name: /^合作方/ }).first()).toBeVisible();
  await expect(create("客户")).toHaveCount(0);
  await tab("客户需求池");
  if (mobile) await btn(new RegExp(leadName));
  const actions = mobile ? page : page.locator("tr").filter({ hasText: lead.lead_no }).first();
  await expect(actions.getByRole("button", { name: "转单", exact: true })).toHaveCount(0);
  await btn("关闭", actions);
  await dialog.getByLabel("关闭原因").fill("仅授权关闭");
  await send("仅授权关闭需求", "确认关闭", "/leads/" + lead.id + "/close");
  expect((await call("/leads/" + lead.id)).status).toBe("CLOSED");
  await go("customers");
  await tab(/^合作方/);
  await click(create("合作方").first());
  await dialog.getByLabel("名称", { exact: true }).fill(tag);
  await choose("", false, 1);
  await call(rolePath, { name, permissions }, "PUT");
  const denied = page.waitForResponse(r => r.url().endsWith("/counterparties") && r.request().method() === "POST");
  await btn(/建\s*档/, dialog);
  expect((await denied).status()).toBe(403);
  await expect(dialog.getByRole("alert").first()).toBeVisible();
  await shot("撤权拒绝");
  expect((await call("/counterparties/page?keyword=" + encodeURIComponent(tag))).items).toHaveLength(0);
  await go("customers");
  await tab(/^合作方/);
  await expect(create("合作方")).toHaveCount(0);
  await go("workbench");
  await expect(page.getByText("工作台", { exact: true }).first()).toBeVisible();
  await expect(finder).toHaveCount(0);
}

async function organizationGrants(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, call, go, btn, tab, click, shot, settings } = workflow(page, request, info);
  const name = tag + "授权管理";
  const workspace = await defaultWorkspace(request);
  const technician = await call("/roles", { name, permissions: ["role.create", "role.manage", "order.read"] });
  const username = "mgr_" + crypto.randomUUID().slice(0, 8);
  await call("/users", { username, display_name: username, password: "first-pass-1", role: technician.code, owner_scope: "ALL", team_ids: [workspace.id] });
  const token = await signInAs(page, request, info, username);
  const configure = (permissions: string[]) => call("/roles/" + technician.code, { name, permissions }, "PUT");
  await go(mobile ? "settings/roles" : "settings");
  if (!mobile) await tab("角色与权限");
  await btn(/^新\s*增$/, page.locator(".roles-panel"));
  const editor = page.getByRole("region", { name: "新增角色" });
  await editor.getByText("全部权限", { exact: true }).click();
  await expect(editor.getByRole("checkbox")).toHaveCount(1);
  await editor.getByLabel("角色名称").fill(tag + "台账");
  await click(editor.getByRole("checkbox", { name: "查看订单台账" }));
  await shot("受托角色", editor);
  const saved = page.waitForResponse(r => r.url().endsWith("/roles") && r.request().method() === "POST");
  await btn(/^保\s*存$/, editor);
  const created = await saved;
  expect(created.status()).toBe(201);
  const code = (await created.json()).code;
  await configure(["user.manage", "order.read"]);
  await settings("人员与团队", mobile ? "用户管理" : undefined);
  await btn(/^新\s*增$/, page.locator(".organization-panel"));
  const form = page.locator(".organization-create-editor:visible");
  const target = "worker_" + crypto.randomUUID().slice(0, 7);
  await form.getByLabel("用户名", { exact: true }).fill(target);
  await form.getByLabel("姓名", { exact: true }).fill(tag);
  await form.locator('input[type="password"]').fill("password-test-123");
  await expect(form.getByRole("combobox")).toHaveCount(1);
  await form.locator(".ant-select-selector").first().click();
  await click(page.locator(".ant-select-item-option-content").filter({ hasText: tag + "台账" }).first());
  await shot("受托建号", form);
  const result = page.waitForResponse(r => r.url().endsWith("/users") && r.request().method() === "POST");
  await btn(/^保\s*存$/, form);
  const user = await result;
  expect(user.status()).toBe(201);
  const unassigned = await user.json();
  expect(unassigned).toMatchObject({ username: target, role: code, owner_scope: "SELF", pool_ids: [], team_ids: [] });
  // 委派建号不得自动授予团队归属。由管理员明确分配后，工作室受托人才可启停该账号。
  const assigned = await call("/users/" + unassigned.id, { expected_revision: unassigned.revision, team_ids: [workspace.id] }, "PATCH");
  expect(assigned.team_ids).toEqual([workspace.id]);
  await configure(["user.status", "order.read"]);
  await settings("人员与团队", mobile ? "用户管理" : undefined);
  const row = page.locator("tr").filter({ hasText: target }).first();
  await expect(row.getByRole("button", { name: "编辑" })).toHaveCount(0);
  await btn(/停\s*用/, row);
  const status = page.waitForResponse(r => r.url().includes("/users/") && r.request().method() === "PATCH");
  await btn("确认停用");
  expect((await status).status()).toBe(200);
  await expect(row.getByRole("button", { name: /启\s*用/ })).toBeVisible();
  await configure(["team.create"]);
  await settings("人员与团队", mobile ? "团队管理" : undefined);
  // 已绑定工作室的委派账号不能跨团队创建新工作室。
  await expect(page.locator(".organization-panel")).toBeVisible();
  await expect(page.locator(".organization-panel").getByRole("button", { name: /^新\s*增$/ })).toHaveCount(0);
  const teamName = tag + "团队";
  const denied = await request.post(api + "/teams", {
    headers: { Authorization: "Bearer " + token }, data: { name: teamName },
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ message: "无权新增团队" });
  const team = await call("/teams", { name: teamName });
  expect(team.name).toBe(teamName);
  // 还原本用例创建前的可选工作室集合，避免干扰同一分片后续的登录流程。
  const retired = await call("/teams/" + team.id, { is_active: false }, "PATCH");
  expect(retired.is_active).toBe(false);
  await expect(page.getByRole("button", { name: /停\s*用/ })).toHaveCount(0);
}

async function retainOrderOnDeactivation(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, call, go, tab, btn, dialog, shot } = workflow(page, request, info);
  const workspace = await defaultWorkspace(request);
  const username = "retain_" + crypto.randomUUID().slice(0, 8);
  const limited = await call("/roles", { name: "受限" + tag, permissions: ["release.read"] });
  const member = (login: string, role: string) => call("/users", {
    username: login, display_name: tag, password: "first-pass-1", role, owner_scope: "SELF", team_ids: [workspace.id],
  });
  const suffix = username.slice(-8);
  const blocked = await member("blocked_" + suffix, limited.code);
  const recipient = await member("allowed_" + suffix, "OPERATOR");
  const employee = await member(username, "OPERATOR");
  const orderData = (account: string, owner: number) => ({
    order_type: "HS", ...orderParticipant("HS"), owner_id: owner, trade_date: "2026-10-17",
    account_snapshot: { game_type: "王者荣耀", channel_region: "测试区", game_account: account, game_password: "E2E-pass" },
    form_extra: { business_responsible_ids: [owner] },
  });
  const createOrder = (account: string, owner = employee.id) => call("/orders", orderData(account, owner));
  const denied = await request.post(api + "/orders", {
    headers: { "X-Dev-User": "admin", "Idempotency-Key": crypto.randomUUID() },
    data: { ...orderData(username, employee.id), owner_id: blocked.id },
  });
  expect(denied.status(), await denied.text()).toBe(422);
  expect((await denied.json()).message).toContain("订单负责人");
  const order = await createOrder(username);
  expect(order.owner_id).toBe(employee.id);
  await go(mobile ? "settings/organization/users" : "settings");
  if (!mobile) await tab("人员与团队");
  const row = page.locator(mobile ? ".h5-record" : "tr").filter({ hasText: username }).first();
  const openHandover = async (count: number) => {
    await btn(/停\s*用/, row);
    await btn("确认停用", page.locator(".ant-popconfirm:visible"));
    await expect(dialog).toContainText(count + " 笔在途订单");
    await dialog.locator(".ant-select").first().click();
    const options = page.locator(".ant-select-item-option-content:visible");
    await expect(options.filter({ hasText: "allowed_" + suffix })).toBeVisible();
    await expect(options.filter({ hasText: "blocked_" + suffix })).toHaveCount(0);
    const note = dialog.getByLabel(/保留说明/);
    await options.filter({ hasText: "allowed_" + suffix }).click();
    await expect(note).toBeDisabled();
    await dialog.locator(".ant-select-clear").click();
    await expect(note).toBeEnabled();
    await note.fill("保留历史订单归属");
    await expect(dialog.getByRole("combobox", { name: "交接人" })).toBeDisabled();
  };
  const confirmHandover = async () => {
    const updated = page.waitForResponse(r => r.url().endsWith("/users/" + employee.id) && r.request().method() === "PATCH");
    await btn("确认停用", dialog);
    return updated;
  };
  await openHandover(1);
  // 模拟旧客户端绕过页面互斥，服务端也必须拒绝，原弹窗仍可继续办理。
  const conflict = await request.patch(api + "/users/" + employee.id, {
    headers: { "X-Dev-User": "admin", "Idempotency-Key": crypto.randomUUID() },
    data: { is_active: false, handover_user_id: recipient.id, handover_note: "保留原负责人" },
  });
  expect(conflict.status()).toBe(422);
  expect((await conflict.json()).message).toContain("交接人和保留说明只能填写一项");
  expect((await call("/orders/" + order.id)).owner_id).toBe(employee.id);
  // 另一个操作人在管理员预览后为同一员工新增订单。旧方案不能覆盖未展示的订单。
  const incoming = await createOrder(username + "_new");
  const stale = await confirmHandover();
  expect(stale.status(), await stale.text()).toBe(422);
  await expect(dialog).toContainText("在途订单范围已变化");
  expect((await call("/users")).find((u: { id: number }) => u.id === employee.id).is_active).toBe(true);
  await shot("交接范围变化", dialog);
  await btn(/取\s*消/, dialog);
  await btn("放弃修改", dialog);
  await expect(dialog).toBeHidden();
  await openHandover(2);
  await shot("在途订单处理", dialog);
  const response = await confirmHandover();
  expect(response.status(), await response.text()).toBe(200);
  expect((await response.json()).is_active).toBe(false);
  await expect(row.getByRole("button", { name: /启\s*用/ })).toBeVisible();
  // 模拟旧客户端在停用完成后重放交接请求，不能把已确认的保留改为转交。
  const replay = await request.patch(api + "/users/" + employee.id, {
    headers: { "X-Dev-User": "admin", "Idempotency-Key": crypto.randomUUID() },
    data: { is_active: false, handover_user_id: recipient.id },
  });
  expect(replay.status()).toBe(422);
  expect((await replay.json()).message).toContain("用户已停用");
  const saved = (await call("/users")).find((u: { id: number }) => u.id === employee.id);
  expect(saved).toMatchObject({ is_active: false, handover_user_id: null, handover_note: "保留历史订单归属" });
  expect((await call("/orders/" + order.id)).owner_id).toBe(employee.id);
  expect((await call("/orders/" + incoming.id)).owner_id).toBe(employee.id);

  // 确认前最后一单取消。旧方案失效，重新停用时无需交接。
  const last = await createOrder(username + "_last", recipient.id);
  const otherRow = page.locator(mobile ? ".h5-record" : "tr").filter({ hasText: "allowed_" + suffix }).first();
  const stop = async () => {
    await btn(/停\s*用/, otherRow);
    await btn("确认停用", page.locator(".ant-popconfirm:visible"));
  };
  await stop();
  await expect(dialog).toContainText("1 笔在途订单");
  await dialog.getByLabel(/保留说明/).fill("过期保留说明");
  await call("/orders/" + last.id + "/cancel", { reason: "客户撤回" });
  await btn("确认停用", dialog);
  await expect(dialog).toContainText("在途订单范围已变化");
  await btn(/取\s*消/, dialog);
  await btn("放弃修改", dialog);
  await expect(dialog).toBeHidden();
  for (const fields of [{ handover_note: "旧版保留" }, { handovers: [] }]) {
    const rejected = await request.patch(api + "/users/" + recipient.id, {
      headers: { "X-Dev-User": "admin", "Idempotency-Key": crypto.randomUUID() },
      data: { is_active: false, ...fields },
    });
    expect(rejected.status()).toBe(422);
    expect((await rejected.json()).details.active_order_count).toBe(0);
  }
  await stop();
  await expect(otherRow.getByRole("button", { name: /启\s*用/ })).toBeVisible();
  const stopped = (await call("/users")).find((u: { id: number }) => u.id === recipient.id);
  expect(stopped).toMatchObject({ is_active: false, handover_user_id: null, handover_note: null });
}

async function invalidColumnMark(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, btn, click } = workflow(page, request, info);
  await settings("配置中心", "列表字段");
  await btn("列表偏好");
  const chooseSecond = async (name: string) => {
    const control = page.locator(".list-view-editor .ant-select").filter({ has: page.getByRole("combobox", { name }) });
    await click(control.locator(".ant-select-selector"));
    const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
    await click(options.nth(1));
    await expect(options).toHaveCount(0);
  };
  await chooseSecond("颜色标记");
  const trigger = page.getByLabel("标记触发值", { exact: true });
  await expect(trigger).toBeVisible();
  await chooseSecond("配置列");
  await expect(trigger).toBeHidden();
  await btn("保存列表偏好");
  const warning = page.locator(".list-view-editor .ant-alert");
  await expect(warning).toContainText("标记条件");
  await expect(trigger).toBeVisible();
  await trigger.fill("修正");
  await expect(warning).toHaveCount(0);
  await btn(/取\s*消/, page.locator(".list-view-editor"));
}

async function listPreferences(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, btn, mobile, click } = workflow(page, request, info);
  const open = async () => {
    await settings("配置中心", "列表字段");
    await btn("列表偏好");
  };
  await open();
  const width = page.getByLabel("列宽（像素）", { exact: true });
  const value = mobile ? "179" : "183";
  await width.fill(value);
  await width.blur();
  const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/view"));
  await btn("保存列表偏好");
  expect((await saved).ok()).toBeTruthy();
  await open();
  await expect(width).toHaveValue(value);
  await page.route("**/api/list-columns/*/view", route => route.fulfill({
    status: 409, json: { message: "列表配置版本已变化" },
  }), { times: 1 });
  await btn("保存列表偏好");
  await expect(page.locator(".list-view-editor .ant-alert")).toBeVisible();
  await btn(/取\s*消/, page.locator(".list-view-editor"));
  await expect(page.locator(".list-columns-panel .ant-alert")).toHaveCount(0);
  await page.route("**/api/list-columns/custom-fields", route => route.fulfill({
    json: ["HS", "TH"].map(scope => ({
      scope, scope_label: scope === "HS" ? "回收" : "提号", field_key: "vip", field_type: "TEXT",
      label: "会员等级", options: [],
    })),
  }), { times: 1 });
  await btn("新增列");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("新增自定义列")).toBeVisible();
  await click(dialog.locator(".list-columns__add-fields .ant-select-selector"));
  await click(page.locator(".list-column-field-pop").getByText("会员等级（提号）", { exact: true }));
  await expect(dialog.getByLabel("自定义列列名")).toHaveAttribute("placeholder", "会员等级");
}

async function formConditions(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click } = workflow(page, request, info);
  await page.route("**/api/order-form-fields/section-labels?*", route =>
    route.fulfill({ json: { EXTRA: "资料补录" } }));
  await page.route("**/api/order-form-fields?*", async route => {
    const response = await route.fetch();
    const [base] = await response.json();
    await route.fulfill({ response, json: [
      { ...base, field_key: "source", label: "来源类型", field_type: "SELECT",
        options: [{ value: "old", label: "历史来源", disabled: true }] },
      { ...base, id: -2, section: undefined, field_key: "memo", label: "补充说明", required: false,
        required_when: { field: "source", op: "eq", values: ["old"], join: "any",
          second: { field: "source", op: "eq", values: ["gone"] } } },
    ] });
  });
  await settings("配置中心");
  if (mobile) {
    await link("字段配置");
    await link("表单字段");
    await click(page.getByRole("row", { name: /编辑补充说明/ }).getByRole("button", { name: "更多字段" }));
  } else await btn("表单字段");
  const memo = page.getByRole("row", { name: /编辑补充说明/ });
  await expect(memo.getByText("资料补录", { exact: true })).toBeVisible();
  await expect(page.getByLabel("条件_memo")).toBeVisible();
  await expect(page.getByLabel("条件_memo")).toHaveText("条件必填：来源类型 等于 历史来源 或 来源类型 等于 gone");
}

async function layoutOrder(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click, call, tag } = workflow(page, request, info);
  const device = mobile ? "h5" : "pc";
  const other = mobile ? "pc" : "h5";
  const url = "/order-form-fields/device-layouts?order_type_code=HS";
  const before = await call(url);
  const add = (index: number) => call("/order-form-fields", {
    order_type_code: "HS", field_key: "layout_" + tag.slice(-5) + "_" + index,
    field_type: "TEXT", label: tag + index, section: "EXTRA", sort_order: (mobile ? 900 : 800) + index,
  });
  const first = await add(1);
  const second = await add(2);
  const openLayout = async () => {
    await settings("配置中心");
    if (mobile) {
      await link("字段配置");
      await link("表单字段");
    } else await btn("表单字段");
    await click(page.getByText(device.toUpperCase() + " 布局", { exact: true }));
  };
  await openLayout();
  const rows = page.locator(".device-layout-editor__row span").filter({ hasText: tag });
  await expect(rows).toHaveText([first.label, second.label]);
  await btn("上移" + second.label);
  await expect(rows).toHaveText([second.label, first.label]);
  await btn("保存" + device.toUpperCase() + "布局");
  await expect(page.getByText(device.toUpperCase() + " 布局已保存")).toBeVisible();
  const saved = await call(url);
  expect(saved[device].sections.EXTRA.field_order.filter((id: number) => [first.id, second.id].includes(id)))
    .toEqual([second.id, first.id]);
  expect(saved[other]).toEqual(before[other]);
  await openLayout();
  await expect(rows).toHaveText([second.label, first.label]);
}

async function copySource(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click, call, tag } = workflow(page, request, info);
  const add = (suffix: string) => call("/order-form-fields", {
    order_type_code: "HS", field_key: "copy_" + tag.slice(-5) + "_" + suffix,
    field_type: "TEXT", label: tag + suffix, section: "EXTRA",
  });
  const source = await add("source");
  const target = await add("target");
  await settings("配置中心");
  if (mobile) {
    await link("字段配置");
    await link("表单字段");
  } else await btn("表单字段");
  await btn("编辑" + target.label);
  const selector = page.locator(".ant-select").filter({ has: page.locator('input[id$="copy_from"]') });
  await click(selector.locator(".ant-select-selector"));
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
  await expect(options.filter({ hasText: source.label })).toBeVisible();
  await expect(options.filter({ hasText: target.label })).toHaveCount(0);
  await click(options.filter({ hasText: source.label }));
  await expect(selector).toContainText(source.label);
  await btn("保存字段");
  await expect.poll(async () => {
    const fields = await call("/order-form-fields?order_type_code=HS");
    return fields.find((field: { id: number }) => field.id === target.id)?.input_rules?.copy_from;
  }).toBe(source.field_key);
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 组织委派按授权创建和停用受限账号，跨团队建组由管理员执行", ({ page, request }, info) => organizationGrants(page, request, info));
  test("PC 停用有在途单的员工时填写保留说明并保持订单归属", ({ page, request }, info) => retainOrderOnDeactivation(page, request, info));
  test("PC 自动带入来源排除自身并保存文本字段键", ({ page, request }, info) => copySource(page, request, info));
  test("PC 表单布局调序保存刷新并保留另一端配置", ({ page, request }, info) => layoutOrder(page, request, info));
  test("PC 表单条件回显停用名称和已删除编码", ({ page, request }, info) => formConditions(page, request, info));
  test("PC 列表偏好跨列校验回到未填写触发值的列", ({ page, request }, info) => invalidColumnMark(page, request, info));
  test("PC 列表偏好保存回显，取消编辑清除错误并打开新增列", ({ page, request }, info) => listPreferences(page, request, info));
  test("PC 修改导入行并重新预检后入库和撤回", { tag: "@core" }, ({ page, request }, info) => imported(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 自定义角色分项授权后会话中撤权拦截保存", ({ page, request }, info) => restricted(page, request, info));
  test("H5 自动带入来源排除自身并保存文本字段键", ({ page, request }, info) => copySource(page, request, info));
  test("H5 表单布局调序保存刷新并保留另一端配置", ({ page, request }, info) => layoutOrder(page, request, info));
  test("H5 表单条件回显停用名称和已删除编码", ({ page, request }, info) => formConditions(page, request, info));
  test("H5 列表偏好跨列校验回到未填写触发值的列", ({ page, request }, info) => invalidColumnMark(page, request, info));
  test("H5 列表偏好保存回显，取消编辑清除错误并打开新增列", ({ page, request }, info) => listPreferences(page, request, info));
  test("H5 修改导入行并重新预检后入库和撤回", ({ page, request }, info) => imported(page, request, info));
  test("H5 停用有在途单的员工时填写保留说明并保持订单归属", ({ page, request }, info) => retainOrderOnDeactivation(page, request, info));
});
