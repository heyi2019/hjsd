import { defaultWorkspace } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { importWorkbook } from "../support/import-workbook";
import { api, workflow } from "../support/modal-workflows";


async function references(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, settings, call, btn, dialog, send } = workflow(page, request, info);
  const current = await call("/business-dictionary");
  await settings("业务字典");
  await btn("编辑");
  await dialog.getByRole("textbox").first().fill(tag + "字典说明");
  const saved = await send("业务字典说明", /保\s*存/, "/business-dictionary");
  try {
    expect(Object.values((await call("/business-dictionary")).overrides)).toContain(tag + "字典说明");
  } finally {
    await call("/business-dictionary", { overrides: current.overrides, expected_revision: saved.revision }, "PUT");
  }
  for (const [title, path] of [["资金账户", "/pools"], ["业务类型", "/order-types"]]) {
    await settings("配置中心", title);
    if (path === "/pools") {
      await expect(page.getByRole("tab", { name: "账户类型", exact: true })).toHaveCount(0);
      await expect(page.getByRole("columnheader", { name: "类型", exact: true })).toHaveCount(0);
      expect((await call(path)).every((row: object) => !("pool_type" in row))).toBeTruthy();
    }
    await btn("编辑");
    if (path === "/pools") await expect(dialog.getByRole("combobox", { name: /类型/ })).toHaveCount(0);
    const input = dialog.getByLabel("名称", { exact: true });
    await expect(input).not.toHaveValue("");
    const before = await input.inputValue();
    await input.fill(tag + title);
    const row = await send("编辑" + title, /保\s*存/, new RegExp(path + "/[0-9]+$"));
    await expect(dialog).toBeHidden();
    const read = async () => (await call(path)).find((r: { id: number }) => r.id === row.id);
    expect((await read()).name).toBe(tag + title);
    await btn("编辑", page.locator("tr").filter({ hasText: tag + title }).first());
    await input.fill(before);
    await send("恢复" + title, /保\s*存/, path + "/" + row.id);
    expect((await read()).name).toBe(before);
  }
}

async function columns(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, settings, call, btn, dialog, send, choose } = workflow(page, request, info);
  const key = "ui_" + crypto.randomUUID().slice(0, 7);
  for (const scope of ["HS", "TH"]) {
    await call("/order-form-fields", { order_type_code: scope, field_key: key, label: tag + scope, field_type: "TEXT" });
  }
  await settings("配置中心", "列表字段");
  await btn("新增列");
  await choose(tag + "HS");
  await dialog.getByLabel("自定义列列名").fill(tag + "列");
  const saved = await send("新增列", "确认新增", "/list-columns/LEDGER/custom");
  const column = (rows: { label: string; source_scope: string }[]) => rows.find(col => col.label === tag + "列");
  expect(column(saved.columns)?.source_scope).toBe("HS");
  await expect(dialog).toBeHidden();
  await btn(new RegExp("指定来源_.*" + key));
  await choose(tag + "TH");
  await send("指定字段来源", "确认来源", /\/list-columns\/LEDGER\/custom\/.+\/source$/);
  const list = (await call("/list-columns")).find((r: { code: string }) => r.code === "LEDGER");
  expect(column(list.columns)?.source_scope).toBe("TH");
}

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
  expect((await call("/orders/" + order.id)).note).toBe(tag + "重检备注");
  const history = (await call("/order-imports/history")).find((r: { file_name: string }) => r.file_name === tag + ".xlsx");
  expect(history.created).toBe(1);
  await call("/order-imports/history/" + history.id + "/revert", {});
  expect((await call("/orders?keyword=" + number)).items).toHaveLength(0);
}

