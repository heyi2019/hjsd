import { test, expect, type APIRequestContext } from "@playwright/test";

import { randomUUID } from "node:crypto";

import { navItem } from "../support/api-stub";

const base = process.env.ERP_E2E_API_BASE!;
const headers = { "X-Dev-User": "admin" };

async function importWechat(request: APIRequestContext, options: { headers: Record<string, string>; data: { account: string; conversation: string; name: string; kind: string; messages: unknown[] } }) {
  const { data } = options;
  const created = await request.post(`${base}/wechat/sync-tasks`, { headers: { ...options.headers, "Idempotency-Key": randomUUID() }, data: {
    device_id: "e2e-device", account: data.account, items: [{ source_id: data.conversation, name: data.name, kind: data.kind, requested_since: "1970-01-01", requested_until: "2100-01-01T00:00:00Z" }],
  } });
  if (created.status() !== 201) return created;
  const task = await created.json();
  return request.post(`${base}/wechat/sync-tasks/${task.id}/items/${task.items[0].id}/batches`, options);
}

test("真实私信会话可查看并关联客户", async ({ page, request }) => {
  page.setDefaultTimeout(10000);
  const created = await request.post(`${base}/customers`, { headers, data: { display_name: "微信私信联测客户" } });
  expect(created.status(), await created.text()).toBe(201);
  const customerId = (await created.json()).customer.id;
  const imported = await importWechat(request, { headers, data: {
    account: "e2e-account", conversation: "e2e-private", name: "微信联测私信", kind: "PRIVATE",
    messages: [{ server_id: "e2e-private-message", sent_at: 1735689600, sender: "测试客户", kind: "text", content: "合成私信：有合作需求" }],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await navItem(page, "客户中心").click();
  await expect(page.getByRole("tab", { name: "客户档案" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "微信线索" })).toHaveCount(0);
  await page.goto("/#/customers/wechat");
  await expect(page).toHaveURL(/#\/workbench\/acquisition/);
  await page.setViewportSize({ width: 915, height: 980 });
  await expect(page.getByRole("tab", { name: "会话管理" })).toHaveAttribute("aria-selected", "true");
  const row = page.getByRole("row").filter({ hasText: "微信联测私信" });
  await expect(row.getByRole("button", { name: "查看聊天" })).toBeInViewport({ ratio: 1 });
  // 740px 已能放下默认列，在桌面端下限验证横向滚动后仍可进入会话。
  await page.setViewportSize({ width: 641, height: 980 });
  const list = page.locator(".wechat-conversation-records .ant-table-content");
  await expect.poll(() => list.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
    return node.scrollLeft;
  })).toBeGreaterThan(0);
  await row.locator("summary").click();
  await expect(row.getByText(/来源账号/)).toBeVisible();
  await row.locator("summary").click();
  await row.getByRole("button", { name: "查看聊天" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("合成私信：有合作需求")).toBeVisible();
  const select = dialog.getByRole("combobox", { name: "关联客户" });
  await select.click();
  await select.fill("微信私信联测客户");
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "微信私信联测客户" }).click();
  const saved = page.waitForResponse((response) => response.url().includes(`/wechat/conversations/${conversation.id}/customers`) && response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "保存关联" }).click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(200);
  expect((await response.json()).customer_ids).toEqual([customerId]);
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(row).toContainText("已关联 1 位客户");
  await page.goto(`/#/customers?customer_id=${customerId}`);
  await page.getByRole("dialog").getByRole("button", { name: "查看关联微信" }).click();
  await expect(page.getByRole("row").filter({ hasText: "微信联测私信" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "微信联测交易群" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText(/请在电脑端.*连接微信/)).toBeVisible();
  await expect(page.getByRole("button", { name: "连接微信" })).toHaveCount(0);
  await page.getByRole("button", { name: "查看聊天" }).click();
  await expect(dialog.getByText("合成私信：有合作需求")).toBeVisible();
  await expect(dialog.getByText(/微信私信联测客户/).first()).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByText("微信联测私信", { exact: true }).first()).toBeVisible();
});

async function groupWithHistory(request: APIRequestContext) {
  const key = randomUUID().slice(0, 8);
  const createCustomer = async (name: string) => {
    const response = await request.post(`${base}/customers`, { headers, data: { display_name: name + key } });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).customer;
  };
  const first = await createCustomer("群聊甲");
  const second = await createCustomer("群聊乙");
  const imported = await importWechat(request, { headers, data: {
    account: "group-" + key, conversation: "history-" + key, name: "档案回看群", kind: "GROUP", messages: [],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();
  const path = `${base}/wechat/conversations/${conversation.id}`;
  const link = async (customerIds: number[], expectedIds: number[]) => {
    const response = await request.put(path + "/customers", {
      headers, data: { customer_ids: customerIds, expected_customer_ids: expectedIds },
    });
    expect(response.status(), await response.text()).toBe(200);
  };
  const both = [first.id, second.id];
  await link(both, []);
  const saved = await request.post(path + "/followups", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: { customer_id: first.id, expected_latest_id: null, change_status: false, note: "甲的历史沟通记录" },
  });
  expect(saved.status(), await saved.text()).toBe(201);
  return { first, second, conversation, path, link, both, latestId: (await saved.json()).id };
}

for (const width of [1440, 390]) {
  test.describe(`微信跟进回执与历史归属 ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });

    test("刷新后重试不重复登记，合并显示原编号，拉黑后只读", async ({ page, request }) => {
      const { first, second, conversation, path, latestId } = await groupWithHistory(request);
      const open = async (id: number) => {
        await page.goto("about:blank");
        await page.goto(`/#/workbench/acquisition?customer_id=${id}&conversation_id=${conversation.id}`);
        await expect(panel.getByText("甲的历史沟通记录", { exact: true })).toBeVisible();
      };
      const panel = page.getByRole("region", { name: "人工跟进" });
      const note = panel.getByRole("textbox", { name: "跟进内容" });
      const submit = panel.getByRole("button", { name: "添加跟进" });
      await open(first.id);
      const posts: { status: number; key: string; expected: number }[] = [];
      await page.route("**/api/wechat/conversations/" + conversation.id + "/followups", async route => {
        const req = route.request();
        if (req.method() !== "POST") return route.continue();
        const response = await route.fetch();
        posts.push({ status: response.status(), key: req.headers()["idempotency-key"], expected: req.postDataJSON().expected_latest_id });
        if (posts.length === 1) return route.abort("timedout");
        return route.fulfill({ response });
      });
      const text = "同一条未变动的回访说明";
      await note.fill(text);
      await submit.click();
      await panel.getByRole("button", { name: "刷新记录" }).click();
      await expect(panel.getByText(text, { exact: true }).first()).toBeVisible();
      await expect(note).toHaveValue(text);
      await submit.click();
      await expect(note).toHaveValue("");
      expect(posts).toHaveLength(2);
      expect(posts[0]).toMatchObject({ status: 201, expected: latestId, key: expect.any(String) });
      expect(posts[1]).toEqual(posts[0]);
      const history = await request.get(path + "/followups?customer_id=" + first.id, { headers });
      expect((await history.json()).total).toBe(2);

      const merged = await request.post(base + "/customers/" + first.id + "/merge", { headers, data: {
        target_customer_id: second.id, expected_source_revision: first.revision, expected_target_revision: second.revision,
        reason: "核对历史归属",
      } });
      expect(merged.status(), await merged.text()).toBe(200);
      await open(second.id);
      await expect(panel.getByText(first.customer_no + "（历史关联）", { exact: true }).first()).toBeVisible();
      const disabled = await request.patch(base + "/customers/" + second.id + "/status", { headers, data: { status: "DISABLED", expected_revision: (await merged.json()).revision } });
      expect(disabled.status()).toBe(200);
      await open(second.id);
      await expect(panel.getByText(/已拉黑.*只读/)).toBeVisible();
      await expect(note).toHaveCount(0);
      await expect(submit).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}

test("群聊切换保留未放弃的草稿，解绑后两端从档案只读回看原客户", async ({ page, request }) => {
  const { first, second, conversation, link, both } = await groupWithHistory(request);
  const panel = page.getByRole("region", { name: "人工跟进" });
  const note = panel.getByRole("textbox", { name: "跟进内容" });
  const history = panel.getByText("甲的历史沟通记录", { exact: true });
  const chooseOther = async () => {
    await panel.getByRole("combobox", { name: "跟进对象" }).press("ArrowDown");
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: second.display_name }).click();
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("about:blank");
    await page.goto(`/#/workbench/acquisition?customer_id=${first.id}&conversation_id=${conversation.id}`);
    await expect(history).toBeVisible();
    await note.fill("甲的新草稿");
    await chooseOther();
    await page.getByRole("button", { name: "继续编辑" }).click();
    await expect(note).toHaveValue("甲的新草稿");
    await expect(history).toBeVisible();
    await chooseOther();
    await page.getByRole("button", { name: "放弃并切换" }).click();
    await expect(note).toBeEnabled();
    await expect(note).toHaveValue("");
    await expect(history).toHaveCount(0);
  }
  await link([second.id], both);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("about:blank");
    await page.goto(width > 640 ? `/#/customers?customer_id=${first.id}` : `/#/customers/profiles/${first.id}`);
    const latest = page.getByRole("region", { name: "最近一次人工跟进" });
    await expect(latest.getByText("甲的历史沟通记录")).toBeVisible();
    await latest.getByRole("button", { name: "查看原会话" }).click();
    await expect(history).toBeVisible();
    await expect(panel.getByText(/已解除关联.*只读/)).toBeVisible();
    await expect(note).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "添加跟进" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

for (const width of [1440, 390]) {
  test(`批量分析任务未配置模型时保留进度并可重试 ${width}`, async ({ page, request }) => {
    const id = randomUUID();
    const imported = await importWechat(request, { headers, data: {
      account: "batch-test", conversation: id, name: "批量分析联测", kind: "GROUP",
      messages: [{ server_id: id, sent_at: 1735689600, sender: "测试", kind: "text", content: "测试消息" }],
    } });
    expect(imported.status()).toBe(201);
    const created = await request.post(`${base}/wechat/batch-analyses`, {
      headers: { ...headers, "Idempotency-Key": id }, data: { conversation_ids: [(await imported.json()).id] },
    });
    expect(created.status(), await created.text()).toBe(201);
    const task = await created.json();
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/workbench/acquisition");
    await page.getByRole("tab", { name: "任务记录" }).click();
    const row = page.getByRole("row").filter({ hasText: `任务 ${task.id}：` });
    for (const label of ["继续处理", "重试失败项"]) {
      const response = page.waitForResponse(r => r.url().includes(`/batch-analyses/${task.id}/process`));
      await row.getByRole("button", { name: label }).click();
      expect((await response).status()).toBe(502);
      await expect(row.getByRole("button", { name: "重试失败项" })).toBeEnabled();
      await expect(row).toContainText("已处理 0 / 1");
    }
  });
}

test("微信助手进度短暂失败后自动恢复，切到手机停止本机轮询", async ({ page }) => {
  // 只模拟本机助手和授权回执，禁止依赖测试机器的真实微信会话。
  let reads = 0;
  await page.route("**/api/wechat/bridge-verify", route => route.fulfill({ json: { verified: true } }));
  await page.route("**/api/auth/collector-grants", route => route.fulfill({ json: { code: "fixture" } }));
  await page.route(/^http:\/\/127\.0\.0\.1:\d+\/(status|bind|command)$/, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/status") return route.fulfill({ json: { challenge: "a".repeat(43), proof: "fixture" } });
    if (path === "/bind") return route.fulfill({ json: { session: "b".repeat(43) } });
    const { command } = route.request().postDataJSON();
    if (command === "accounts") return route.fulfill({ json: { accounts: [{ wxid: "fixture" }] } });
    if (command === "auto_state") return route.fulfill({ json: { enabled: false } });
    if (command !== "job") return route.fulfill({ json: {} });
    reads += 1;
    if (reads === 2) return route.fulfill({ status: 500, json: { error: "临时读取失败" } });
    return route.fulfill({ json: { status: "RUNNING", message: reads === 1 ? "同步开始" : "进度已恢复" } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/workbench/acquisition");
  await page.clock.install();
  const tab = page.getByRole("tab", { name: "微信同步" });
  await tab.click();
  await page.getByRole("button", { name: "连接微信", exact: true }).click();
  await expect(page.getByText("同步开始", { exact: true })).toBeVisible();
  await expect(page.getByText(/无法获取同步进度/)).toBeVisible();
  await expect(page.getByText("进度已恢复", { exact: true })).toBeVisible();
  await expect(page.getByText(/无法获取同步进度/)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tab).toHaveCount(0);
  await expect(page.getByText(/请在电脑端.*连接微信/)).toBeVisible();
  const stopped = reads;
  await page.clock.fastForward(16000);
  expect(reads).toBe(stopped);
});
