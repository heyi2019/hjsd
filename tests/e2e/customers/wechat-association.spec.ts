import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { navItem } from "../support/api-stub";

const base = process.env.ERP_E2E_API_BASE!;
const headers = { "X-Dev-User": "admin" };

async function dropdownFor(page: Page, select: Locator) {
  const id = await select.getAttribute("aria-controls");
  if (!id) throw new Error("选择框缺少关联列表");
  return page.locator(".ant-select-dropdown:visible").filter({ has: page.locator(`[id="${id}"]`) });
}

async function importWechat(request: APIRequestContext, options: { headers: Record<string, string>; data: { account: string; conversation: string; name: string; kind: string; messages: unknown[] } }) {
  const { data } = options;
  const created = await request.post(`${base}/wechat/sync-tasks`, { headers: { ...options.headers, "Idempotency-Key": randomUUID() }, data: {
    device_id: "e2e-device", account: data.account, items: [{ source_id: data.conversation, name: data.name, kind: data.kind, requested_since: "1970-01-01", requested_until: "2100-01-01T00:00:00Z" }],
  } });
  if (created.status() !== 201) return created;
  const task = await created.json();
  return request.post(`${base}/wechat/sync-tasks/${task.id}/items/${task.items[0].id}/batches`, options);
}

test("Mac 助手窗口通过真实 HTTP 重试合成图片", async () => {
  test.skip(process.platform !== "darwin" || process.env.ERP_E2E_MAC_GUI !== "1", "需要显式启用本机 Mac 图形会话");
  const script = `
import os, sys, tempfile, time
from contextlib import ExitStack
from uuid import uuid4
from pathlib import Path
from tkinter import ttk, Toplevel
from urllib.request import Request, urlopen
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from scripts.ephemeral_test_db import MARKER, ROOT, validate_owned_database
sys.path.insert(0, str(ROOT))
from desktop.customers.wechat_collector import app
from desktop.customers.wechat_collector.media import media_collector
original_bridge = app.WebBridge
app.WebBridge = lambda identity, dispatch: original_bridge(identity, dispatch, port=int(os.environ['VITE_E2E_WECHAT_PORT']))
from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
from desktop.customers.wechat_collector.sync.sync_task_workflow import sync_selected
from desktop.customers.wechat_collector.transport import ErpClient
from desktop.customers.wechat_collector.auth.secure_store import SecureVault
from desktop.customers.wechat_collector.auth.login_session import remember_login
url = make_url(os.environ['E2E_DATABASE_URL'])
if os.environ.get('HEIJIN_EPHEMERAL_E2E') != '1' or url.host not in {'127.0.0.1', 'localhost', '::1'} or not validate_owned_database(url.database or '', 'e2e'):
    raise RuntimeError('拒绝连接非隔离测试环境')
engine = create_engine(url)
with engine.connect() as connection:
    assert connection.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()")) == MARKER
engine.dispose()
client = ErpClient(os.environ['ERP_E2E_API_BASE'].removesuffix('/api'))
client.login('admin', '12345678')
message = {'server_id': '42', 'chat_username': 'synthetic-gui', 'create_time': 1796928090, 'sender_username': 'customer', 'msg_type': 'image', 'content': '[合成图片]'}
app.run_wxkit = lambda args: {'messages': [message], 'skipped_shards': []}
image = bytes.fromhex('89504e470d0a1a0a') + b'synthetic image data'
def missing(*args): raise CollectorError('本地资源索引缺失', code='resource_missing')
media_collector.image_original = missing
with tempfile.TemporaryDirectory(prefix='wechat-gui-e2e-') as folder, ExitStack() as stack:
    vault = SecureVault(service='com.yiyouxuan.wechat-e2e.' + uuid4().hex)
    stack.callback(vault.clear)
    remember_login(vault, client, 'admin')
    app.SecureVault = lambda: vault
    ledger = AttachmentLedger(Path(folder) / 'ledger.db', client.draft_scope)
    app.AttachmentLedger.for_client = classmethod(lambda cls, actual: ledger)
    window = app.Application(); window.withdraw()
    deadline = time.monotonic() + 20
    while window.client is None and time.monotonic() < deadline:
        window.update(); time.sleep(0.05)
    assert window.client is not None and window.status.get() == '已恢复 ERP 登录。', window.status.get()
    assert window.user.get() == 'admin' and window.url.get() == client.server
    from urllib.parse import quote
    window.tk.call('::tk::mac::LaunchURL', 'yiyouxuan-wechat://open?server=' + quote(client.server, safe=''))
    deadline = time.monotonic() + 20
    while window.busy and time.monotonic() < deadline:
        window.update(); time.sleep(0.05)
    assert 'ERP 已登录' in window.status.get(), '运行中的助手未处理网页唤起事件'
    window.toggle_advanced()
    window.update_idletasks()
    assert window.load_button.winfo_width() >= window.load_button.winfo_reqwidth(), '读取会话按钮被截断'
    collector = window.make_collector(client, None, {'voice_enabled': False, 'image_enabled': False}, ledger)
    result = sync_selected(client, SyncTaskDraftStore(Path(folder) / 'draft.json', client.draft_scope),
        SyncCheckpointStore(Path(folder) / 'progress.db', client.draft_scope), 'synthetic-account',
        [{'username': 'synthetic-gui', 'display_name': '合成窗口客户'}], '2026-12-01', True, collector)
    assert result['errors'], '应先产生附件失败记录'
    entry = ledger.list_entries()[0]
    assert entry['status'] == 'FAILED' and entry['error_code'] == 'resource_missing', entry
    media_collector.image_original = lambda *args: ('synthetic.png', image)
    media_collector.decode_image = lambda data, account: data
    window.show_attachments(); window.update()
    dialog = next(w for w in window.winfo_children() if isinstance(w, Toplevel))
    tree = next(w for w in dialog.winfo_children() if isinstance(w, ttk.Treeview))
    button = next(w for w in dialog.winfo_children() if isinstance(w, ttk.Button))
    tree.selection_set(tree.get_children()[0]); button.invoke()
    deadline = time.monotonic() + 20
    while window.busy and time.monotonic() < deadline:
        window.update(); time.sleep(0.05)
    assert not window.busy, '重试超时'
    assert '1 个附件，0 个仍未完成' in window.status.get(), window.status.get()
    assert ledger.list_entries()[0]['status'] == 'RESOLVED'
    request = Request(client.server + '/api/wechat/messages/' + str(entry['target_id']) + '/image', headers={'Authorization': 'Bearer ' + client.token})
    with urlopen(request, timeout=10) as response: assert response.read() == image
    window.logout()
    deadline = time.monotonic() + 20
    while window.busy and time.monotonic() < deadline:
        window.update(); time.sleep(0.05)
    assert window.status.get() == '已退出 ERP 登录。', window.status.get()
    assert vault.load()['token'] == ''
    try: client.get('/auth/me')
    except CollectorError as exc: assert exc.code == 'auth_expired'
    else: raise AssertionError('服务器令牌未撤销')
    window.destroy()
print('GUI HTTP attachment retry passed')
`;
  const result = execFileSync(process.env.ERP_E2E_PYTHON ?? "python3", ["-c", script], { encoding: "utf8", timeout: 30000 });
  expect(result).toContain("GUI HTTP attachment retry passed");
});

