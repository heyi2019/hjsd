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

test("群聊切换保留未放弃的草稿，解绑后两端从档案只读回看原客户", async ({ page, request }) => {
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
