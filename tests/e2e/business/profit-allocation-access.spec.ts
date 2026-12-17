import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";

const base = process.env.ERP_E2E_API_BASE!;
const admin = { "X-Dev-User": "admin" };
const operator = { "X-Dev-User": "operator" };

async function soldOrder(request: APIRequestContext) {
  const user = await request.get(base + "/auth/me", { headers: operator });
  expect(user.ok()).toBeTruthy();
  const { id } = await user.json();
  const day = "2026-10-17";
  const created = await request.post(base + "/orders", {
    headers: { ...admin, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_type: "HS", ...orderParticipant("HS"), owner_id: id, trade_date: day,
      account_snapshot: { game_type: "王者荣耀", channel_region: "测试区", game_account: "alloc-" + Date.now(), game_password: "E2E-pass" },
      form_extra: { business_responsible_ids: [id], sell_delivery_responsible_ids: [id] },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const order: { id: number; order_no: string } = await created.json();
  const pool_id = await fundingAccount(request, base);
  for (const [event_type, amount] of [["BUY", "100"], ["SELL", "300"]]) {
    const result = await request.post(base + "/orders/" + order.id + "/events", {
      headers: { ...admin, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type, amount, pool_id, occurred_on: day, operator_user_ids: [id] },
    });
    expect(result.status(), await result.text()).toBe(201);
  }
  return order;
}

async function verifyAccess(page: Page, request: APIRequestContext, mobile: boolean) {
  const order = await soldOrder(request);
  const endpoint = base + "/orders/" + order.id + "/profit-allocations";
  const view = await request.get(endpoint, { headers: operator });
  expect(view.status(), await view.text()).toBe(200);
  const { allocation_allowed, form_rows, order_profit } = await view.json();
  expect(allocation_allowed).toBe(true);
  const denied = await request.put(endpoint, {
    headers: operator, data: { items: form_rows, expected_order_profit: order_profit, amounts_changed: false, rates_changed: true },
  });
  expect(denied.status(), await denied.text()).toBe(403);
  const after = await request.get(endpoint, { headers: admin });
  expect((await after.json()).items).toEqual([]);

  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
  await page.goto(mobile ? "/#/business/ledger/" + order.id : "/#/business/ledger?keyword=" + order.order_no);
  const row = mobile ? page.locator(".orders-ledger-h5-detail") : page.locator("tr.ant-table-row").filter({ hasText: order.order_no });
  await expect(row).toContainText(order.order_no);
  if (mobile) await row.getByRole("button", { name: "操作", exact: true }).tap();
  const entry = (mobile ? page : row).getByRole(mobile ? "menuitem" : "button", { name: "查看分润", exact: true });
  await entry[mobile ? "tap" : "click"]();
  const dialog = page.getByRole("dialog", { name: "分润 · " + order.order_no });
  const checkReadOnly = async () => {
    await expect(dialog).toContainText("当前账号只能查看分润");
    await expect(dialog.getByLabel("比例").first()).toBeDisabled({ timeout: 2500 });
    await expect(dialog.getByRole("button", { name: /^(编辑|保存|确定)$/ })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "查看订单详情" })).toBeEnabled();
  };
  await checkReadOnly();
  await page.goto("about:blank");
  await page.goto("/#/business/ledger?allocation_order_id=" + order.id);
  await checkReadOnly();
}

async function changeAccess(page: Page, request: APIRequestContext, mobile: boolean, info: TestInfo) {
  test.setTimeout(110000);
  const action = mobile ? "tap" : "click";
  const order = await soldOrder(request);
  const endpoint = base + "/orders/" + order.id + "/profit-allocations";
  const roles = await (await request.get(base + "/roles", { headers: admin })).json();
  const previous = roles.find((role: { code: string }) => role.code === "OPERATOR");
  const { name, permissions } = previous;
  await page.goto(mobile ? "/#/settings/roles" : "/#/settings");
  if (!mobile) await page.getByRole("tab", { name: "角色与权限", exact: true }).click();
  const editor = page.getByRole("region", { name: "编辑角色" });
  const business = editor.getByRole("group", { name: "业务中心", exact: true });
  async function configure(allow: boolean) {
    await page.locator(".roles-panel").getByRole("row").filter({ hasText: name })
      .getByRole("button", { name: /^编\s*辑$/ })[action]();
    await expect(editor.getByRole("checkbox", { name: "管理全局分润规则" })).not.toBeChecked();
    for (const [label, selected] of [
      ["售出及再售", false], ["取消及退款", false], ["查看订单分润", allow], ["编辑订单分润", allow],
    ] as const) {
      const box = business.getByRole("checkbox", { name: label });
      if (await box.isChecked() !== selected) await business.getByText(label, { exact: true })[action]();
      await expect(box).toBeChecked({ checked: selected });
    }
    await business.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(allow ? "granted.png" : "revoked.png"), animations: "disabled" });
    const saved = page.waitForResponse(r => r.url().endsWith("/roles/OPERATOR") && r.request().method() === "PUT");
    await editor.getByRole("button", { name: /^保\s*存$/ })[action]();
    expect((await saved).status()).toBe(200);
    await expect(editor).toBeHidden();
    const me = await (await request.get(base + "/auth/me", { headers: operator })).json();
    for (const code of ["order.sale", "order.cancel", "policy.manage"]) expect(me.permissions).not.toContain(code);
    for (const code of ["order.allocation.read", "order.allocation.manage"]) expect(me.permissions.includes(code)).toBe(allow);
  }

  // 管理员和经办人分开登录，同一个经办人页面贯穿授权与撤权。
  const worker = await page.context().browser()!.newPage({
    viewport: page.viewportSize(), hasTouch: mobile, isMobile: mobile,
  });
  try {
    await worker.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
    await configure(true);
    const ledger = new URL("/#/business/ledger?allocation_order_id=" + order.id + "&keyword=" + order.order_no, page.url()).href;
    await worker.goto(ledger);
    const dialog = worker.getByRole("dialog", { name: "分润 · " + order.order_no });
    const view = await (await request.get(endpoint, { headers: operator })).json();
    const index = view.form_rows.findIndex((row: { employee_ids: number[] }) => row.employee_ids.length);
    const rate = dialog.getByLabel("比例").nth(index);
    await expect(rate).toBeEnabled();
    await rate.fill(String(100 - Number(view.company_rate)));
    await expect(dialog.getByLabel("金额").nth(index)).toHaveValue(view.allocatable_profit);
    const saving = worker.waitForResponse(r => r.url().endsWith("/profit-allocations") && r.request().method() === "PUT");
    await dialog.locator(".ant-modal-footer .ant-btn-primary")[action]();
    const response = await saving;
    expect(response.status(), await response.text()).toBe(200);
    await expect(dialog).toBeHidden();
    const before = await (await request.get(endpoint, { headers: admin })).json();
    expect(before.items.length).toBeGreaterThan(0);
    await configure(false);
    expect((await request.get(endpoint, { headers: operator })).status()).toBe(403);
    const denied = await request.put(endpoint, { headers: operator, data: response.request().postDataJSON() });
    expect(denied.status()).toBe(403);
    expect((await (await request.get(endpoint, { headers: admin })).json()).items).toEqual(before.items);
    const reads: string[] = [];
    worker.on("request", r => { if (r.url().endsWith("/profit-allocations")) reads.push(r.url()); });
    const profile = worker.waitForResponse(r => r.url().endsWith("/auth/me"));
    await worker.reload();
    expect((await (await profile).json()).permissions).not.toContain("order.allocation.read");
    await expect(worker.getByText(order.order_no, { exact: true }).first()).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(reads).toHaveLength(0);
    const row = mobile ? worker.getByRole("button", { name: new RegExp(order.order_no) }).first()
      : worker.locator("tr.ant-table-row").filter({ hasText: order.order_no });
    if (mobile) {
      await row.tap({ position: { x: 16, y: 16 } });
      await worker.locator(".orders-ledger-h5-detail").getByRole("button", { name: "操作", exact: true }).tap();
    } else await row.getByRole("button", { name: "更多" }).click();
    await expect(worker.getByRole("menuitem", { name: "资金收支", exact: true })).toBeVisible();
    await expect(worker.getByRole("menuitem", { name: /^(取消|查看分润|分润配置|售出)$/ })).toHaveCount(0);
    await expect(row.getByRole("button", { name: /分润/ })).toHaveCount(0);
  } finally {
    await worker.close();
    const restored = await request.put(base + "/roles/OPERATOR", { headers: admin, data: { name, permissions } });
    expect(restored.status()).toBe(200);
  }
}

test("PC 角色配置可授予订单分润再撤权，取消退款入口同步收回", async ({ page, request }, info) => {
  await changeAccess(page, request, false, info);
});

test("PC 业务经办人可查看本人订单分润，台账和消息直达均不能提交", async ({ page, request }) => {
  await verifyAccess(page, request, false);
});

test.describe("手机分润权限", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 角色配置可授予订单分润再撤权，取消退款入口同步收回", async ({ page, request }, info) => {
    await changeAccess(page, request, true, info);
  });
  test("H5 业务经办人可查看本人订单分润，台账和消息直达均不能提交", async ({ page, request }) => {
    await verifyAccess(page, request, true);
  });
});