/** 只给当前临时 E2E 数据库写入合成模型结果，绝不访问模型服务或开发库。 */
function seedSyntheticAnalyses(items: { conversation_id: number; message_id: number; lead: object | null }[]) {
  const script = `
import json, os, sys
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from scripts.ephemeral_test_db import MARKER, validate_owned_database
url = make_url(os.environ['E2E_DATABASE_URL'])
if (os.environ.get('HEIJIN_EPHEMERAL_E2E') != '1' or url.host not in {'127.0.0.1', 'localhost', '::1'}
        or not validate_owned_database(url.database or '', 'e2e')):
    raise RuntimeError('拒绝向非隔离 E2E 数据库写入合成分析')
engine = create_engine(url)
with Session(engine) as db:
    marker = db.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()"))
    if marker != MARKER:
        raise RuntimeError('E2E 数据库缺少所有权标记')
    for item in json.load(sys.stdin):
        db.execute(text('''INSERT INTO wechat_analyses
            (team_id, conversation_id, summary, evidence_ids, message_ids, lead_data, status, kind, created_by, updated_by)
            VALUES ((SELECT team_id FROM wechat_conversations WHERE id=:cid), :cid, '合成业务摘要', CAST(:ids AS json), CAST(:ids AS json), CAST(:lead AS json),
                    'COMPLETE', 'BATCH_SUMMARY', 'e2e', 'e2e')'''),
            {'cid': item['conversation_id'], 'ids': json.dumps([item['message_id']]),
             'lead': json.dumps(item['lead']) if item['lead'] is not None else None})
    db.commit()
engine.dispose()
`;
  execFileSync(process.env.ERP_E2E_PYTHON ?? "python3", ["-c", script], { input: JSON.stringify(items), stdio: ["pipe", "pipe", "pipe"] });
}

test("采集助手通过真实 HTTP 登录并同步选中的合成业务会话", async ({ page }) => {
  const script = `
import json, os, sys, tempfile
from pathlib import Path
from sqlalchemy.engine import make_url
from scripts.ephemeral_test_db import MARKER, ROOT, validate_owned_database
sys.path.insert(0, str(ROOT))
from desktop.customers.wechat_collector.collector import Collector
from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
from desktop.customers.wechat_collector.sync.sync_task_workflow import sync_selected
from desktop.customers.wechat_collector.transport import ErpClient
url = make_url(os.environ['E2E_DATABASE_URL'])
if os.environ.get('HEIJIN_EPHEMERAL_E2E') != '1' or not validate_owned_database(url.database or '', 'e2e'):
    raise RuntimeError('拒绝向非隔离环境同步')
from sqlalchemy import create_engine, text
engine = create_engine(url)
with engine.connect() as connection:
    marker = connection.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()"))
    if marker != MARKER:
        raise RuntimeError('E2E 数据库缺少所有权标记')
engine.dispose()
client = ErpClient(os.environ['ERP_E2E_API_BASE'].removesuffix('/api'))
client.login('admin', '12345678')
def runner(args):
    assert args[args.index('--chat') + 1] == 'synthetic-selected'
    offset = int(args[args.index('--offset') + 1])
    return {'messages': [] if offset else [{'server_id': '101', 'chat_username': 'synthetic-selected',
        'create_time': 1796928090, 'sender_username': 'synthetic-customer', 'msg_type': 'text', 'content': '合成助手同步：咨询长期合作'}], 'skipped_shards': []}
collector = Collector(runner, client.upload)
with tempfile.TemporaryDirectory(prefix='wechat-e2e-sync-') as folder:
    root = Path(folder)
    result = sync_selected(client, SyncTaskDraftStore(root / 'draft.json', client.draft_scope),
        SyncCheckpointStore(root / 'progress.db', client.draft_scope), 'synthetic-account',
        [{'username': 'synthetic-selected', 'display_name': '助手同步测试客户'}], '2026-12-01', True, collector)
    assert result['count'] == 1 and result['conversation_ids'] == [collector.conversation_id]
    print(json.dumps({'id': collector.conversation_id, 'task_id': result['task_id']}))
`;
  const raw = execFileSync(process.env.ERP_E2E_PYTHON ?? "python3", ["-c", script], { encoding: "utf8" });
  expect(JSON.parse(raw).id).toBeGreaterThan(0);
  await page.goto("/#/workbench/acquisition");
  const row = page.getByRole("row").filter({ hasText: "助手同步测试客户" });
  await row.getByRole("button", { name: "查看聊天" }).click();
  await expect(page.getByRole("dialog").getByText("合成助手同步：咨询长期合作")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
  await page.getByRole("tab", { name: "任务记录" }).click();
  const history = page.getByRole("region", { name: "同步历史" });
  await expect(history).toContainText("助手同步测试客户");
  await expect(history).toContainText("已提交 1 条");
  await expect(history).toContainText("已完成");
});

test("同步历史显示持久化的会话范围和失败类别", async ({ page, request }) => {
  const created = await request.post(`${base}/wechat/sync-tasks`, { headers: { ...headers, "Idempotency-Key": "e2e-sync-history" }, data: {
    device_id: "synthetic-device", account: "synthetic-account", items: [{ source_id: "synthetic-chat", name: "同步历史客户", kind: "PRIVATE", requested_since: "2026-12-01", requested_until: "2026-12-11T12:00:00Z" }],
  } });
  expect(created.status(), await created.text()).toBe(201);
  const task = await created.json();
  const updated = await request.put(`${base}/wechat/sync-tasks/${task.id}/items/${task.items[0].id}`, { headers, data: {
    expected_status: "PENDING", status: "PARTIAL", submitted_count: 2, first_message_at: 100, last_message_at: 200, error_code: "ATTACHMENT_INCOMPLETE",
  } });
  expect(updated.status(), await updated.text()).toBe(200);
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("tab", { name: "任务记录" }).click();
  const history = page.getByRole("region", { name: "同步历史" });
  await expect(history).toContainText("同步历史客户");
  await expect(history).toContainText("附件未完成");
  await expect(history).toContainText("已提交 2 条");
  await page.setViewportSize({ width: 820, height: 900 });
  const row = history.getByRole("row").filter({ hasText: "同步历史客户" });
  await expect(row.getByRole("cell").last()).toHaveCSS("white-space", "nowrap");
  const scroller = history.locator(".ant-table-content");
  await expect.poll(() => scroller.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
    return node.scrollLeft;
  })).toBeGreaterThan(0);
  await scroller.evaluate((node) => { node.scrollLeft = 0; });
  await row.getByRole("button").click();
  await expect(history).toContainText("synthetic-account");
});