async function users(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, settings, call, btn, dialog, send } = workflow(page, request, info);
  const username = "staff_" + crypto.randomUUID().slice(0, 6);
  const user = await call("/users", { username, display_name: tag, password: "initial-test-987", role: "VIEWER" });
  await settings("人员与团队", mobile ? "用户管理" : undefined);
  const row = page.locator("tr").filter({ hasText: username }).first();
  await btn("编辑", row);
  await dialog.getByLabel("姓名", { exact: true }).fill(tag + "改名");
  await send("编辑用户", /确\s*定/, "/users/" + user.id);
  await expect(dialog).toBeHidden();
  expect((await call("/users")).find((u: { id: number }) => u.id === user.id).display_name).toBe(tag + "改名");
  await btn("重置密码", row);
  await dialog.getByLabel("新密码", { exact: true }).fill("changed-test-987");
  await send("重置密码", /确\s*定/, "/users/" + user.id + "/reset-password");
  const login = (password: string) => request.post(api + "/auth/login", { data: { username, password } });
  const session = await login("changed-test-987");
  expect(session.status()).toBe(200);
  const me = await request.get(api + "/auth/me", { headers: { Authorization: "Bearer " + (await session.json()).access_token } });
  expect((await me.json()).must_change_password).toBe(true);
}

async function delegatedUsers(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, settings, call, btn, dialog, send } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const manager = await call("/roles", { name: tag + "人员维护", permissions: ["user.update", "user.reset-password"] });
  const restricted = await call("/roles", { name: tag + "试用", permissions: [] });
  const username = "desk_" + crypto.randomUUID().slice(0, 7);
  const target = "trial_" + crypto.randomUUID().slice(0, 7);
  await call("/users", { username, display_name: tag, password: "first-pass-1", role: manager.code, owner_scope: "ALL", team_ids: [team.id] });
  const user = await call("/users", { username: target, display_name: tag + "试用", role: restricted.code, password: "initial-test-987", team_ids: [team.id] });
  await signInAs(page, request, info, username);
  await settings("人员与团队", mobile ? "用户管理" : undefined);
  const row = page.locator("tr").filter({ hasText: target }).first();
  await btn("编辑", row);
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(dialog.getByLabel("手机号")).toHaveCount(0);
  await dialog.getByLabel("姓名", { exact: true }).fill(tag + "改名");
  const changed = await send("授权改名", /确\s*定/, "/users/" + user.id);
  expect(changed).toMatchObject({ role: restricted.code, display_name: tag + "改名" });
  await expect(dialog).toBeHidden();
  await btn("重置密码", row);
  await dialog.getByLabel("新密码", { exact: true }).fill("reset-test-987");
  await send("授权重置", /确\s*定/, "/users/" + user.id + "/reset-password");
  expect((await call("/auth/login", { username: target, password: "reset-test-987" })).access_token).toBeTruthy();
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

async function account(page: Page, request: APIRequestContext, info: TestInfo) {
  const { mobile, call, go, btn, link, shot, dialog } = workflow(page, request, info);
  const username = "profile_" + crypto.randomUUID().slice(0, 7);
  await call("/users", { username, display_name: username, password: "first-pass-1", role: "OPERATOR" });
  const login = (password: string) => call("/auth/login", { username, password });
  const token = await signInAs(page, request, info, username);
  await go(mobile ? "me" : "workbench");
  if (mobile) await link("用户中心");
  else await btn("用户中心");
  const root = mobile ? page.locator("#root") : dialog;
  await expect(root).toContainText(username);
  await shot("用户中心", root);
  if (mobile) await link("修改密码");
  const form = page.locator("form").filter({ has: page.getByLabel("确认新密码", { exact: true }) });
  await form.getByLabel("当前密码", { exact: true }).fill("second-pass-2");
  await form.getByLabel("新密码", { exact: true }).fill("third-pass-3");
  await form.getByLabel("确认新密码", { exact: true }).fill("third-pass-3");
  const pending = page.waitForResponse(r => r.url().endsWith("/auth/change-password"));
  await btn("修改密码", form);
  expect((await pending).status()).toBe(200);
  expect((await login("third-pass-3")).access_token).toBeTruthy();
  const stale = await request.get(api + "/auth/me", { headers: { Authorization: "Bearer " + token } });
  expect(stale.status()).toBe(401);
}

