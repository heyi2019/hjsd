import { defaultWorkspace } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { importWorkbook } from "../support/import-workbook";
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
  expect((await call("/orders/" + order.id)).note).toBe(tag + "重检备注");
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

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 组织委派按授权创建和停用受限账号，跨团队建组由管理员执行", ({ page, request }, info) => organizationGrants(page, request, info));
  test("PC 修改导入行并重新预检后入库和撤回", { tag: "@core" }, ({ page, request }, info) => imported(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 自定义角色分项授权后会话中撤权拦截保存", ({ page, request }, info) => restricted(page, request, info));
});