test("真实微信会话展示原文并将交易群关联多个客户", async ({ page, request }) => {
  page.setDefaultTimeout(10000);
  const customerIds: number[] = [];
  for (const name of ["微信联测客户甲", "微信联测客户乙"]) {
    const response = await request.post(`${base}/customers`, { headers, data: { display_name: name } });
    expect(response.status(), await response.text()).toBe(201);
    customerIds.push((await response.json()).customer.id);
  }
  const imported = await importWechat(request, { headers, data: {
    account: "e2e-account", conversation: "e2e-group", name: "微信联测交易群", kind: "GROUP",
    messages: [{ server_id: "e2e-message", sent_at: 1735689600, sender: "测试员工", kind: "text", content: "合成聊天：客户有合作意向" }],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();

  await page.goto("/#/workbench");
  const toolGroup = page.getByRole("group", { name: "快捷操作" });
  const card = toolGroup.getByRole("button", { name: "AI获客分析" });
  await expect(card).toBeVisible();
  await expect.poll(() => card.evaluate((button) => {
    const bounds = button.closest('[role="group"]')?.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return bounds && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  })).toBe(true);
  await card.click();
  await expect(page).toHaveURL(/#\/workbench\/acquisition/);
  await expect(page.getByRole("region", { name: "AI获客分析" })).toBeVisible();
  await expect(page.getByRole("button", { name: "选中筛选结果" })).toBeEnabled();
  const row = page.getByRole("row").filter({ hasText: "微信联测交易群" });
  await expect(row).toContainText("待关联");
  await row.getByRole("button", { name: "查看聊天" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("合成聊天：客户有合作意向")).toBeVisible();
  const customerSelect = dialog.getByRole("combobox", { name: "关联客户" });
  for (const name of ["微信联测客户甲", "微信联测客户乙"]) {
    await customerSelect.click();
    await customerSelect.fill(name);
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: name }).click();
  }
  const discard = page.getByRole("dialog", { name: "放弃未保存的修改？" });
  await dialog.getByRole("button", { name: "关闭" }).click();
  await discard.getByRole("button", { name: "继续编辑" }).click();
  await expect(discard).toBeHidden();
  const saved = page.waitForResponse((response) => response.url().includes(`/wechat/conversations/${conversation.id}/customers`) && response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "保存关联" }).click();
  const savedResponse = await saved;
  expect(savedResponse.status(), await savedResponse.text()).toBe(200);
  expect((await savedResponse.json()).customer_ids.sort()).toEqual(customerIds.sort());
  const followup = dialog.getByRole("region", { name: "人工跟进" });
  const followupTarget = followup.getByRole("combobox", { name: "跟进对象" });
  const followupTargetControl = followupTarget.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]");
  await followupTargetControl.click();
  const followupMenu = await dropdownFor(page, followupTarget);
  await followupMenu.getByText("微信联测客户甲", { exact: false }).click();
  await followup.getByRole("textbox", { name: "跟进内容" }).fill("甲客户下周确认合作");
  await dialog.locator(".ant-modal-close").click();
  await discard.getByRole("button", { name: "继续编辑" }).click();
  await expect(discard).toBeHidden();
  await expect(followup.getByRole("textbox", { name: "跟进内容" })).toHaveValue("甲客户下周确认合作");
  const followed = page.waitForResponse((response) => response.url().includes(`/wechat/conversations/${conversation.id}/followups`) && response.request().method() === "POST");
  await followup.getByRole("button", { name: "添加跟进" }).click();
  expect((await followed).status()).toBe(201);
  await expect(followup.getByText("甲客户下周确认合作")).toBeVisible();
  await followupTargetControl.click();
  await followupMenu.getByText("微信联测客户乙", { exact: false }).click();
  await expect(followup.getByText("甲客户下周确认合作")).toHaveCount(0);
  await followupTargetControl.click();
  await followupMenu.getByText("微信联测客户甲", { exact: false }).click();
  await expect(followup.getByText("甲客户下周确认合作")).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(row).toContainText("已关联 2 位客户");
  await row.getByRole("button", { name: "查看聊天" }).click();
  const reopened = page.getByRole("dialog").getByRole("region", { name: "人工跟进" });
  const reopenedTarget = reopened.getByRole("combobox", { name: "跟进对象" });
  await reopenedTarget.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").click();
  const reopenedMenu = await dropdownFor(page, reopenedTarget);
  await expect(reopenedMenu.getByText("微信联测客户甲", { exact: false })).toBeVisible();
  await expect(reopenedMenu.getByText("微信联测客户乙", { exact: false })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "AI获客分析" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "微信联测交易群" })).toContainText("已关联 2 位客户");
  for (const customerId of customerIds) {
    await page.goto(`/#/customers?customer_id=${customerId}`);
    const customerDialog = page.getByRole("dialog");
    await customerDialog.getByRole("button", { name: "查看关联微信" }).click();
    await expect(page).toHaveURL(new RegExp(`#/workbench/acquisition\\?customer_id=${customerId}$`));
    await expect(page.getByRole("region", { name: "AI获客分析" })).toBeVisible();
    const relatedRow = page.getByRole("row").filter({ hasText: "微信联测交易群" });
    await expect(relatedRow).toBeVisible();
    await relatedRow.getByRole("button", { name: "查看聊天" }).click();
    const customerFollowup = page.getByRole("dialog").getByRole("region", { name: "人工跟进" });
    const expectedName = customerId === customerIds[0] ? "微信联测客户甲" : "微信联测客户乙";
    await expect(customerFollowup.getByText(expectedName, { exact: false })).toBeVisible();
    if (customerId === customerIds[0]) await expect(customerFollowup.getByText("甲客户下周确认合作")).toBeVisible();
    else await expect(customerFollowup.getByText("甲客户下周确认合作")).toHaveCount(0);
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
  }
});