async function version(page: Page, request: APIRequestContext, info: TestInfo) {
  const { mobile, call, go, btn, shot, dialog } = workflow(page, request, info);
  const version = (await call("/health")).app_version;
  const platform = mobile ? "h5" : "pc";
  const endpoint = "/auth/release-acknowledgement";
  const read = () => call(endpoint + "?version=" + version + "&platform=" + platform);
  await page.route("**/release-info/" + version + ".json", route => route.fulfill({ json: {
    version, published_at: "2026-12-10T18:00:00+08:00",
  } }));
  await go("workbench");
  await btn("查看完整更新记录", dialog);
  await shot("版本更新", dialog);
  expect((await read()).acknowledged).toBe(false);
  await btn("我知道了", dialog);
  await expect(dialog).toBeHidden();
  expect((await read()).acknowledged).toBe(true);
  await page.reload();
  await expect(page.getByRole("button", { name: "AI 找号" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "我知道了" })).toHaveCount(0);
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

async function independentGrants(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, go, call, shot, settings, mobile, btn, link } = workflow(page, request, info);
  const name = tag + "独立权限";
  const role = await call("/roles", { name, permissions: ["payroll.read"] });
  const username = "isolated_" + crypto.randomUUID().slice(0, 8);
  await call("/users", { username, display_name: username, password: "first-pass-1", role: role.code, owner_scope: "SELF", team_ids: [(await defaultWorkspace(request)).id] });
  await signInAs(page, request, info, username);
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400) errors.push(path + " " + response.status());
  });
  page.on("request", req => requests.push(new URL(req.url()).pathname));
  const configure = (permissions: string[]) => call("/roles/" + role.code, { name, permissions }, "PUT");
  for (const [grants, route, label, endpoint] of [
    [["payroll.read"], "funds", "工资发放", "/payroll/periods/"],
    [["order.read"], "business", "订单台账", "/orders"],
    [["inventory.read", "inventory.export"], "business", "库存中心", "/stocks/inventory/ledger"],
    [["installment.read"], "business", "分期与回款", "/installments"],
    [["finance.overview.read"], "funds", "总览", "/finance/overview"],
    [["finance.center", "cashflow.read"], "funds", "资金明细", "/cashflows"],
    [["finance.center", "deposit.read", "deposit.post"], "funds", "押金", "/deposits/page"],
    [["studio.read", "studio.create"], "funds", "工作室运营", "/cashflows/studio-summary"],
    [["reconciliation.read"], "funds", "对账", "/reconciliations"],
  ] as const) {
    await page.goto("about:blank");
    await configure([...grants]);
    requests.length = 0;
    const ready = page.waitForResponse(response => new URL(response.url()).pathname.startsWith("/api" + endpoint) && response.status() === 200);
    await go(route);
    const tabs = page.locator(".ui-center-tabs:visible").first().getByRole("tab");
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText(label);
    await ready;
    if (label !== "总览") expect(requests).not.toContain("/api/finance/overview");
    if (mobile && (label === "订单台账" || label === "库存中心")) await btn("筛选");
    if (label === "订单台账") await expect(page.getByRole("button", { name: /新建订单|导出/ })).toHaveCount(0);
    if (label === "库存中心") await expect(page.getByRole("button", { name: "导出", exact: true }).first()).toBeVisible();
    await shot(label, page.locator("body"));
    expect.soft(errors.splice(0), label).toEqual([]);
  }
  await configure(["policy.read"]);
  if (mobile) {
    await settings("配置中心");
    await link("业务规则");
    await link("分润规则");
  } else await settings("配置中心", "分润规则");
  await expect(page.getByText(mobile ? "分润规则" : "已配置分润规则", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /新增有效期|保存起算日期/ })).toHaveCount(0);
  await shot("分润只读", page.locator("body"));
  await configure(["schedule.manage"]);
  if (mobile) {
    await settings("配置中心");
    await link("工作台与偏好");
    await link("欢迎语与背景");
  } else await settings("配置中心", "欢迎语与背景");
  await expect(page.getByRole("button", { name: "保存设置" })).toBeVisible();
  await shot("欢迎语与背景", page.locator("body"));
  await configure(["artwork.usage.read"]);
  await settings("AI 配置");
  await expect(page.getByRole("tab", { name: "AI 接入" })).toHaveCount(0);
  await btn("查看最近 50 次调用");
  await expect(page.locator(".ai-model-usage__summary")).toBeVisible();
  await shot("仅查看作图用量", page.locator("body"));
  await configure(["artwork.configure"]);
  await settings("AI 配置");
  await expect(page.getByRole("button", { name: "编辑功能模型" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /AI 用量|AI 获客|专项训练/ })).toHaveCount(0);
  await shot("仅配置作图", page.locator("body"));
  expect(errors).toEqual([]);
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
  expect(await user.json()).toMatchObject({ username: target, role: code, owner_scope: "SELF", pool_ids: [], team_ids: [workspace.id] });
  await configure(["user.status", "order.read"]);
  await settings("人员与团队", mobile ? "用户管理" : undefined);
  const row = page.locator("tr").filter({ hasText: target }).first();
  await expect(row.getByRole("button", { name: "编辑" })).toHaveCount(0);
  await btn(/停\s*用/, row);
  const status = page.waitForResponse(r => r.url().includes("/users/") && r.request().method() === "PATCH");
  await btn(/^确\s*认$/);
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

