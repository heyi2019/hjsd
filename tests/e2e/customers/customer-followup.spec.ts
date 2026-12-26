import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";
import { fillOrderAccount } from "../support/order-account";
import { fundingAccount } from "../support/funding-account";
import { defaultWorkspace } from "../support/default-workspace";
import { api, button, workflow } from "../support/modal-workflows";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [390]) {
  test(`待办登记跟进改期并查看档案来源 ${width}`, { tag: ["@mock-ui", "@v-customers-leads", "@v-customers-profiles"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    const { customer } = uiContacts;
    const lead = { ...uiContacts.lead, customer_id: customer.id, revision: "r1", next_followup_date: "2026-12-26" };
    const entry = { id: 41, lead_id: lead.id, note: "客户确认周一回访", created_at: "2026-12-26T12:00:00",
      created_by: "小林", next_followup_date: "2026-12-28" };
    let saved = false;
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
      const unassigned = new URL(route.request().url()).searchParams.get("todo") === "UNASSIGNED";
      return route.fulfill({ json: { items: unassigned ? [] : [lead], total: unassigned ? 0 : 1 } });
    });
    await page.route(`**/api/leads/${lead.id}*`, route => route.fulfill({ json: lead }));
    await page.route(`**/api/leads/${lead.id}/followups*`, route => {
      if (route.request().method() === "GET") return route.fulfill({ json: saved ? [entry] : [] });
      expect(route.request().postDataJSON()).toEqual({ note: entry.note, next_followup_date: entry.next_followup_date, expected_revision: "r1" });
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      saved = true;
      return route.fulfill({ status: 201, json: entry });
    });
    await page.route(`**/api/wechat/customers/${customer.id}/latest-followup`, route => route.fulfill({ json: entry }));
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户需求池" }).click();
    const unassigned = page.waitForRequest(req => req.url().includes("/leads/page?") && req.url().includes("todo=UNASSIGNED"));
    await page.getByText("未分配待跟进", { exact: true }).click();
    await unassigned;
    await page.getByText("我的待办", { exact: true }).click();
    await page.getByRole("button", { name: "记跟进" }).click();
    const dialog = page.getByRole("dialog", { name: "记跟进" });
    await dialog.getByLabel("跟进内容").fill(entry.note);
    await dialog.getByLabel("下次跟进日期").fill(entry.next_followup_date);
    await dialog.getByRole("button", { name: "保存跟进" }).click();
    await expect(dialog).toBeHidden();
    expect(saved).toBe(true);
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户档案" }).click();
    await page.getByRole(width === 390 ? "button" : "link", { name: new RegExp(customer.customer_no) }).click();
    const latest = page.getByRole("region", { name: "最近一次人工跟进" });
    await expect(latest).toContainText(entry.note);
    await page.route(`**/api/wechat/customers/${customer.id}/followups?**`, route => route.fulfill({ json: { items: [entry], total: 1, limit: 10, offset: 0 } }));
    await latest.getByRole("button", { name: "查看全部跟进" }).click();
    await latest.getByRole("button", { name: "查看原需求" }).click();
    await expect(latest.getByRole("region", { name: "需求跟进记录" })).toContainText(entry.note);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

for (const width of [1440]) {
  test(`未分配需求一键认领并核对待办数量与未排期 ${width}`, { tag: ["@mock-ui", "@v-customers-leads"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    const lead = { ...uiContacts.lead, followup_user_id: null, next_followup_date: null };
    let claims = 0;
    let scheduled = false;
    await page.route(`**/api/leads/${lead.id}/schedule`, route => {
      expect(route.request().postDataJSON()).toEqual({ expected_revision: "r1", next_followup_date: "2026-12-14" });
      scheduled = true;
      return route.fulfill({ json: lead });
    });
    await page.route(`**/api/leads/${lead.id}/claim`, route => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ expected_revision: "r1" });
      claims++;
      return route.fulfill({ json: { ...lead, followup_user_id: 1 } });
    });
    await page.route(/\/api\/leads\/summary(?:\?|$)/, route => route.fulfill({ json: {
      total_count: 6, open_count: 6, today_count: 2, overdue_count: 3,
    } }));
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
      const bucket = new URL(route.request().url()).searchParams.get("todo");
      const items = (bucket === "UNASSIGNED" && claims) || (bucket === "UNDATED" && scheduled) ? [] : [{
        ...lead, revision: "r1", followup_user_id: claims ? 1 : null,
        next_followup_date: scheduled ? "2026-12-14" : null, overdue_days: scheduled ? 12 : 0,
      }];
      return route.fulfill({ json: { items, total: items.length } });
    });
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户需求池" }).click();
    await page.getByText("未分配待跟进", { exact: true }).click();
    const claim = page.getByRole("button", { name: "我来跟进" });
    await claim.click();
    await expect(claim).toBeHidden();
    expect(claims).toBe(1);
    await page.getByText("我的待办", { exact: true }).click();
    const dates = page.locator(".lead-todo-dates");
    await expect(dates).toContainText("今天要跟 2");
    await expect(dates).toContainText("已逾期 3");
    const request = page.waitForRequest(req => req.url().includes("/leads/page?") && req.url().includes("todo=UNDATED"));
    await dates.getByText("未排期", { exact: true }).click();
    await request;
    await expect(page.getByText(lead.lead_no, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "约日期" }).click();
    const dialog = page.getByRole("dialog", { name: "约日期" });
    await expect(dialog.getByLabel("跟进内容")).toHaveCount(0);
    await dialog.getByLabel("下次跟进日期").fill("2026-12-14");
    await dialog.getByRole("button", { name: "保存日期" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "约日期" })).toBeHidden();
    await dates.getByText("已逾期", { exact: true }).click();
    await expect(page.getByText(/逾期 12 天/).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

async function signInWithPermissions({ page, request }: { page: Page; request: APIRequestContext }, info: TestInfo, permissions: string[]) {
  const { call, tag } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const username = "lead_" + crypto.randomUUID().slice(0, 8);
  const role = await call("/roles", { name: tag + "客户中心", permissions });
  await call("/users", { username, display_name: username, password: "first-pass-1", role: role.code,
    owner_scope: "ALL", team_ids: [team.id] });
  const login = await call("/auth/login", { username, password: "first-pass-1" });
  const changed = await request.post(api + "/auth/change-password", {
    headers: { Authorization: "Bearer " + login.access_token },
    data: { old_password: "first-pass-1", new_password: "second-pass-2" },
  });
  expect(changed.status()).toBe(200);
  const headers = { Authorization: "Bearer " + (await changed.json()).access_token };
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
  await page.route("**/api/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  return headers;
}

for (const width of [1440, 390]) {
  test.describe(`客户资料复核 ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });

    test("建单命中拉黑同名合作方可明确另建，原档不复用", async ({ page, request }, info) => {
      const { call, tag, btn, dialog, mobile } = workflow(page, request, info);
      const name = tag + "同行";
      const source = tag + "渠道";
      const game = tag + "游戏";
      const old = await call("/counterparties", { type: "PEER", display_name: name, source: "E2E" });
      await call(`/counterparties/${old.id}/status?active=false`, { expected_revision: old.revision }, "PATCH");
      await call("/option-sets/SUPPLIER_SOURCE/items", { label: source });
      await call("/game-types", { name: game, channel_regions: [{ label: "测试区" }] });
      await page.goto("/");
      await btn(/^提号/);
      await fillOrderAccount(page, dialog, game, tag + "建单", mobile ? "tap" : "click");
      await dialog.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
      await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
      const search = dialog.locator("#counterparty_id");
      await search.click();
      await search.fill(name);
      await page.getByRole("button", { name: "新建合作方：" + name }).click();
      await dialog.getByRole("combobox", { name: "合作方来源" }).click();
      await page.getByTitle(source, { exact: true }).click();
      await dialog.locator("#th_purchase_amount").fill("100");
      await dialog.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
      await page.locator("#payment_pool_id_list [role=option]").first().click();
      const submit = async () => {
        await expect(button(dialog, /创建订单$/)).not.toHaveClass(/\bant-btn-loading\b/);
        const [response] = await Promise.all([
          page.waitForResponse(r => r.url().endsWith("/api/orders") && r.request().method() === "POST"),
          btn(/创建订单$/, dialog),
        ]);
        return response;
      };
      expect((await submit()).status()).toBe(409);
      await expect(dialog.getByRole("radio", { name: new RegExp("使用档案 " + old.counterparty_no) })).toBeDisabled();
      await dialog.getByRole("radio", { name: "另建同名档案" }).check();
      const created = await submit();
      expect(created.status(), await created.text()).toBe(201);
      const found = await call("/counterparties/options?type=PEER&exact=true&keyword=" + encodeURIComponent(name));
      expect(found).toHaveLength(1);
      expect(found[0].id).not.toBe(old.id);
      const detail = await call("/counterparties/" + found[0].id);
      expect(detail.orders[0].order_no).toBe((await created.json()).order_no);
      expect((await call("/counterparties/" + old.id)).orders).toHaveLength(0);
    });

    test("换绑后档案下钻不展示另一客户的需求和跟进", async ({ page, request }, info) => {
      const { call, go, mobile, tag } = workflow(page, request, info);
      const first = (await call("/customers", { display_name: tag + "甲" })).customer;
      const next = (await call("/customers", { display_name: tag + "乙" })).customer;
      const lead = await call("/leads", { customer_id: first.id, request_type: "FIND_ACCOUNT", target: tag });
      const path = "/leads/" + lead.id;
      await call(path + "/followups", { note: "仅甲可见", expected_revision: lead.revision });
      const changed = await call(path, { customer_id: next.id, target: "乙的目标",
        expected_revision: (await call(path)).revision }, "PATCH");
      await call(path + "/followups", { note: "仅乙可见", expected_revision: changed.revision });
      for (const customer of [first, next]) {
        await go("customers");
        if (mobile) await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
        else await page.getByRole("row").filter({ hasText: customer.customer_no }).getByRole("button", { name: "详情" }).click();
        const latest = page.getByRole("region", { name: "最近一次人工跟进" });
        await latest.getByRole("button", { name: "查看原需求" }).click();
        if (customer === first) {
          await expect(latest).toContainText("需求已换绑");
          await expect(latest).not.toContainText("乙的目标");
          await expect(latest).not.toContainText("仅乙可见");
        } else {
          const section = page.getByRole("region", { name: "客户需求", exact: true });
          await section.getByText(/乙的目标/).first().click();
          const scoped = section.getByRole("region", { name: "需求跟进记录" });
          await expect(scoped).toContainText("仅乙可见");
          await expect(scoped).not.toContainText("仅甲可见");
          const history = latest.getByRole("region", { name: "需求跟进记录" });
          await expect(history).toContainText("仅乙可见");
          await expect(history).not.toContainText("仅甲可见");
        }
      }
    });

    test("拉黑后不可转单，仍可关闭，解除后恢复", async ({ page, request }, info) => {
      const { call, go, mobile, tag } = workflow(page, request, info);
      const customer = (await call("/customers", { display_name: tag + "限制转单" })).customer;
      const lead = await call("/leads", { customer_id: customer.id, request_type: "FIND_ACCOUNT", target: tag });
      const row = mobile ? page : page.getByRole("row").filter({ hasText: lead.lead_no });
      for (const status of ["DISABLED", "ACTIVE"]) {
        await call("/customers/" + customer.id + "/status", { status, expected_revision: (await call("/customers/" + customer.id)).revision }, "PATCH");
        await go(mobile ? "customers/leads/" + lead.id : "customers?tab=leads");
        if (status === "DISABLED") {
          await expect(row.getByRole("button", { name: "客户已拉黑，不可转单" })).toBeDisabled();
          await expect(row.getByRole("button", { name: "关闭", exact: true }).first()).toBeEnabled();
        } else {
          await expect(row.getByRole("button", { name: "转单", exact: true })).toBeEnabled();
        }
      }
    });

    test("管理员更正拉黑客户误绑必须填写原因", async ({ page, request }, info) => {
      const { call, tag, go, mobile } = workflow(page, request, info);
      const old = (await call("/customers", { display_name: tag + "原户" })).customer;
      const next = (await call("/customers", { display_name: tag + "更正户" })).customer;
      const lead = await call("/leads", { customer_id: old.id, request_type: "FIND_ACCOUNT", target: tag });
      await call("/customers/" + old.id + "/status", { status: "DISABLED", expected_revision: old.revision }, "PATCH");
      await go(mobile ? "customers/leads/" + lead.id : "customers?tab=leads");
      const row = mobile ? page.getByRole("region", { name: "需求详情" })
        : page.getByRole("row").filter({ hasText: lead.lead_no });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "编辑客户需求" });
      const picker = dialog.getByRole("combobox", { name: /客户/ });
      await dialog.locator(".ant-select-selector").filter({ hasText: old.display_name }).click();
      await picker.fill(next.customer_no);
      await page.locator(".ant-select-item-option").filter({ hasText: next.customer_no }).first().click();
      const save = dialog.getByRole("button", { name: "保存资料" });
      await save.click();
      await expect(dialog).toContainText("请选择正常客户并填写更正原因");
      await dialog.getByLabel("更正原因").fill("同名客户误选");
      await save.click();
      await expect(dialog).toBeHidden();
      expect((await call("/leads/" + lead.id)).customer_id).toBe(next.id);
      expect((await call("/customers/" + old.id)).status).toBe("DISABLED");
    });

    test("客户档案新增需求回执丢失后原稿重试只生成一条", async ({ page, request }, info) => {
      const { call, tag, go, mobile } = workflow(page, request, info);
      const customer = (await call("/customers", { display_name: tag + "回执" })).customer;
      const attempts: string[] = [];
      await page.route("**/api/leads", async route => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        attempts.push(route.request().headers()["idempotency-key"]);
        expect(response.status()).toBe(201);
        if (attempts.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
      await go(mobile ? `customers/profiles/${customer.id}` : `customers?customer_id=${customer.id}`);
      const section = page.getByRole("region", { name: "客户需求", exact: true });
      await section.getByRole("button", { name: "新增需求" }).click();
      const dialog = page.getByRole("dialog", { name: "新增客户需求" });
      await dialog.getByLabel("需求类型").click();
      await page.locator(".ant-select-item-option").filter({ hasText: "找号" }).first().click();
      await dialog.getByLabel("需求目标").fill(tag);
      const submit = dialog.getByRole("button", { name: "创建需求" });
      await submit.click();
      await expect(dialog).toContainText("提交结果待确认");
      await submit.click();
      await expect(dialog).toBeHidden();
      expect(attempts[0]).toBeTruthy();
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      expect((await call("/leads/page?customer_id=" + customer.id)).total).toBe(1);
    });

    test("已转单后取消保留原单标记并排除新转单候选", async ({ page, request }, info) => {
      const { call, tag, go, mobile } = workflow(page, request, info);
      const customer = (await call("/customers", { display_name: tag + "卖家" })).customer;
      const order = await call("/orders", {
        order_type: "HS", trade_date: "2026-10-17",
        customer_roles: [{ customer_id: customer.id, role: "SELLER" }],
        account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: tag, game_type: "王者荣耀" },
        form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
      });
      const create = (target: string) => call("/leads", { customer_id: customer.id, request_type: "FIND_ACCOUNT", target });
      const other = await create(tag + "待转单");
      const lead = await create(tag + "历史转单");
      await call(`/leads/${lead.id}/convert`, { order_no: order.order_no, expected_revision: lead.revision, operator_user_ids: [1] });
      await call(`/orders/${order.id}/cancel`, { reason: "客户撤回" });
      const options = await call(`/leads/${other.id}/order-options?keyword=${order.order_no}`);
      expect(options).not.toContain(order.order_no);
      await go(mobile ? `customers/leads/${lead.id}` : "customers?tab=leads");
      if (!mobile) await page.getByRole("row").filter({ hasText: lead.lead_no }).getByRole("button", { name: "展开行" }).click();
      await expect(page.getByText(order.order_no, { exact: true }).first()).toBeVisible();
      await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible();
    });

    test("未分配需求换客户后拒绝旧认领并刷新列表", async ({ page, request }, info) => {
      const { call, tag, click } = workflow(page, request, info);
      await signInWithPermissions({ page, request }, info, ["lead.read", "lead.update", "customer.read"]);
      const old = (await call("/customers", { display_name: tag + "甲客户" })).customer;
      const next = (await call("/customers", { display_name: tag + "乙客户" })).customer;
      const lead = await call("/leads", { customer_id: old.id, request_type: "FIND_ACCOUNT", target: tag + "初始目标" });
      await page.goto("/#/customers?tab=leads");
      // 等筛选结果实际到达后再由另一人换客户，避免把切换视图前的行当作已加载的待办。
      const [listed] = await Promise.all([
        page.waitForResponse(res => {
          const url = new URL(res.url());
          return url.pathname === "/api/leads/page" && url.searchParams.get("todo") === "UNASSIGNED";
        }),
        click(page.getByText("未分配待跟进", { exact: true })),
      ]);
      expect((await listed.json()).items).toContainEqual(expect.objectContaining({ id: lead.id, revision: lead.revision }));
      const row = page.locator(width === 390 ? ".h5-party-row" : "tr").filter({ hasText: lead.lead_no }).first();
      await expect(row).toContainText(old.display_name);
      const claim = row.getByRole("button", { name: "我来跟进" });
      await expect(claim).toBeEnabled();
      await call("/leads/" + lead.id, { customer_id: next.id, expected_revision: lead.revision, target: tag + "新目标" }, "PATCH");
      await expect(row).toContainText(old.display_name);
      const submitted = page.waitForResponse(res => res.url().endsWith(`/leads/${lead.id}/claim`));
      await click(claim);
      const reply = await submitted;
      expect(reply.request().postDataJSON()).toEqual({ expected_revision: lead.revision });
      expect(reply.status()).toBe(409);
      await expect(row).toContainText(next.display_name);
      expect((await call("/leads/" + lead.id)).followup_user_id).toBeNull();
    });

    for (const partner of [false, true]) {
      test(`${partner ? "合作方" : "客户"}合并拒绝已变更的目标资料`, async ({ page, request }, info) => {
        const { mobile, tag, btn, dialog, tab, choose, call, go, click } = workflow(page, request, info);
        const path = partner ? "/counterparties" : "/customers";
        const create = async (display_name: string) => {
          const data = await call(path, { display_name, phone: "13100001234", ...(partner ? { type: "PEER", source: "E2E" } : {}) });
          return partner ? data : data.customer;
        };
        const target = await create(tag + "原目标");
        const source = await create(tag + "来源");
        await go("customers");
        if (partner) await tab(/^合作方/);
        if (mobile) {
          await btn(new RegExp(source.display_name));
          await btn("操作");
          await click(page.getByRole("menuitem", { name: "合并", exact: true }));
        } else {
          const row = page.locator("tr").filter({ hasText: source.display_name }).first();
          if (partner) await btn("合并", row);
          else {
            await btn("更多客户操作", row);
            await click(button(page.locator(".ant-popover:visible"), "合并"));
          }
        }
        await choose(target.display_name);
        await dialog.getByLabel("合并原因").fill("核对手机号一致");
        await call(path + "/" + target.id, { expected_revision: target.revision, display_name: tag + "另一人", phone: "13100005678" }, "PATCH");
        await expect(dialog.getByRole("status")).toContainText(target.display_name);
        const submitted = page.waitForResponse(res => res.url().endsWith(path + "/" + source.id + "/merge"));
        await btn("确认合并", dialog);
        const reply = await submitted;
        expect(reply.request().postDataJSON()).toMatchObject({
          expected_source_revision: source.revision, expected_target_revision: target.revision,
        });
        expect(reply.status()).toBe(409);
        await expect(dialog.getByText(/目标.*资料已变化/)).toBeVisible();
        const confirm = button(dialog, /确认合并$/);
        await expect(confirm).toBeDisabled();
        await expect(confirm).not.toHaveClass(/\bant-btn-loading\b/);
        await btn("刷新档案并重新核对", dialog);
        await expect(dialog).toBeHidden();
        expect((await call(path + "/" + source.id)).status).toBe("ACTIVE");
      });
    }
  });
}

test("手机无权查看数字详情时可通过底部导航返回工作台", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInWithPermissions({ page, request }, info, ["account.self"]);
  for (const section of ["profiles", "counterparties", "leads"]) {
    await page.goto("/#/customers/" + section + "/2");
    await expect(page.getByText("暂无可查看的客户资料")).toBeVisible();
    const home = page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "工作台" });
    await expect(home).toBeInViewport();
    await home.click();
    await expect(page).toHaveURL(/#\/workbench$/);
  }
});

test("电脑认领后在手机详情排期，返回未排期列表不再显示该需求", async ({ page, request }, info) => {
  const { call, tag } = workflow(page, request, info);
  const headers = await signInWithPermissions({ page, request }, info, ["lead.read", "lead.update", "customer.read"]);
  const lead = await call("/leads", { customer_input: { display_name: tag + "跨端客户", source: "INTRO" },
    request_type: "FIND_ACCOUNT", target: "跨端排期联测" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/customers?tab=leads");
  await page.getByText("未分配待跟进", { exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: lead.lead_no });
  const claimed = page.waitForResponse(res => res.url().endsWith(`/leads/${lead.id}/claim`));
  await row.getByRole("button", { name: "我来跟进" }).click();
  const result = await claimed;
  expect(result.status(), await result.text()).toBe(200);
  await expect(row).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText("我的待办", { exact: true }).click();
  const pending = page.waitForResponse(res => res.url().includes("todo=UNDATED"));
  await page.getByText("未排期", { exact: true }).click();
  await pending;
  const card = page.getByRole("button", { name: lead.lead_no, exact: true });
  // 点击卡片编号区域，避开居中的快捷操作。
  await card.click({ position: { x: 35, y: 20 } });
  const detail = page.getByRole("region", { name: "需求详情" });
  await detail.getByRole("button", { name: "约日期" }).click();
  const dialog = page.getByRole("dialog", { name: "约日期" });
  await dialog.getByLabel("下次跟进日期").fill("2027-01-10");
  await dialog.getByRole("button", { name: "保存日期" }).click();
  await expect(detail.getByText("2027-01-10", { exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: "约日期" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "记跟进" })).toBeVisible();
  await page.getByRole("button", { name: /^返回/ }).first().click();
  await expect(page.getByText("未排期", { exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  const persisted = await request.get(`${api}/leads/${lead.id}`, { headers });
  expect((await persisted.json()).next_followup_date).toBe("2027-01-10");
});

for (const width of [1440, 390]) {
  test(`客户和合作方放弃新建后重开为空白档案 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.goto("/#/customers");
    for (const kind of ["客户", "合作方"]) {
      if (kind === "合作方") await page.getByRole("tab", { name: /合作方/ }).click();
      const create = page.getByRole("button", { name: /新建/ });
      await create.click();
      const modal = page.getByRole("dialog", { name: "新建" + kind });
      const name = modal.getByLabel(kind === "客户" ? "名字" : "名称", { exact: true });
      const phone = modal.getByLabel("手机号", { exact: true });
      await name.fill("已放弃草稿");
      await phone.fill("13000000000");
      await modal.locator(".ant-modal-close").click();
      await page.getByRole("button", { name: "继续编辑" }).click();
      await expect(name).toHaveValue("已放弃草稿");
      await modal.locator(".ant-modal-close").click();
      await page.getByRole("button", { name: "放弃修改" }).click();
      await expect(modal).toBeHidden();
      await create.click();
      await expect(name).toHaveValue("");
      await expect(phone).toHaveValue("");
      await modal.locator(".ant-modal-close").click();
      await expect(modal).toBeHidden();
    }
  });

  for (const kind of ["客户", "合作方"]) {
    test(`${kind}建档回执丢失重试和拉黑只读恢复 ${width}`, async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: 844 });
      const { call, tag, mobile, go } = workflow(page, request, info);
      const customer = kind === "客户";
      const path = customer ? "/customers" : "/counterparties";
      const name = tag + "建档" + kind;
      const attempts: { key: string; id: number }[] = [];
      await page.route("**/api" + path, async route => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        if (response.status() !== 201) return route.fulfill({ response });
        const result = await response.json();
        attempts.push({ key: route.request().headers()["idempotency-key"], id: (customer ? result.customer : result).id });
        if (attempts.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
      await go(customer ? "customers" : "customers?tab=counterparties");
      await page.getByRole("button", { name: /新建/ }).click();
      const modal = page.getByRole("dialog", { name: "新建" + kind });
      await modal.getByLabel(customer ? "名字" : "名称", { exact: true }).fill(name);
      const submit = modal.getByRole("button", { name: /建\s*档/ });
      await submit.click();
      await expect(modal).toContainText("提交结果待确认");
      await submit.click();
      await expect(modal).toBeHidden();
      expect(attempts[0].key).toBeTruthy();
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      const endpoint = path + "/" + attempts[0].id;
      for (const block of [true, false]) {
        const current = await call(endpoint);
        let controls = page.locator("tr").filter({ hasText: name }).first();
        if (mobile) {
          await page.locator(".h5-party-row").filter({ hasText: name }).click();
          await page.getByRole("button", { name: "操作", exact: true }).click();
          controls = page.getByRole("menu");
        } else if (customer) {
          await controls.getByRole("button", { name: "更多客户操作" }).click();
          controls = page.locator(".ant-popover:visible");
        }
        const role = mobile ? "menuitem" : "button";
        if (!block) await expect(controls.getByRole(role, { name: /合\s*并/ })).toBeDisabled();
        await controls.getByRole(role, { name: block ? /拉\s*黑/ : "解除拉黑" }).click();
        const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api" + endpoint + "/status");
        await page.getByRole("button", { name: block ? "确认拉黑" : "确认解除拉黑" }).click();
        const saved = await response;
        expect(saved.status(), await saved.text()).toBe(200);
        expect(saved.request().postDataJSON().expected_revision).toBe(current.revision);
        expect((await call(endpoint)).status).toBe(block ? "DISABLED" : "ACTIVE");
      }
    });

    test(`${kind}连续编辑只更新第二份档案并回读联系方式与备注 ${width}`, async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: 844 });
      const { call, tag, mobile, go } = workflow(page, request, info);
      if (mobile) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
      const customer = kind === "客户";
      const path = customer ? "/customers" : "/counterparties";
      const create = async (suffix: string, phone: string) => {
        const values = { display_name: tag + suffix, phone, note: tag + "备注" + suffix };
        const result = await call(path, customer ? values : { ...values, type: "PEER" });
        const { id, revision } = customer ? result.customer : result;
        return { id, revision, ...values };
      };
      const first = await create("甲", "13000000001");
      const second = await create("乙", "13000000002");
      await go(customer ? "customers" : "customers?tab=counterparties");
      const modal = page.getByRole("dialog", { name: /编辑/ });
      const name = modal.getByLabel(customer ? "名字" : "名称", { exact: true });
      const edit = async (source: typeof first) => {
        if (mobile) {
          await page.locator(".h5-party-row").filter({ hasText: source.display_name }).click();
          await page.getByRole("button", { name: "操作", exact: true }).click();
          await expect(page.getByRole("navigation", { name: "主导航" })).toBeHidden();
          await page.getByRole("menuitem", { name: "编辑" }).click();
        } else {
          const row = page.getByRole("row").filter({ hasText: source.display_name });
          await row.getByRole("button", { name: customer ? "详情" : "编辑" }).click();
          if (customer) await page.getByRole("button", { name: "编辑", exact: true }).click();
        }
        await expect(name).toHaveValue(source.display_name);
        await expect(modal.getByLabel("手机号", { exact: true })).toHaveValue(source.phone);
      };
      await edit(first);
      await expect(modal).toHaveCSS("opacity", "1");
      await modal.locator(".ant-modal-close").click();
      await expect(modal).toBeHidden();
      if (mobile && !customer) await page.getByRole("button", { name: "返回合作方列表" }).click();
      await edit(second);
      const renamed = tag + "乙改名";
      await name.fill(renamed);
      const endpoint = path + "/" + second.id;
      const patched = page.waitForResponse(res => res.request().method() === "PATCH" && new URL(res.url()).pathname === "/api" + endpoint);
      await modal.getByRole("button", { name: /保\s*存/ }).click();
      const result = await patched;
      expect(result.status(), await result.text()).toBe(200);
      expect(result.request().postDataJSON()).toMatchObject({ expected_revision: second.revision, display_name: renamed, phone: second.phone, note: second.note });
      await expect(modal).toBeHidden();
      expect(await call(endpoint)).toMatchObject({ id: second.id, display_name: renamed, phone: second.phone, note: second.note });
      expect(await call(path + "/" + first.id)).toMatchObject(first);
    });
  }

  test(`档案待确认转单与原单不可见时关闭限制 ${width}`, {
    tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"],
  }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { customer, lead } = uiContacts;
    const pending = { ...lead, status: "OPEN", customer_id: customer.id, pending_conversion: true };
    const hidden = { ...pending, pending_order_hidden: true, converted_order_id: null, converted_order_no: null };
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
      const profile = new URL(route.request().url()).searchParams.has("customer_id");
      const item = profile ? { ...pending, converted_order_id: 21, converted_order_no: "HS0021" } : hidden;
      return route.fulfill({ json: { items: [item], total: 1 } });
    });
    await page.route(`**/api/leads/${lead.id}`, route => route.fulfill({ json: hidden }));
    await page.goto("/#/customers");
    if (width === 390) await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    else await page.getByRole("row").filter({ hasText: customer.customer_no }).getByRole("button", { name: "详情" }).click();
    await expect(page.getByRole("region", { name: "客户需求", exact: true })).toContainText("待确认转单");
    await page.goto(width === 390 ? `/#/customers/leads/${lead.id}` : "/#/customers?tab=leads");
    await expect(page.getByRole("button", { name: "无原订单查看权限，无法关闭" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "补关联" })).toBeDisabled();
  });

  test(`客户档案分页末页失效后恢复需求和人工跟进 ${width}`, {
    tag: ["@mock-ui", "@v-customers-profiles"],
  }, async ({ page }) => {
    const { customer } = uiContacts;
    await page.setViewportSize({ width, height: 844 });
    for (const [path, limit] of [["leads/page", 5], [`wechat/customers/${customer.id}/followups`, 10]] as const) {
      let reduced = false;
      await page.route(`**/api/${path}?**`, route => {
        const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
        if (offset) reduced = true;
        const items = offset ? [] : Array.from({ length: reduced ? 1 : limit }, (_, index) => ({
          id: index + 1, customer_id: customer.id, status: "OPEN", budget: "100",
          target: reduced ? "保留的需求" : "需求" + index, conversation_id: 111,
          note: reduced ? "保留的跟进" : "跟进" + index, created_by: "小林", created_at: "2026-12-22T09:00:00",
        }));
        return route.fulfill({ json: { items, total: reduced ? 1 : limit + 1, limit, offset } });
      });
    }
    await page.goto("/#/customers");
    if (width === 390) await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    else await page.getByRole("row").filter({ hasText: customer.customer_no }).getByRole("button", { name: "详情" }).click();
    for (const [name, expected] of [["客户需求", "保留的需求"], ["最近一次人工跟进", "保留的跟进"]]) {
      const section = page.getByRole("region", { name, exact: true });
      if (name === "最近一次人工跟进") await section.getByRole("button", { name: "查看全部跟进" }).click();
      await section.getByRole("listitem", { name: "下一页" }).click();
      await expect(section).toContainText(expected);
      await expect(section.getByRole("listitem", { name: "下一页" })).toHaveCount(0);
    }
  });

  test(`档案保留订单和合并跟进，按查看权限隐藏分期 ${width}`, {
    tag: ["@mock-ui", "@v-customers-profiles"],
  }, async ({ page }) => {
    const { customer } = uiContacts;
    const me = workspace["auth/me"];
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...me, role: "OPERATOR", permissions: me.permissions.filter(code => !code.startsWith("installment.")),
    } }));
    await page.route(`**/api/customers/${customer.id}/detail`, route => route.fulfill({ json: {
      customer, overview: { order_count: 1, installment_remaining_total: "1200", overdue_period_count: 1 },
      business: [{ order_id: 21, order_no: "HS0021", order_type: "HS", status: "ACTIVE", roles: ["BUYER"] }],
      installments: [{ id: 1, inst_no: "HS0021-INS01", order_id: 21, order_no: "HS0021", remaining_amount: "1200" }],
    } }));
    await page.route(`**/api/wechat/customers/${customer.id}/latest-followup`, route => route.fulfill({ json: {
      id: 1, conversation_id: 111, customer_id: 999, source_customer_no: "CUS-0999", note: "历史微信跟进",
      created_at: "2026-12-22T09:00:00", created_by: "小林",
    } }));
    await page.goto("/#/customers");
    if (width === 390) await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    else await page.getByRole("row").filter({ hasText: customer.customer_no }).getByRole("button", { name: "详情" }).click();
    const detail = width === 390 ? page.getByRole("region", { name: "客户详情" }) : page.getByRole("dialog");
    await expect(detail.getByText("CUS-0999", { exact: true })).toBeVisible();
    await expect(detail.getByText("HS0021", { exact: true })).toBeVisible();
    await expect(detail.getByText(/分期收款|分期应收|分期已收|剩余应收|逾期期数|HS0021-INS01/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("分期售出后电脑和手机只在还款人档案显示合约应收与逾期", async ({ page, request }, info) => {
  const { call, tag, go } = workflow(page, request, info);
  const seller = (await call("/customers", { display_name: tag + "原卖家" })).customer;
  const buyer = (await call("/customers", { display_name: tag + "买家" })).customer;
  const day = "2026-10-17";
  const pool = await fundingAccount(request, api);
  const order = await call("/orders", {
    order_type: "HS", trade_date: day,
    customer_roles: [{ customer_id: seller.id, role: "SELLER" }, { customer_id: buyer.id, role: "BUYER" }],
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: tag + "分期", game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  await call(`/orders/${order.id}/events`, {
    event_type: "BUY", amount: "100", occurred_on: day, operator_user_ids: [1], pool_id: pool,
  });
  const contract = await call("/installments/stock-sale", {
    order_id: order.id, principal: "1200", down_payment: "0", periods: 1, per_period: "1200",
    first_due_on: day, paid_on: day, operator_user_ids: [1],
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const customer of [seller, buyer]) {
      const mobile = width === 390;
      await go(mobile ? `customers/profiles/${customer.id}` : `customers?customer_id=${customer.id}`);
      const detail = mobile ? page.getByRole("region", { name: "客户详情" }) : page.getByRole("dialog");
      await expect(detail.getByText(order.order_no, { exact: true }).first()).toBeVisible();
      await expect(detail.getByText("剩余应收", { exact: true })).toBeVisible();
      const number = detail.getByText(contract.inst_no, { exact: true });
      if (customer === buyer) {
        await expect(number).toBeVisible();
        await expect(detail).toContainText(/1,?200\.00/);
        await expect(detail).toContainText("逾期 1 期");
      } else {
        await expect(number).toHaveCount(0);
        await expect(detail).not.toContainText(/1,?200\.00|逾期 1 期/);
      }
    }
  }
});

test("两端编辑历史需求只改备注仍保留停用类型", async ({ page, request }, info) => {
  const { call, tag, go } = workflow(page, request, info);
  const dictionary = "/option-sets/LEAD_TYPE";
  const label = "旧类型" + tag;
  const { options } = await call(dictionary + "/items", { label });
  const type = options.find((item: { label: string }) => item.label === label).value;
  const lead = await call("/leads", { customer_input: { display_name: tag + "历史资料", source: "INTRO" },
    request_type: type, target: "保留原类型" });
  await call(dictionary, {
    expected_options: options,
    options: options.map((item: { value: string }) => item.value === type ? { ...item, disabled: true } : item),
  }, "PUT");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await go(width > 640 ? "customers?tab=leads" : `customers/leads/${lead.id}`);
    const target = width > 640 ? page.getByRole("row").filter({ hasText: lead.lead_no })
      : page.getByRole("region", { name: "需求详情" });
    await target.getByRole("button", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑客户需求" });
    await expect(dialog).toContainText(label);
    const note = tag + "更新备注" + width;
    await dialog.getByLabel("需求备注").fill(note);
    const response = page.waitForResponse(res => res.url().endsWith(`/leads/${lead.id}`) && res.request().method() === "PATCH");
    await dialog.getByRole("button", { name: "保存资料" }).click();
    const saved = await response;
    expect(saved.status(), await saved.text()).toBe(200);
    await expect(dialog).toBeHidden();
    expect(await call("/leads/" + lead.id)).toMatchObject({ note, request_type: type });
  }
});