test("交易群关联客户不在搜索结果时仍显示名称", async ({ page, request }) => {
  const created = await request.post(`${base}/customers`, { headers, data: { display_name: "关联显示客户" } });
  expect(created.status(), await created.text()).toBe(201);
  const customer = (await created.json()).customer;
  const imported = await importWechat(request, { headers, data: {
    account: "e2e-account", conversation: "e2e-existing-customer", name: "关联显示交易群", kind: "GROUP",
    messages: [{ server_id: "e2e-existing-message", sent_at: 1735689600, sender: "测试客户", kind: "text", content: "合成客户消息" }],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();
  const linked = await request.put(`${base}/wechat/conversations/${conversation.id}/customers`, { headers, data: { customer_ids: [customer.id], expected_customer_ids: [] } });
  expect(linked.status(), await linked.text()).toBe(200);
  let searched = 0;
  await page.route((url) => url.pathname === "/api/customers/options", async (route) => {
    searched += 1;
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("row").filter({ hasText: "关联显示交易群" }).getByRole("button", { name: "查看聊天" }).click();
  const dialog = page.getByRole("dialog");
  const selector = dialog.getByRole("combobox", { name: "关联客户" }).locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]");
  await expect(selector).toContainText("关联显示客户");
  expect(searched).toBeGreaterThan(0);
});

test("长会话默认先显示最新消息", async ({ page, request }) => {
  const imported = await importWechat(request, { headers, data: {
    account: "e2e-message-order", conversation: "chat", name: "最新消息测试", kind: "PRIVATE",
    messages: Array.from({ length: 101 }, (_, i) => ({ server_id: String(i + 1), sent_at: 1735689600 + i,
      sender: "测试客户", kind: "text", content: `合成消息-${i}` })),
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("row").filter({ hasText: "最新消息测试" }).getByRole("button", { name: "查看聊天" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("最新消息在前")).toBeVisible();
  await expect(dialog.getByText("合成消息-100", { exact: true })).toBeVisible();
  await expect(dialog.getByText("合成消息-0", { exact: true })).toHaveCount(0);
  const changeSize = async (table: Locator, size: number, path: string) => {
    await table.locator(".ant-pagination-options .ant-select-selector").click();
    const loaded = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith(path) && url.searchParams.get("limit") === String(size) && url.searchParams.get("offset") === "0";
    }, { timeout: 8000 });
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: new RegExp(`^${size}\\s`) }).click();
    expect((await loaded).status()).toBe(200);
  };
  const messages = dialog.locator(".wechat-chat-messages");
  await changeSize(messages, 10, "/messages");
  await expect(messages.locator("tr.ant-table-row")).toHaveCount(10);
  await messages.locator(".ant-pagination-item-2").click();
  await expect(dialog.getByText("合成消息-90", { exact: true })).toBeVisible();
  const followups = dialog.getByRole("region", { name: "人工跟进" });
  await followups.getByLabel("跟进内容").fill("已查看聊天");
  await followups.getByRole("button", { name: "添加跟进" }).click();
  await expect(followups.getByText("已查看聊天", { exact: true })).toBeVisible();
  await followups.getByLabel("跟进内容").fill("下次联系");
  await changeSize(followups, 20, "/followups");
  await expect(followups.locator(".ant-pagination-options")).toContainText("20");
  await expect(followups.getByLabel("跟进内容")).toHaveValue("下次联系");
  await dialog.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("dialog", { name: "放弃未保存的修改？" }).getByRole("button", { name: "放弃修改" }).click();
  await expect(dialog).toBeHidden();
  const conversations = page.locator(".wechat-conversation-records");
  await changeSize(conversations, 50, "/wechat/conversations");
  await expect(conversations.locator(".ant-pagination-options")).toContainText("50");
  await expect(conversations.getByText("最新消息测试", { exact: true })).toBeVisible();
  await page.getByRole("row").filter({ hasText: "最新消息测试" }).getByRole("button", { name: "查看聊天" }).click();
  await page.setViewportSize({ width: 195, height: 422 });
  const pager = messages.locator(".ant-pagination");
  await expect(pager.locator(".ant-pagination-options")).toBeVisible();
  for (const selector of [".ant-pagination-prev", ".ant-pagination-next", ".ant-pagination-options"]) {
    await expect.poll(() => pager.locator(selector).evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth;
    })).toBe(true);
  }
});

test("会话分析结果可通过页面导出", async ({ page, request }) => {
  const imported = await importWechat(request, { headers, data: {
    account: "e2e-analysis-export", conversation: "chat", name: "分析导出会话", kind: "PRIVATE",
    messages: [{ server_id: "1", sent_at: 1735689600, sender: "测试客户", kind: "text", content: "合成合作需求" }],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();
  seedSyntheticAnalyses([{ conversation_id: conversation.id, message_id: conversation.message_ids["1"], lead: { business_types: ["COOP"], intention: "HIGH" } }]);
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("row").filter({ hasText: "分析导出会话" }).getByRole("button", { name: "查看聊天" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("dialog").getByRole("button", { name: "导出分析 JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`微信分析-${conversation.id}.json`);
  const path = await download.path();
  expect(path).not.toBeNull();
  const exported = JSON.parse(await readFile(path!, "utf8"));
  expect(exported.conversation.id).toBe(conversation.id);
  expect(exported.analyses[0].summary).toBe("合成业务摘要");
  expect(exported.analyses[0].evidence_ids).toEqual([conversation.message_ids["1"]]);
});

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
  const selection = row.getByRole("cell").first();
  await expect.poll(() => selection.evaluate((cell) => cell.clientWidth)).toBeLessThan(70);
  await expect(row.getByRole("cell").filter({ hasText: "微信联测私信" })).toHaveCSS("white-space", "nowrap");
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

test("只有微信查看权限时工具区单卡完整显示并可进入", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "viewer"));
  await page.goto("/#/workbench");
  const desktop = page.getByRole("group", { name: "快捷操作" });
  await expect(desktop.getByRole("button", { name: "AI获客分析" })).toBeVisible();
  await expect(desktop.getByRole("button", { name: "AI 找号" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const tools = page.getByRole("region", { name: "工具" });
  const card = tools.getByRole("button", { name: "AI获客分析" });
  await expect(card).toBeVisible();
  await expect(tools.getByRole("button", { name: "AI 找号" })).toHaveCount(0);
  // H5 工具分组为 display: contents，需在同一动画帧内核对卡片与实际网格边界。
  await expect.poll(() => card.evaluate((button) => {
    const bounds = button.closest(".ui-entry-row")?.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return bounds && rect.left >= bounds.left && rect.right <= bounds.right
      && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  })).toBe(true);
  await card.click();
  await expect(page).toHaveURL(/#\/workbench\/acquisition/);
  await expect(page.getByRole("region", { name: "AI获客分析" })).toBeVisible();
  await expect(page.getByRole("button", { name: "选中筛选结果" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "批量分析所选会话" })).toHaveCount(0);
});

test("真实接口按业务类型和合作意向筛选，待确认与未分析分开呈现", async ({ page, request }) => {
  const fixtures = [
    { source: "lead-high", name: "获客筛选高意向群", kind: "GROUP" },
    { source: "lead-unknown", name: "获客筛选待确认", kind: "PRIVATE" },
    { source: "lead-pending", name: "获客筛选未分析", kind: "PRIVATE" },
  ] as const;
  const created: { id: number; messageId: number }[] = [];
  for (const fixture of fixtures) {
    const response = await importWechat(request, { headers, data: {
      account: "e2e-lead-account", conversation: fixture.source, name: fixture.name, kind: fixture.kind,
      messages: [{ server_id: "synthetic-1", sent_at: 1735689600, sender: "合成客户", kind: "text", content: "合成测试内容" }],
    } });
    expect(response.status(), await response.text()).toBe(201);
    const item = await response.json();
    created.push({ id: item.id, messageId: item.message_ids["synthetic-1"] });
  }
  seedSyntheticAnalyses([
    { conversation_id: created[0].id, message_id: created[0].messageId, lead: { business_types: ["BUY"], intention: "HIGH", demand: "预算五千", follow_up: "确认区服" } },
    { conversation_id: created[1].id, message_id: created[1].messageId, lead: null },
  ]);
  const afterAnalysis = await importWechat(request, { headers, data: {
    account: "e2e-lead-account", conversation: fixtures[0].source, name: fixtures[0].name, kind: fixtures[0].kind,
    messages: [{ server_id: "synthetic-new", sent_at: 1735603200, sender: "合成客户", kind: "text", content: "补入较早的合成消息" }],
  } });
  expect(afterAnalysis.status(), await afterAnalysis.text()).toBe(201);

  await page.goto("/#/workbench/acquisition");
  await page.getByRole("button", { name: "筛选说明" }).hover();
  await expect(page.getByRole("tooltip")).toContainText("群聊分析反映会话内容，不能直接认定每位关联客户的意向");
  const high = page.getByRole("row").filter({ hasText: fixtures[0].name });
  const unknown = page.getByRole("row").filter({ hasText: fixtures[1].name });
  const pending = page.getByRole("row").filter({ hasText: fixtures[2].name });
  await expect(high).toContainText("买号");
  await expect(high).toContainText("高意向");
  await expect(high).toContainText("预算五千");
  await expect(high).toContainText("有新消息待分析");
  await expect(unknown).toContainText("待确认");
  await expect(unknown).not.toContainText("有新消息待分析");
  await expect(pending).toContainText("待分析");
  await expect(pending).not.toContainText("有新消息待分析");
  await expect(pending).not.toContainText("低意向");

  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await page.getByRole("combobox", { name: "业务类型" }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("买号", { exact: true }).click();
  await page.getByRole("combobox", { name: "合作意向" }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("高意向", { exact: true }).click();
  await expect(high).toBeVisible();
  await expect(high).toContainText("有新消息待分析");
  await expect(unknown).toHaveCount(0);
  await expect(pending).toHaveCount(0);

  await page.reload();
  await page.getByRole("combobox", { name: "合作意向" }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("待确认", { exact: true }).click();
  await expect(unknown).toBeVisible();
  await expect(high).toHaveCount(0);
  await expect(pending).toHaveCount(0);
});

test("聊天关键词和最近沟通日期组合筛选并用于批量选择", async ({ page, request }) => {
  const stamp = (day: string) => Date.parse(`${day}T12:00:00+08:00`) / 1000;
  const fixtures = [
    { name: "沟通筛选命中", source: "text-hit", messages: [
      { server_id: "old", sent_at: stamp("2024-12-25"), sender: "合成客户", kind: "text", content: "咨询采购%渠道" },
      { server_id: "recent", sent_at: stamp("2025-01-09"), sender: "合成客户", kind: "text", content: "稍后确认" },
    ] },
    { name: "沟通筛选时间外", source: "time-outside", messages: [
      { server_id: "recent", sent_at: stamp("2025-02-01"), sender: "合成客户", kind: "text", content: "咨询采购%渠道" },
    ] },
    { name: "沟通筛选关键词不同", source: "keyword-different", messages: [
      { server_id: "recent", sent_at: stamp("2025-01-09"), sender: "合成客户", kind: "text", content: "咨询采购X渠道" },
    ] },
    { name: "沟通筛选无消息", source: "no-messages", messages: [] },
  ];
  for (const fixture of fixtures) {
    const response = await importWechat(request, { headers, data: {
      account: "e2e-message-filter", conversation: fixture.source, name: fixture.name, kind: "PRIVATE", messages: fixture.messages,
    } });
    expect(response.status(), await response.text()).toBe(201);
  }
  await page.goto("/#/workbench/acquisition");
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  await page.getByRole("textbox", { name: "搜索会话" }).fill("沟通筛选");
  await page.getByRole("textbox", { name: "搜索聊天内容" }).fill("采购%渠道");
  await page.getByRole("button", { name: "搜索会话" }).click();
  await expect(row("沟通筛选命中")).toBeVisible();
  await expect(row("沟通筛选时间外")).toBeVisible();
  await expect(row("沟通筛选关键词不同")).toHaveCount(0);
  await expect(row("沟通筛选无消息")).toHaveCount(0);

  await page.getByRole("button", { name: "筛选", exact: true }).click();
  const from = page.getByPlaceholder("沟通开始日期");
  const to = page.getByPlaceholder("沟通结束日期");
  await from.fill("2025-01-08");
  await from.press("Enter");
  await to.fill("2025-01-10");
  await to.press("Enter");
  await expect(row("沟通筛选命中")).toBeVisible();
  await expect(row("沟通筛选时间外")).toHaveCount(0);
  await expect(row("沟通筛选关键词不同")).toHaveCount(0);
  const selection = page.waitForRequest((outgoing) => {
    const url = new URL(outgoing.url());
    return url.pathname.endsWith("/wechat/conversations/manageable-ids");
  });
  await page.getByRole("button", { name: "选中筛选结果" }).click();
  const query = new URL((await selection).url()).searchParams;
  expect(query.has("limit") || query.has("offset")).toBe(false);
  expect(query.get("keyword")).toBe("沟通筛选");
  expect(query.get("message_keyword")).toBe("采购%渠道");
  expect(query.get("last_message_from")).toBe(String(Date.parse("2025-01-08T00:00:00+08:00") / 1000));
  expect(query.get("last_message_to")).toBe(String(Date.parse("2025-01-10T23:59:59+08:00") / 1000));
  await expect(page.getByText("已选 1 个可维护会话")).toBeVisible();
  await expect(row("沟通筛选命中").getByRole("checkbox", { name: "选择会话 沟通筛选命中" })).toBeChecked();

  const range = page.locator(".ant-picker-range").filter({ has: from });
  await range.hover();
  await range.locator(".ant-picker-clear").click();
  await expect(row("沟通筛选时间外")).toBeVisible();
  await expect(row("沟通筛选关键词不同")).toHaveCount(0);
  await page.getByRole("button", { name: "选中筛选结果" }).click();
  await expect(page.getByText("已选 2 个可维护会话")).toBeVisible();
  await page.getByRole("textbox", { name: "搜索聊天内容" }).fill("");
  await page.getByRole("button", { name: "搜索会话" }).click();
  await expect(row("沟通筛选关键词不同")).toBeVisible();
  await expect(row("沟通筛选无消息")).toBeVisible();
  await page.getByRole("button", { name: "选中筛选结果" }).click();
  await expect(page.getByText("已选 4 个可维护会话")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "清空选择" }).click();
  await expect(page.getByRole("button", { name: "批量分析所选会话" })).toBeDisabled();
  await page.getByRole("button", { name: "选中筛选结果" }).click();
  await expect(page.getByText("已选 4 个可维护会话")).toBeVisible();
  await page.getByRole("checkbox", { name: "选择会话 沟通筛选命中" }).uncheck();
  await expect(page.getByText("已选 3 个可维护会话")).toBeVisible();
});

test("获客规则可保存并用于筛选，停用和改名不改写历史分类", async ({ page, request }) => {
  const openRules = async () => {
    await page.goto("/#/settings");
    await page.getByRole("tab", { name: "AI 配置", exact: true }).click();
    await page.getByRole("tab", { name: "AI 获客", exact: true }).click();
    const section = page.getByRole("region", { name: "获客分类规则" });
    await expect(section.getByRole("button", { name: "新增业务分类" })).toBeEnabled();
    return section;
  };
  let section = await openRules();
  const index = await section.locator('input[aria-label^="分类编码 "]').count() + 1;
  await section.getByRole("button", { name: "新增业务分类" }).click();
  await section.getByRole("textbox", { name: `分类编码 ${index}` }).fill("BULK_E2E");
  await section.getByRole("textbox", { name: `分类名称 ${index}` }).fill("团购合作");
  await section.getByRole("textbox", { name: `分类关键词 ${index}` }).fill("团购,批量");
  const save = page.waitForResponse((response) => response.url().endsWith("/wechat/lead-rules") && response.request().method() === "PUT");
  await section.getByRole("button", { name: "保存获客规则" }).click();
  const saved = await save;
  expect(saved.status(), await saved.text()).toBe(200);
  expect((await saved.json()).business_types).toContainEqual({ code: "BULK_E2E", label: "团购合作", enabled: true, keywords: ["团购", "批量"] });

  await page.reload();
  section = await openRules();
  await expect(section.getByRole("textbox", { name: `分类编码 ${index}` })).toHaveValue("BULK_E2E");
  await expect(section.getByRole("textbox", { name: `分类名称 ${index}` })).toHaveValue("团购合作");
  await expect(section.getByRole("textbox", { name: `分类关键词 ${index}` })).toHaveValue("团购，批量");

  const imported = await importWechat(request, { headers, data: {
    account: "e2e-rule-account", conversation: "rule-customer", name: "规则联测交易群", kind: "GROUP",
    messages: [{ server_id: "rule-message", sent_at: 1735689600, sender: "合成客户", kind: "text", content: "合成合作沟通" }],
  } });
  expect(imported.status(), await imported.text()).toBe(201);
  const conversation = await imported.json();
  seedSyntheticAnalyses([{ conversation_id: conversation.id, message_id: conversation.message_ids["rule-message"], lead: {
    business_types: ["BULK_E2E"], business_type_labels: { BULK_E2E: "团购合作" }, intention: "HIGH", demand: null, follow_up: null,
  } }]);
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await page.getByRole("combobox", { name: "业务类型" }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("团购合作", { exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: "规则联测交易群" });
  await expect(row).toContainText("团购合作");

  section = await openRules();
  await section.getByRole("textbox", { name: `分类名称 ${index}` }).fill("团购合作新名");
  await section.getByRole("switch", { name: `启用分类 ${index}` }).click();
  const stopSave = page.waitForResponse((response) => response.url().endsWith("/wechat/lead-rules") && response.request().method() === "PUT");
  await section.getByRole("button", { name: "保存获客规则" }).click();
  const stopped = await stopSave;
  expect(stopped.status(), await stopped.text()).toBe(200);
  expect((await stopped.json()).business_types).toContainEqual({ code: "BULK_E2E", label: "团购合作新名", enabled: false, keywords: ["团购", "批量"] });
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await page.getByRole("combobox", { name: "业务类型" }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("团购合作新名（已停用）", { exact: true }).click();
  await expect(row).toContainText("团购合作");
  await expect(row).not.toContainText("团购合作新名");
});

test("采集助手有效期在 AI 获客设置中保存且网页提供启动入口", async ({ page, request }) => {
  const openSettings = async () => {
    await expect(page.getByRole("navigation", { name: "业务字典目录" })).toBeVisible();
    for (const name of ["AI 配置", "AI 获客"]) {
      const tab = page.getByRole("tab", { name, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    }
  };
  await page.goto("/#/settings");
  await openSettings();
  const section = page.getByRole("region", { name: "微信助手登录设置" });
  const hours = section.getByRole("spinbutton", { name: "微信助手登录有效期（小时）" });
  await expect(hours).toHaveValue("72");
  await hours.fill("36");
  const saved = page.waitForResponse((response) => response.url().endsWith("/auth/collector-settings") && response.request().method() === "PUT");
  await section.getByRole("button", { name: "保存登录有效期" }).click();
  expect((await saved).status()).toBe(200);
  try {
    await page.reload();
    await openSettings();
    await expect(hours).toHaveValue("36");
  } finally {
    const restored = await request.put(`${base}/auth/collector-settings`, {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { hours: 72, expected_hours: 36 },
    });
    expect(restored.status()).toBe(200);
  }
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("tab", { name: "微信同步" }).click();
  await expect(page.getByRole("button", { name: "连接微信", exact: true })).toBeVisible();
});


test("网页确认后采集助手自动绑定当前 ERP 账号", async ({ page, baseURL }) => {
  const script = `
import os, sys
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from scripts.ephemeral_test_db import MARKER, ROOT, validate_owned_database
sys.path.insert(0, str(ROOT))
from desktop.customers.wechat_collector.auth.browser_login import login_via_browser
from desktop.customers.wechat_collector.transport import ErpClient
url = make_url(os.environ['E2E_DATABASE_URL'])
if os.environ.get('HEIJIN_EPHEMERAL_E2E') != '1' or not validate_owned_database(url.database or '', 'e2e'):
    raise RuntimeError('拒绝连接非隔离环境')
engine = create_engine(url)
with engine.connect() as connection:
    assert connection.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()")) == MARKER
engine.dispose()
client = ErpClient(os.environ['ERP_E2E_FRONTEND_URL'])
def open_page(url):
    print('AUTH_URL:' + url, flush=True)
    return True
username = login_via_browser(client, open_browser=open_page, timeout=30)
assert client.get('/auth/me')['username'] == username
print('LOGIN_OK:' + username, flush=True)
`;
  const child = spawn(process.env.ERP_E2E_PYTHON ?? "python3", ["-u", "-c", script], { env: { ...process.env, ERP_E2E_FRONTEND_URL: baseURL } });
  let stdout = ""; let stderr = "";
  child.stderr.setEncoding("utf8"); child.stderr.on("data", (chunk: string) => { stderr += chunk; });
  const exited = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  const authorizationUrl = new Promise<string>((resolve, reject) => {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; const match = stdout.match(/AUTH_URL:([^\n]+)\n/); if (match) resolve(match[1]); });
    child.once("exit", (code) => { if (!stdout.includes("AUTH_URL:")) reject(new Error(`助手未启动授权：${code} ${stderr}`)); });
  });
  try {
    const url = await authorizationUrl;
    await page.goto(url);
    await expect(page.getByText(/当前 ERP 账号：seeduser1/)).toBeVisible();
    await page.getByRole("button", { name: "确认连接微信助手" }).click();
    await expect(page.getByText("授权请求已送达，请返回 ERP 页面等待自动连接。")).toBeVisible();
    expect(await exited, stderr).toBe(0);
    expect(stdout).toContain("LOGIN_OK:seeduser1");
  } finally { if (child.exitCode === null) child.kill(); }
});

test("网页连接本机助手并同步所选合成会话", async ({ page, request }) => {
  test.skip(process.platform !== "darwin" || process.env.ERP_E2E_MAC_GUI !== "1", "需要显式启用本机 Mac 图形会话");
  const login = await request.post(`${base}/auth/login`, { data: { username: "admin", password: "12345678" } });
  expect(login.ok()).toBeTruthy();
  const { access_token: token } = await login.json();
  await page.route("**/api/**", (route) => route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${token}` } }));
  const script = `
import os, sys, time, tempfile, signal
from pathlib import Path
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from scripts.ephemeral_test_db import MARKER, ROOT, validate_owned_database
sys.path.insert(0, str(ROOT))
from desktop.customers.wechat_collector import app
original_bridge = app.WebBridge
app.WebBridge = lambda identity, dispatch: original_bridge(identity, dispatch, port=int(os.environ['VITE_E2E_WECHAT_PORT']))
from desktop.customers.wechat_collector.transport import ErpClient
url = make_url(os.environ['E2E_DATABASE_URL'])
if os.environ.get('HEIJIN_EPHEMERAL_E2E') != '1' or not validate_owned_database(url.database or '', 'e2e'):
    raise RuntimeError('拒绝连接非隔离环境')
engine = create_engine(url)
with engine.connect() as connection:
    assert connection.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()")) == MARKER
engine.dispose()
client = ErpClient('http://127.0.0.1:' + os.environ['ERP_E2E_FRONTEND_PORT'])
client.login('admin', '12345678')
sent = int(time.time())
def runner(args):
    if args[0] == 'accounts': return [{'wxid': 'synthetic-web-account'}]
    if args[0] == 'sessions': return [{'username': 'synthetic-web-chat', 'display_name': '网页合成客户', 'is_group': False, 'last_timestamp': sent}]
    if args[0] == 'contacts': return []
    if args[0] == 'keys': return []
    if args[0] == 'messages': return {'messages': [{'server_id': '1', 'chat_username': 'synthetic-web-chat', 'create_time': sent, 'sender_username': 'synthetic-customer', 'msg_type': 'text', 'content': '网页同步合成消息'}], 'skipped_shards': []}
    raise RuntimeError('unexpected command')
app.run_wxkit = runner
folder = tempfile.TemporaryDirectory(prefix='wechat-web-e2e-')
root = Path(folder.name)
app.SyncTaskDraftStore.for_client = classmethod(lambda cls, actual: cls(root / 'sync.json', actual.draft_scope))
app.SyncCheckpointStore.for_client = classmethod(lambda cls, actual: cls(root / 'checkpoint.sqlite', actual.draft_scope))
app.AttachmentLedger.for_client = classmethod(lambda cls, actual: cls(root / 'ledger.sqlite', actual.draft_scope))
app.DraftStore.for_client = classmethod(lambda cls, actual: cls(root / 'analysis.json', actual.draft_scope))
app.Application.restore_saved_login = lambda self: None
window = app.Application(); window.withdraw(); window.client = client
print('APP_READY', flush=True)
if sys.stdin.readline().strip() != 'start': raise RuntimeError('测试助手未接到启动信号')
window.start_web_bridge(client, 'admin')
if window.web_bridge is None: raise RuntimeError('本机助手连接端口不可用')
signal.signal(signal.SIGTERM, lambda *_: window.quit())
print('BRIDGE_READY', flush=True)
window.mainloop()
window.stop_web_bridge(); window.destroy(); folder.cleanup()
`;
  const child = spawn(process.env.ERP_E2E_PYTHON ?? "python3", ["-u", "-c", script], { env: process.env });
  let stderr = ""; child.stderr.setEncoding("utf8"); child.stderr.on("data", (chunk: string) => { stderr += chunk; });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (chunk: string) => { if (chunk.includes("APP_READY")) resolve(); });
    child.once("exit", (code) => reject(new Error(`助手启动失败：${code} ${stderr}`)));
  });
  try {
    await ready;
    let launches = 0;
    await page.exposeFunction("launchSyntheticCollector", () => { launches += 1; child.stdin.write("start\n"); });
    await page.addInitScript(() => {
      const original = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.href.startsWith("yiyouxuan-wechat://")) {
          void (window as unknown as { launchSyntheticCollector: () => Promise<void> }).launchSyntheticCollector();
          return;
        }
        original.call(this);
      };
    });
    await page.goto("/#/workbench/acquisition");
    await page.getByRole("tab", { name: "微信同步" }).click();
    await page.getByRole("button", { name: "连接微信", exact: true }).click();
    await expect(page.getByText("助手已连接")).toBeVisible();
    expect(launches).toBe(1);
    await page.getByRole("button", { name: "读取微信会话" }).click();
    await expect(page.getByText("本机未同步", { exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: /网页合成客户/ }).check();
    await page.getByRole("button", { name: "同步选中会话" }).click();
    await expect(page.getByText("同步完成", { exact: true })).toBeVisible({ timeout: 30000 });
    await expect(page.getByText(/^已同步至 /)).toBeVisible();
    await page.getByRole("tab", { name: "会话管理" }).click();
    await expect(page.getByRole("row").filter({ hasText: "网页合成客户" })).toBeVisible();
    await page.getByRole("tab", { name: "微信同步" }).click();
    const stopped = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill();
    await stopped;
    await page.getByRole("button", { name: "读取微信会话" }).click();
    await expect(page.getByText(/助手连接已断开/)).toBeVisible();
    await expect(page.getByText("助手已连接")).toHaveCount(0);
  } finally { child.kill(); }
});

test("网页提供可下载的 Mac 和 Windows 采集助手安装包", async ({ page, request }) => {
  await page.goto("/#/workbench/acquisition");
  await page.getByRole("tab", { name: "微信同步" }).click();
  await page.getByRole("button", { name: "下载微信助手" }).click();
  await expect(page.getByRole("link", { name: "Mac（Apple 芯片）" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Windows（64 位）" })).toBeVisible();
  const response = await request.get(`/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz`, { headers: { Range: "bytes=0-3" } });
  expect(response.status()).toBe(206);
  expect((await response.body()).subarray(0, 4)).toEqual(Buffer.from([0xfd, 0x37, 0x7a, 0x58]));
  const windows = await request.get(`/downloads/yiyouxuan-wechat-collector-windows-x64.zip`, { headers: { Range: "bytes=0-3" } });
  expect(windows.status()).toBe(206);
  expect((await windows.body()).subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
});