async function permissionMatrix(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, mobile, call, btn, go, tab, shot, click } = workflow(page, request, info);
  const all = (await call("/auth/me")).permissions as string[];
  expect(all).toEqual(expect.arrayContaining(["studio.invest", "studio.withdraw"]));
  const name = tag + "矩阵";
  const role = await call("/roles", { name, permissions: [] });
  const path = "/roles/" + role.code;
  const editor = page.getByRole("region", { name: "编辑角色" });
  const boxes = editor.getByRole("checkbox");
  const open = async () => {
    await go(mobile ? "settings/roles" : "settings");
    if (!mobile) await tab("角色与权限");
    await btn(/^编\s*辑$/, page.locator(".roles-panel").getByRole("row").filter({ hasText: name }));
    await editor.getByText("全部权限", { exact: true }).click();
    await expect(boxes).toHaveCount(all.length);
    if (!mobile) {
      const table = page.locator(".roles-panel .ui-datatable").first();
      const last = table.getByRole("row").filter({ hasText: name }).getByRole("button", { name: /删\s*除/ });
      await expect.poll(async () => (await last.boundingBox())!.x + (await last.boundingBox())!.width)
        .toBeLessThanOrEqual(await table.evaluate(node => node.getBoundingClientRect().right + 1));
    }
  };
  const save = async (expected: string[]) => {
    const response = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "PUT");
    await btn(/^保\s*存$/, editor);
    const result = await response;
    expect(result.status()).toBe(200);
    expect((await result.json()).permissions).toEqual(expected);
    expect((await call("/roles")).find((item: { code: string }) => item.code === role.code).permissions).toEqual(expected);
  };
  await open();
  const checked = editor.getByRole("checkbox", { checked: true });
  await expect(checked).toHaveCount(0);
  for (let index = 0; index < all.length; index++) {
    await click(boxes.nth(index));
    await expect(checked).toHaveCount(index + 1);
  }
  await editor.getByRole("group", { name: "业务中心" }).scrollIntoViewIfNeeded();
  await shot("全部权限", editor);
  await save(all);
  await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "dark"));
  await open();
  await expect(checked).toHaveCount(all.length);
  const workbench = editor.getByRole("group", { name: "工作台" });
  await workbench.scrollIntoViewIfNeeded();
  await expect(workbench.getByRole("checkbox", { name: "使用微博铺货" })).toBeChecked();
  await shot("工作台授权回读", workbench);
  await click(editor.getByRole("checkbox", { name: "查看订单台账", exact: true }));
  await expect(editor.getByRole("button", { name: /^保\s*存$/ })).toBeDisabled();
  await expect(editor.getByText("导出订单台账需要查看订单台账。")).toBeVisible();
  await click(editor.getByRole("checkbox", { name: "导出订单台账", exact: true }));
  await click(editor.getByRole("checkbox", { name: "新增用户", exact: true }));
  await expect(editor.getByRole("checkbox", { name: "编辑角色", exact: true })).toBeChecked();
  await expect(checked).toHaveCount(all.length - 3);
  await editor.getByText(/移除 3 项/).scrollIntoViewIfNeeded();
  await shot("授权变动", editor);
  const retained = all.filter(code => !["order.read", "order.export", "user.manage"].includes(code));
  await save(retained);
  await open();
  await click(editor.getByText("按页面", { exact: true }));
  await click(editor.getByRole("checkbox", { name: "减免", exact: true }));
  await expect(editor.getByRole("checkbox", { name: "延期", exact: true })).toBeChecked();
  await save(retained.filter(code => code !== "installment.waive"));
  await call(path, undefined, "DELETE");
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 用户中心修改本人密码并校验旧会话失效", { tag: "@s-pc-account" }, ({ page, request }, info) => account(page, request, info));
  test("PC 版本更新展开说明后按端确认并回读", { tag: "@s-pc-version" }, ({ page, request }, info) => version(page, request, info));
  test("PC 独立权限分离台账和资金页签与只读分润", { tag: "@s-pc-grants" }, ({ page, request }, info) => independentGrants(page, request, info));
  test("PC 组织委派按授权创建和停用受限账号，跨团队建组由管理员执行", { tag: "@s-pc-organization" }, ({ page, request }, info) => organizationGrants(page, request, info));
  test("PC 权限矩阵逐项勾选保存回读及单项撤权", { tag: "@s-pc-matrix" }, ({ page, request }, info) => permissionMatrix(page, request, info));
  test("PC 自定义角色分项授权后会话中撤权拦截保存", { tag: "@s-pc-revocation" }, ({ page, request }, info) => restricted(page, request, info));
  test("PC 业务字典资金账户与业务类型修改回读后恢复", { tag: "@s-pc-dictionary" }, ({ page, request }, info) => references(page, request, info));
  test("PC 新增列表列后更改表单来源并保留列名", { tag: "@s-pc-columns" }, ({ page, request }, info) => columns(page, request, info));
  test("PC 修改导入行并重新预检后入库和撤回", { tag: ["@core", "@s-pc-import"] }, ({ page, request }, info) => imported(page, request, info));
  test("PC 授权岗位仅可改名和重置范围内用户密码", { tag: "@s-pc-delegation" }, ({ page, request }, info) => delegatedUsers(page, request, info));
  test("PC 编辑用户与重置密码后下次登录强制改密", { tag: "@s-pc-users" }, ({ page, request }, info) => users(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 用户中心修改本人密码并校验旧会话失效", { tag: "@s-h5-account" }, ({ page, request }, info) => account(page, request, info));
  test("H5 版本更新展开说明后按端确认并回读", { tag: "@s-h5-version" }, ({ page, request }, info) => version(page, request, info));
  test("H5 独立权限分离台账和资金页签与只读分润", { tag: "@s-h5-grants" }, ({ page, request }, info) => independentGrants(page, request, info));
  test("H5 组织委派按授权创建和停用受限账号，跨团队建组由管理员执行", { tag: "@s-h5-organization" }, ({ page, request }, info) => organizationGrants(page, request, info));
  test("H5 权限矩阵逐项勾选保存回读及单项撤权", { tag: "@s-h5-matrix" }, ({ page, request }, info) => permissionMatrix(page, request, info));
  test("H5 自定义角色分项授权后会话中撤权拦截保存", { tag: "@s-h5-revocation" }, ({ page, request }, info) => restricted(page, request, info));
  test("H5 业务字典资金账户与业务类型修改回读后恢复", { tag: "@s-h5-dictionary" }, ({ page, request }, info) => references(page, request, info));
  test("H5 新增列表列后更改表单来源并保留列名", { tag: ["@h5-select", "@s-h5-columns"] }, ({ page, request }, info) => columns(page, request, info));
  test("H5 修改导入行并重新预检后入库和撤回", { tag: ["@h5-select", "@s-h5-import"] }, ({ page, request }, info) => imported(page, request, info));
  test("H5 授权岗位仅可改名和重置范围内用户密码", { tag: "@s-h5-delegation" }, ({ page, request }, info) => delegatedUsers(page, request, info));
  test("H5 编辑用户与重置密码后下次登录强制改密", { tag: "@s-h5-users" }, ({ page, request }, info) => users(page, request, info));
});
