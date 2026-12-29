import { WechatFollowupPanel } from "@/customers/wechat/followups/WechatFollowupPanel";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { aiTrainingApi } from "@/shared/api/aiTraining.api";
import { WechatPanel } from "@/customers/wechat/WechatPanel";
import { wechatApi } from "@/shared/api/wechat.api";
import { customersApi } from "@/shared/api/customers.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { collectorBridge } from "@/shared/api/wechatCollector.api";

vi.mock("@/shared/api/aiTraining.api");
vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [] } }));
vi.mock("@/shared/hooks/useGameReferences", () => ({ useGameReferences: () => ({ data: [], loading: false }) }));
const access = vi.hoisted(() => ({ canReadCustomers: true }));
vi.mock("@/shared/hooks/useEmployeeOptions", () => ({ useEmployeeOptions: () => ({ employees: [{ id: 7, username: "u7", display_name: "员工甲", is_active: true }], error: null, loading: false }) }));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: (permission: string) => permission !== "customer.read" || access.canReadCustomers }) }));
vi.mock("@/shared/ui/PermissionButton", () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PermissionButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button>,
}));
vi.mock("@/customers/wechat/analysis/WechatBatchAnalysis", () => ({ WechatBatchAnalysis: () => null }));
vi.mock("@/customers/wechat/sync/WechatSyncHistory", () => ({ WechatSyncHistory: () => null }));
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { leadRules: vi.fn(), recognitionSettings: vi.fn(), autoSettings: vi.fn(), list: vi.fn(), manageableIds: vi.fn(), messages: vi.fn(), linkCustomers: vi.fn(), analyses: vi.fn(), analyze: vi.fn(), confirm: vi.fn(), message: vi.fn(), exportConversation: vi.fn(), exportAnalyses: vi.fn(), voice: vi.fn(), image: vi.fn(), recognition: vi.fn(), recognizeImage: vi.fn(), followups: vi.fn(), createFollowup: vi.fn() } }));
vi.mock("@/shared/api/customers.api", () => ({ customersApi: { options: vi.fn().mockResolvedValue([]), optionsByIds: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/shared/api/options.api", () => ({ optionSetsApi: { get: vi.fn() } }));
vi.mock("@/shared/api/wechatCollector.api", () => ({ collectorBridge: { probe: vi.fn().mockResolvedValue(true), connect: vi.fn().mockResolvedValue("session"), command: vi.fn(), isUnavailable: () => false } }));

beforeEach(() => { access.canReadCustomers = true; vi.clearAllMocks(); for (const fn of Object.values(wechatApi)) vi.mocked(fn).mockReset(); vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 0, business_types: [{ code: "COOP", label: "合作", enabled: true, keywords: [] }] }); vi.mocked(customersApi.options).mockResolvedValue([]); vi.mocked(customersApi.optionsByIds).mockResolvedValue([]); vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "OPEN", label: "待跟进" }] } as never); vi.mocked(wechatApi.followups).mockResolvedValue({ items: [], total: 0, latest_id: null, current_status_code: null, current_status_label: null, limit: 50, offset: 0 } as never); vi.mocked(wechatApi.analyses).mockResolvedValue([]); vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false }); vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false }); });
beforeEach(() => { vi.mocked(wechatApi.manageableIds).mockResolvedValue([]); vi.mocked(collectorBridge.probe).mockResolvedValue(true); vi.mocked(collectorBridge.connect).mockResolvedValue("session"); });



it("私信依据会话来源标识显示对方名称，不误认其他发送人", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "客户备注", kind: "PRIVATE", account: "wxid_self_1234", source_id: "wxid_friend", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 1, sent_at: 1, sender: "wxid_self", kind: "text", content: "甲" }, { id: 2, sent_at: 2, sender: "wxid_friend", kind: "text", content: "乙" }, { id: 3, sent_at: 3, sender: "wxid_other", kind: "text", content: "丙" }], total: 3, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("我")).toBeInTheDocument();
  expect(within(dialog).getAllByText("客户备注")).toHaveLength(2);
  expect(within(dialog).getByText("未识别发送人 2")).toBeInTheDocument();
});

it("未连接助手时不显示发送人内部标识，并区分本人和其他人", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "业务聊天", kind: "GROUP", account: "wxid_self_1234", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 1, sent_at: 1, sender: "wxid_self", kind: "text", content: "甲" }, { id: 2, sent_at: 2, sender: "wxid_alice", kind: "text", content: "乙" }, { id: 3, sent_at: 3, sender: "ww_1_123_456@qy_u", kind: "text", content: "丙" }, { id: 4, sent_at: 4, sender: "SYSTEM", kind: "text", content: "丁" }], total: 4, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("我")).toBeInTheDocument();
  expect(within(dialog).getByText("未识别发送人 1")).toBeInTheDocument();
  expect(within(dialog).getByText("未识别发送人 2")).toBeInTheDocument();
  expect(within(dialog).getByText("系统消息")).toBeInTheDocument();
  expect(within(dialog).queryByText("wxid_alice")).not.toBeInTheDocument();
  expect(within(dialog).queryByText("ww_1_123_456@qy_u")).not.toBeInTheDocument();
});

it("聊天详情支持全屏和还原，关闭后重新打开恢复普通窗口", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "聊天窗口", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "放大到全屏" }));
  expect(dialog).toHaveClass("wechat-chat-dialog--fullscreen");
  fireEvent.click(within(dialog).getByRole("button", { name: "退出全屏" }));
  expect(dialog).not.toHaveClass("wechat-chat-dialog--fullscreen");
  fireEvent.click(within(dialog).getByRole("button", { name: "放大到全屏" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  expect(await screen.findByRole("dialog")).not.toHaveClass("wechat-chat-dialog--fullscreen");
});

it("打开历史聊天时按发送人查询名称，无需先读取全部会话", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "历史会话", kind: "PRIVATE", account: "wxid_self_1234", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 1, sent_at: 1, sender: "wxid_friend", kind: "text", content: "你好" }], total: 1, limit: 100, offset: 0 } as never);
  vi.mocked(collectorBridge.command).mockImplementation(async (_token, name) => name === "open_reply" ? { queued: true } as never : name === "accounts" ? { accounts: [{ wxid: "wxid_self_1234", display_name: "本人" }] } as never : name === "sender_names" ? { names: { wxid_friend: "客户备注" } } as never : name === "auto_state" ? { enabled: false, minutes: null } as never : { status: "IDLE", message: "" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("tab", { name: "微信同步" }));
  expect(screen.queryByRole("link", { name: "打开微信助手" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "连接微信" }));
  await screen.findByText("助手已连接");
  fireEvent.click(screen.getByRole("tab", { name: "会话管理" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  expect(await within(await screen.findByRole("dialog")).findByText("客户备注")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开 AI 小窗" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "open_reply", { conversation_id: 7 }));
  expect(collectorBridge.command).not.toHaveBeenCalledWith(expect.anything(), "sessions", expect.anything());
});

it("窄屏会话卡片直接提供选择和查看聊天", async () => {
  const media = window.matchMedia("(max-width: 640px)");
  const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
  vi.mocked(collectorBridge.probe).mockClear();
  try {
    vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "合作会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
    vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 99, sent_at: 1796928090, sender: "客户", kind: "text", content: "预算五千" }], total: 1, limit: 100, offset: 0 } as never);
    render(<WechatPanel active />);
    expect(screen.getByText(/请在电脑端.*连接微信/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "连接微信" })).toBeNull();
    const checkbox = await screen.findByRole("checkbox", { name: "选择会话 合作会话" });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(screen.getByText("待关联")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看聊天" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(await screen.findByText("预算五千")).toBeVisible();
    expect(collectorBridge.probe).not.toHaveBeenCalled();
  } finally { matchMedia.mockRestore(); }
});

it("默认精简筛选，展开和收起后保留已选条件并提示数量", async ({ onTestFinished }) => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 } as never);
  const media = window.matchMedia("");
  const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)"),
  }));
  onTestFinished(() => spy.mockRestore());
  render(<WechatPanel active />);
  expect(await screen.findByLabelText("搜索会话")).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "合作意向" })).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "业务类型" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "筛选" }));
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "业务类型" }));
  fireEvent.click(await screen.findByText("合作"));
  const filters = screen.getByRole("button", { name: "筛选 · 1" });
  expect(filters).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(filters);
  expect(filters).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("combobox", { name: "业务类型" })).not.toBeInTheDocument();
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, business_type: "COOP" }));
});

it("聊天发送人优先显示当前账号联系人备注，未知发送人显示占位名称", async () => {
  vi.mocked(collectorBridge.probe).mockResolvedValue(true);
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "业务会话", kind: "PRIVATE", account: "wxid_self_1234", owner_id: 1, can_manage: true, customer_ids: [] }, { id: 8, name: "另一账号会话", kind: "PRIVATE", account: "wxid_other_4567", owner_id: 1, can_manage: true, customer_ids: [] }], total: 2, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 1, sent_at: 1, sender: "wxid_friend", kind: "text", content: "你好" }, { id: 2, sent_at: 2, sender: "wxid_unknown", kind: "text", content: "收到" }, { id: 3, sent_at: 3, sender: "wxid_self", kind: "text", content: "我" }], total: 3, limit: 100, offset: 0 } as never);
  vi.mocked(collectorBridge.command).mockImplementation(async (_token, name) => name === "accounts" ? { accounts: [{ wxid: "wxid_self_1234", display_name: "本人昵称" }] } as never : name === "sessions" ? { sessions: [{ username: "wxid_friend", display_name: "客户备注", is_group: false, contact_only: false, labels: [] }] } as never : name === "auto_state" ? { enabled: false, minutes: null } as never : { status: "IDLE", message: "" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("tab", { name: "微信同步" }));
  fireEvent.click(await screen.findByRole("button", { name: "连接微信" }));
  fireEvent.click(await screen.findByRole("button", { name: "读取微信会话" }));
  expect(await screen.findByRole("checkbox", { name: /客户备注\s*私信/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "会话管理" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "查看聊天" }))[0]);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("客户备注")).toBeInTheDocument();
  expect(within(dialog).getByText("本人昵称")).toBeInTheDocument();
  expect(within(dialog).getByText("未识别发送人 2")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "查看聊天" }))[1]);
  const otherDialog = await screen.findByRole("dialog");
  expect(await within(otherDialog).findByText("未识别发送人 1")).toBeInTheDocument();
  expect(within(otherDialog).queryByText("客户备注")).not.toBeInTheDocument();
});

it("未关联客户时可记录会话人工跟进并与 AI 建议分开", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "待关联群", kind: "GROUP", account: "wx", owner_id: 1, can_manage: false, can_followup: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.createFollowup).mockResolvedValue({ id: 11, latest_id: 11, conversation_id: 7, customer_id: null, status_code: null, status_label: null, note: "已电话沟通", created_by: "admin", created_at: "2026-12-11T08:00:00" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const panel = await screen.findByRole("region", { name: "人工跟进" });
  expect(within(panel).getByText(/会话整体/)).toBeInTheDocument();
  fireEvent.change(within(panel).getByRole("textbox", { name: "跟进内容" }), { target: { value: "已电话沟通" } });
  fireEvent.click(within(panel).getByRole("button", { name: "添加跟进" }));
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledWith(7, { customer_id: null, expected_latest_id: null, change_status: false, note: "已电话沟通" }, expect.any(String)));
});

it("跟进状态筛选用于列表和批量选择，切换未设置状态会清除具体状态", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: "跟进状态" }));
  fireEvent.click(await screen.findByText("待跟进"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, followup_status: "OPEN" }));
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  await waitFor(() => expect(wechatApi.manageableIds).toHaveBeenCalledWith({ followup_status: "OPEN" }));
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "跟进情况" }));
  fireEvent.click(await screen.findByText("未设置状态"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, followup_state: "UNSET" }));
});

it("已关联客户不在搜索结果中时仍显示客户名称", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "关联交易群", kind: "GROUP", account: "wx", owner_id: 1, can_manage: true, customer_ids: [42] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(customersApi.options).mockResolvedValue([{ id: 43, customer_no: "KH43", display_name: "旧候选" }]);
  vi.mocked(customersApi.optionsByIds).mockResolvedValue([{ id: 42, customer_no: "KH42", display_name: "已关联客户" }] as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("KH42 已关联客户")).toBeInTheDocument();
  const input = within(dialog).getByRole("combobox", { name: "关联客户" });
  await userEvent.click(input);
  await screen.findByText("KH43 旧候选");
  vi.mocked(customersApi.options).mockRejectedValueOnce(new Error("客户查询失败"));
  fireEvent.change(input, { target: { value: "新" } });
  expect(await within(dialog).findByText("客户查询失败")).toBeVisible();
  expect(screen.queryByText("KH43 旧候选")).toBeNull();
  vi.mocked(customersApi.options).mockResolvedValue([{ id: 44, customer_no: "KH44", display_name: "新客户" }]);
  fireEvent.change(input, { target: { value: "新客户" } });
  await userEvent.click(await screen.findByText("KH44 新客户"));
  expect(within(dialog).getByText("KH44 新客户", { selector: ".ant-select-selection-item-content" })).toBeVisible();
  expect(within(dialog).getByText("KH42 已关联客户", { selector: ".ant-select-selection-item-content" })).toBeVisible();
});

it("微信会话按关联客户搜索并筛选会话", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 } as never);
  vi.mocked(customersApi.options).mockResolvedValue([{ id: 43, customer_no: "KH43", display_name: "旧候选" }]);
  render(<WechatPanel active />);
  expect(screen.queryByRole("button", { name: /^筛选$/ })).toBeNull();
  expect(await screen.findByRole("combobox", { name: "来源员工" })).toBeInTheDocument();
  const input = screen.getByRole("combobox", { name: "关联客户筛选" });
  await userEvent.click(input);
  await screen.findByText("KH43 旧候选");
  vi.mocked(customersApi.options).mockRejectedValueOnce(new Error("筛选查询失败"));
  fireEvent.change(input, { target: { value: "新" } });
  expect(await screen.findByText("筛选查询失败")).toBeVisible();
  expect(screen.queryByText("KH43 旧候选")).toBeNull();
  vi.mocked(customersApi.options).mockResolvedValue([{ id: 44, customer_no: "KH44", display_name: "新客户" }]);
  fireEvent.change(input, { target: { value: "新客户" } });
  await userEvent.click(await screen.findByText("KH44 新客户"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ customer_id: 44 })));
});

it("交易群客户分别加载跟进并阻止旧客户请求覆盖当前结果", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "交易群", kind: "GROUP", account: "wx", owner_id: 1, can_manage: true, can_followup: true, customer_ids: [1, 2] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(customersApi.options).mockResolvedValue([{ id: 1, customer_no: "KH1", display_name: "客户甲" }, { id: 2, customer_no: "KH2", display_name: "客户乙" }] as never);
  let finishOld!: (value: never) => void;
  vi.mocked(wechatApi.followups).mockImplementation((_id, params) => params.customer_id === 1
    ? new Promise((resolve) => { finishOld = resolve as (value: never) => void; })
    : Promise.resolve({ items: params.customer_id === 2 ? [{ id: 22, conversation_id: 7, customer_id: 2, note: "乙的记录", status_code: "OPEN", status_label: "旧状态名", created_by: "员工乙", created_at: "2026-12-11T08:00:00" }] : [], total: params.customer_id === 2 ? 1 : 0, latest_id: params.customer_id === 2 ? 22 : null, current_status_code: params.customer_id === 2 ? "OPEN" : null, current_status_label: params.customer_id === 2 ? "旧状态名" : null, limit: 50, offset: 0 } as never));
  vi.mocked(wechatApi.createFollowup).mockResolvedValue({ id: 23, latest_id: 23 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const panel = await screen.findByRole("region", { name: "人工跟进" });
  await waitFor(() => expect(customersApi.options).toHaveBeenCalled());
  fireEvent.mouseDown(within(panel).getByRole("combobox", { name: "跟进对象" }));
  const firstChoices = await screen.findAllByText("KH1 客户甲");
  fireEvent.click(firstChoices[firstChoices.length - 1]);
  await waitFor(() => expect(wechatApi.followups).toHaveBeenCalledWith(7, { limit: 50, offset: 0, customer_id: 1 }));
  fireEvent.mouseDown(within(panel).getByRole("combobox", { name: "跟进对象" }));
  const secondChoices = await screen.findAllByText("KH2 客户乙");
  fireEvent.click(secondChoices[secondChoices.length - 1]);
  expect(await within(panel).findByText("乙的记录")).toBeInTheDocument();
  expect(within(panel).getAllByText("旧状态名").length).toBeGreaterThan(0);
  finishOld({ items: [{ id: 12, note: "甲的旧响应" }], total: 1, latest_id: 12, current_status_code: null, current_status_label: null, limit: 50, offset: 0 } as never);
  await waitFor(() => expect(within(panel).queryByText("甲的旧响应")).not.toBeInTheDocument());
  fireEvent.change(within(panel).getByRole("textbox", { name: "跟进内容" }), { target: { value: "跟进乙" } });
  fireEvent.click(within(panel).getByRole("button", { name: "添加跟进" }));
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledWith(7, { customer_id: 2, expected_latest_id: 22, change_status: false, note: "跟进乙" }, expect.any(String)));
});

it.each(["停用", "移除"])("跟进状态被%s后保留笔记，重新选择有效状态再提交", async (change) => {
  const selected = { value: "OPEN", label: "待跟进" };
  const onDirtyChange = vi.fn();
  const panel = (options: Array<typeof selected & { disabled?: boolean }>) => (
    <WechatFollowupPanel conversationId={7} canManage canReadCustomers customerIds={[]} customers={[]}
      statuses={[...options, { value: "DONE", label: "已联系" }]} statusesError=""
      onReloadStatuses={vi.fn()} onDirtyChange={onDirtyChange} onPendingChange={vi.fn()} onSaved={vi.fn()} />
  );
  const view = render(panel([selected]));
  const note = screen.getByRole("textbox", { name: "跟进内容" });
  await waitFor(() => expect(note).toBeEnabled());
  fireEvent.change(note, { target: { value: "已电话沟通" } });
  const select = screen.getByRole("combobox", { name: "更改跟进状态" });
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText("待跟进"));
  view.rerender(panel(change === "停用" ? [{ ...selected, disabled: true }] : []));
  fireEvent.click(screen.getByRole("button", { name: "添加跟进" }));
  expect(wechatApi.createFollowup).not.toHaveBeenCalled();
  expect(screen.getByText("所选跟进状态已不可用，请重新选择")).toBeVisible();
  expect(note).toHaveValue("已电话沟通");
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText("已联系"));
  fireEvent.click(screen.getByRole("button", { name: "添加跟进" }));
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledWith(7,
    expect.objectContaining({ status_code: "DONE", note: "已电话沟通" }), expect.any(String)));
  await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
});

it("跟进失败重试复用幂等键，修改草稿后使用新键", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "重试会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, can_followup: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.createFollowup).mockRejectedValue(new Error("网络失败"));
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const panel = await screen.findByRole("region", { name: "人工跟进" });
  const note = await within(panel).findByRole("textbox", { name: "跟进内容" });
  await waitFor(() => expect(note).toBeEnabled());
  fireEvent.change(note, { target: { value: "约好明天回复" } });
  const submit = within(panel).getByRole("button", { name: "添加跟进" });
  fireEvent.click(submit);
  expect(await within(panel).findByText("网络失败")).toBeInTheDocument();
  vi.mocked(wechatApi.followups).mockRejectedValueOnce(new Error("跟进记录暂不可用"));
  fireEvent.click(within(panel).getByRole("button", { name: "刷新记录" }));
  await within(panel).findByText("跟进记录暂不可用");
  expect(note).toBeDisabled();
  vi.mocked(wechatApi.followups).mockResolvedValueOnce({ items: [], total: 1, latest_id: 31,
    current_status_code: null, current_status_label: null, limit: 50, offset: 0 });
  fireEvent.click(within(panel).getByRole("button", { name: "重新加载跟进记录" }));
  await waitFor(() => expect(note).toBeEnabled());
  expect(note).toHaveValue("约好明天回复");
  fireEvent.click(submit);
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledTimes(2));
  const key = vi.mocked(wechatApi.createFollowup).mock.calls[0][2];
  expect(vi.mocked(wechatApi.createFollowup).mock.calls[1]).toEqual(vi.mocked(wechatApi.createFollowup).mock.calls[0]);
  fireEvent.change(note, { target: { value: "改为下周回复" } });
  fireEvent.click(submit);
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledTimes(3));
  expect(vi.mocked(wechatApi.createFollowup).mock.calls[2][2]).not.toBe(key);
  expect(vi.mocked(wechatApi.createFollowup).mock.calls[2][1].expected_latest_id).toBe(31);
});

it("跟进提交中防止重复写入和关闭当前对话", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "提交中会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, can_followup: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  let finish!: (value: never) => void;
  vi.mocked(wechatApi.createFollowup).mockImplementation(() => new Promise((resolve) => { finish = resolve as (value: never) => void; }));
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  const note = await within(dialog).findByRole("textbox", { name: "跟进内容" });
  await waitFor(() => expect(note).toBeEnabled());
  fireEvent.change(note, { target: { value: "正在沟通" } });
  const submit = within(dialog).getByRole("button", { name: "添加跟进" });
  fireEvent.click(submit); fireEvent.click(submit);
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  expect(wechatApi.createFollowup).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  finish({ id: 11, latest_id: 11 } as never);
  await waitFor(() => expect(note).toBeEnabled());
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("缺客户查看权限的只读角色只能查看会话级跟进", async () => {
  access.canReadCustomers = false;
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "团队群", kind: "GROUP", account: "wx", owner_id: 2, can_manage: false, customer_ids: [1] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const panel = await screen.findByRole("region", { name: "人工跟进" });
  expect(within(panel).getByText(/客户跟进需要客户查看权限/)).toBeInTheDocument();
  expect(within(panel).queryByRole("combobox", { name: "跟进对象" })).not.toBeInTheDocument();
  expect(within(panel).queryByRole("button", { name: "添加跟进" })).not.toBeInTheDocument();
  expect(customersApi.options).not.toHaveBeenCalled();
  await waitFor(() => expect(wechatApi.followups).toHaveBeenCalledWith(7, { limit: 50, offset: 0 }));
});

it("列出待关联的交易群并查看已归档聊天", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "交易测试群", kind: "GROUP", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockRejectedValueOnce(new Error("聊天暂时不可用")).mockResolvedValue({ items: [{ id: 99, sent_at: 1796928090, sender: "客户", kind: "text", content: "预算五千" }], total: 1, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  expect(await screen.findByText("交易测试群")).toBeInTheDocument();
  expect(screen.getByText("待关联")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "查看聊天" }));
  await screen.findByText("聊天暂时不可用");
  expect(document.querySelector(".wechat-chat-messages")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByText("预算五千")).toBeInTheDocument();
  expect(wechatApi.messages).toHaveBeenCalledWith(7, { limit: 100, offset: 0, order: "desc" }, expect.any(AbortSignal));
});

it("会话筛选无匹配时可清空筛选并恢复列表", async () => {
  const list = vi.mocked(wechatApi.list).mockImplementation(async params => ({
    items: params.keyword ? [] : [{ id: 8, name: "采购群", kind: "GROUP", account: "wx", can_manage: true, customer_ids: [] }],
    total: params.keyword ? 0 : 1,
  } as never));
  render(<WechatPanel active />);
  await screen.findByText("采购群");
  fireEvent.change(screen.getByLabelText("搜索会话"), { target: { value: "销售" } });
  fireEvent.click(screen.getByRole("button", { name: "搜索会话" }));
  expect(await screen.findByText("没有符合条件的会话，请调整筛选条件")).toBeVisible();
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 0, keyword: "销售" }));
  fireEvent.click(screen.getByRole("button", { name: "清空会话筛选条件" }));
  expect(await screen.findByText("采购群")).toBeVisible();
  expect(screen.getByLabelText("搜索会话")).toHaveValue("");
  expect(screen.getByLabelText("搜索会话")).toHaveFocus();
  expect(list.mock.lastCall?.[0]).not.toHaveProperty("keyword");
});

it("加载失败时提供可见错误和重试", async () => {
  const conversation = { id: 8, name: "采购群", kind: "GROUP", account: "wx", can_manage: true, customer_ids: [] };
  vi.mocked(wechatApi.list)
    .mockResolvedValueOnce({ items: [conversation], total: 1 } as never)
    .mockRejectedValueOnce(new Error("无法加载会话"))
    .mockResolvedValueOnce({ items: [{ ...conversation, id: 9, name: "销售群" }], total: 1 } as never);
  render(<WechatPanel active />);
  await screen.findByText("采购群");
  fireEvent.change(screen.getByLabelText("搜索会话"), { target: { value: "销售" } });
  fireEvent.click(screen.getByRole("button", { name: "搜索会话" }));
  expect(await screen.findByText(/无法加载会话/)).toBeVisible();
  expect(screen.queryByText("会话加载失败")).toBeNull();
  expect(screen.queryByRole("button", { name: "清空会话筛选条件" })).toBeNull();
  expect(screen.queryByText("采购群")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByText("销售群")).toBeVisible();
  expect(wechatApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "销售" }));
});

it("保存关联提交原始客户集合并在请求中防止重复提交", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 8, name: "测试交易", kind: "GROUP", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [1, 2] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 101, limit: 100, offset: 0 } as never);
  let finish!: (value: never) => void;
  vi.mocked(wechatApi.linkCustomers).mockImplementation(() => new Promise((resolve) => { finish = resolve as (value: never) => void; }));
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const button = await screen.findByRole("button", { name: "保存关联" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(wechatApi.linkCustomers).toHaveBeenCalledTimes(1);
  expect(wechatApi.linkCustomers).toHaveBeenCalledWith(8, [1, 2], [1, 2]);
  fireEvent.click(await screen.findByText("2", { selector: ".ant-pagination-item a" }));
  await waitFor(() => expect(wechatApi.messages).toHaveBeenLastCalledWith(8, expect.objectContaining({ offset: 100 }), expect.any(AbortSignal)));
  await act(async () => { finish({ id: 8, name: "测试交易", kind: "GROUP", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [1, 2] } as never); });
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledTimes(2));
});


it("同一依据连点只请求一次，切换依据后旧响应不能覆盖当前消息", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "业务群", kind: "GROUP", account: "wxid_self_1234", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([{ id: 42, kind: "BATCH_SUMMARY", summary: "有合作需求", evidence_ids: [200, 201], manual_summary: null, status: "COMPLETE" }] as never);
  let finish!: (value: Awaited<ReturnType<typeof wechatApi.message>>) => void;
  vi.mocked(wechatApi.message).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ id: 201, sent_at: 1796928090, sender: "甲", kind: "text", content: "新依据内容" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const first = await screen.findByRole("button", { name: "查看依据 200" });
  fireEvent.click(first);
  fireEvent.click(first);
  expect(wechatApi.message).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "查看依据 201" }));
  expect(await screen.findByText(/新依据内容/)).toBeVisible();
  await act(async () => finish({ id: 200, sent_at: 1796928090, sender: "乙", kind: "text", content: "旧依据内容" } as never));
  expect(screen.queryByText(/旧依据内容/)).toBeNull();
  expect(screen.getByText(/新依据内容/)).toBeVisible();
});

it("分析依据在当前消息页之外时不显示企业微信内部标识", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "业务群", kind: "GROUP", account: "wxid_self_1234", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([{ id: 42, kind: "BATCH_SUMMARY", summary: "有合作需求", evidence_ids: [200], manual_summary: null, status: "COMPLETE" }] as never);
  vi.mocked(wechatApi.message).mockResolvedValue({ id: 200, sent_at: 1796928090, sender: "ww_1_123_456@qy_u", kind: "text", content: "依据内容" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看依据 200" }));
  expect(await screen.findByText(/未识别发送人/)).toBeInTheDocument();
  expect(screen.queryByText(/ww_1_123_456@qy_u/)).not.toBeInTheDocument();
});

it("仅将选中消息发送分析并展示建议和依据", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "分析测试", kind: "GROUP", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 99, sent_at: 1796928090, sender: "客户", kind: "text", content: "预算五千" }], total: 1, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyze).mockResolvedValue({ id: 42, summary: "买号需求，预算五千", lead_data: { reply_draft: "哪个区服？" }, evidence_ids: [99], message_ids: [99], manual_summary: null, status: "COMPLETE" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "选择消息 99" }));
  fireEvent.click(screen.getByRole("button", { name: "分析选中消息" }));
  await waitFor(() => expect(wechatApi.analyze).toHaveBeenCalledWith(7, [99]));
  expect(await screen.findByRole("textbox", { name: "人工确认 42" })).toHaveValue("买号需求，预算五千");
  const reply = screen.getByRole("textbox", { name: "建议回复" });
  expect(reply).toHaveValue("哪个区服？");
  const writeText = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    fireEvent.change(reply, { target: { value: "您想看哪个区服？" } });
    fireEvent.click(screen.getByRole("button", { name: "复制回复" }));
    expect(await screen.findByText(/已复制，请在微信/)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("您想看哪个区服？");
    expect(wechatApi.analyze).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  vi.mocked(wechatApi.message).mockResolvedValue({ id: 99, sent_at: 1796928090, sender: "客户甲", kind: "text", content: "我想买号预算五千" } as never);
  fireEvent.click(screen.getByRole("button", { name: "查看依据 99" }));
  expect(await screen.findByText("我想买号预算五千")).toBeInTheDocument();
});

it("展示综合结论和手动分析，不展示分段中间结果", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "分析测试", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([
    { id: 1, kind: "BATCH_SEGMENT", summary: "中间分段结论", evidence_ids: [], message_ids: [], manual_summary: null, status: "COMPLETE" },
    { id: 2, kind: "BATCH_SUMMARY", summary: "整会话结论", evidence_ids: [], message_ids: [], manual_summary: null, status: "COMPLETE" },
    { id: 3, kind: "SINGLE", summary: "选中消息结论", evidence_ids: [], message_ids: [], manual_summary: null, status: "COMPLETE" },
  ] as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  expect(await screen.findByRole("textbox", { name: "人工确认 2" })).toHaveValue("整会话结论");
  expect(screen.getByRole("textbox", { name: "人工确认 3" })).toHaveValue("选中消息结论");
  expect(screen.queryByRole("textbox", { name: "人工确认 1" })).not.toBeInTheDocument();
});

it("分析依据过多时先显示部分，展开后仍可查看其余依据", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "分析测试", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([{ id: 42, kind: "BATCH_SUMMARY", summary: "综合结论", evidence_ids: [1, 2, 3, 4, 5, 6, 7], message_ids: [], manual_summary: null, status: "COMPLETE" }] as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  expect(await screen.findByRole("button", { name: "查看依据 1" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "查看依据 7" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "展开其余 2 条依据" }));
  expect(screen.getByRole("button", { name: "查看依据 7" })).toBeInTheDocument();
});

it("切换会话后旧聊天请求不会覆盖当前会话", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [
    { id: 7, name: "旧会话", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] },
    { id: 8, name: "新会话", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] },
  ], total: 2, limit: 20, offset: 0 } as never);
  let finish!: (value: never) => void;
  vi.mocked(wechatApi.messages).mockImplementation((id) => id === 7 ? new Promise((resolve) => { finish = resolve as (value: never) => void; }) : Promise.resolve({ items: [{ id: 8, sent_at: 1796928090, sender: "甲", kind: "text", content: "新内容" }], total: 1, limit: 100, offset: 0 } as never));
  render(<WechatPanel active />);
  const buttons = await screen.findAllByRole("button", { name: "查看聊天" });
  fireEvent.click(buttons[0]);
  await waitFor(() => expect(wechatApi.messages).toHaveBeenCalledWith(7, { limit: 100, offset: 0, order: "desc" }, expect.any(AbortSignal)));
  fireEvent.click(await screen.findByRole("button", { name: /关\s*闭/ }));
  fireEvent.click(buttons[1]);
  expect(await screen.findByText("新内容")).toBeInTheDocument();
  finish({ items: [{ id: 7, sent_at: 1796928090, sender: "乙", kind: "text", content: "旧内容" }], total: 1, limit: 100, offset: 0 } as never);
  await waitFor(() => expect(screen.queryByText("旧内容")).not.toBeInTheDocument());
  expect(screen.getByText("新内容")).toBeInTheDocument();
});

it("其他员工的会话可以查看但不能修改关联或提交分析", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "团队会话", kind: "PRIVATE", account: "wx_a", owner_id: 2, can_manage: false, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 99, sent_at: 1796928090, sender: "客户", kind: "text", content: "你好" }], total: 1, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  expect(await screen.findByText("你好")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "保存关联" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "分析选中消息" })).not.toBeInTheDocument();
});

it("导出提示不包含附件原文件并请求聊天 JSON", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "导出测试", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.exportConversation).mockResolvedValue(new Blob(["{}"], { type: "application/json" }));
  vi.mocked(wechatApi.exportAnalyses).mockResolvedValue(new Blob(["{}"], { type: "application/json" }));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.click(screen.getByRole("button", { name: "导出说明" }));
  expect(await screen.findByText(/导出不含附件原文件/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "导出聊天 JSON" }));
  await waitFor(() => expect(wechatApi.exportConversation).toHaveBeenCalledWith(7));
  fireEvent.click(screen.getByRole("button", { name: "导出分析 JSON" }));
  await waitFor(() => expect(wechatApi.exportAnalyses).toHaveBeenCalledWith(7));
  create.mockRestore(); revoke.mockRestore(); click.mockRestore();
});






it("按当前筛选跨页选择可维护的业务会话", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
  vi.mocked(wechatApi.manageableIds).mockResolvedValue([1, 502]);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "选中筛选结果" }));
  expect(await screen.findByText("已选 2 个可维护会话")).toBeInTheDocument();
  expect(wechatApi.manageableIds).toHaveBeenCalledWith({});
  expect(wechatApi.list).toHaveBeenCalledTimes(1);
});

it("全选返回前清空或手动改选，以最后一次操作为准", async () => {
  const row = { id: 7, name: "保留会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] };
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [row], total: 1, limit: 20, offset: 0 } as never);
  let finish!: (ids: number[]) => void;
  vi.mocked(wechatApi.manageableIds).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<WechatPanel active />);
  const checkbox = await screen.findByRole("checkbox", { name: "选择会话 保留会话" });
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  fireEvent.click(screen.getByRole("button", { name: "清空选择" }));
  await act(async () => finish([1, 7]));
  expect(screen.getByText("已选 0 个可维护会话")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  fireEvent.click(checkbox);
  await act(async () => finish([1, 2]));
  expect(checkbox).toBeChecked();
  expect(screen.getByText("已选 1 个可维护会话")).toBeInTheDocument();
});

it("切换筛选后旧请求的失败不污染当前选择", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
  let reject!: (reason: Error) => void;
  vi.mocked(wechatApi.manageableIds).mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  render(<WechatPanel active />);
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  fireEvent.change(screen.getByLabelText("搜索会话"), { target: { value: "新会话" } });
  fireEvent.click(screen.getByRole("button", { name: "搜索会话" }));
  await act(async () => reject(new Error("旧选择失败")));
  expect(screen.queryByText("旧选择失败")).toBeNull();
});



it("展示整会话获客分析，未分析会话保留待分析状态", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [
    { id: 7, name: "合作会话", kind: "PRIVATE", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [1], latest_analysis: { id: 30, summary: "有合作需求", business_types: ["COOP"], intention: "HIGH", demand: "需要长期供货", follow_up: "确认供货数量", evidence_ids: [99], analyzed_at: "2026-12-10T08:00:00Z" } },
    { id: 8, name: "尚未分析", kind: "GROUP", account: "wx_a", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: null },
  ], total: 2, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  expect(await screen.findByText("合作会话")).toBeInTheDocument();
  expect(screen.getByText("高意向")).toBeInTheDocument();
  expect(screen.getByText("合作")).toBeInTheDocument();
  expect(screen.getByText("有合作需求")).toBeInTheDocument();
  expect(screen.getByText("需要长期供货")).toBeInTheDocument();
  expect(screen.getByText("确认供货数量")).toBeInTheDocument();
  expect(screen.getByText("待分析")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "筛选说明" }));
  expect(await screen.findByText(/群聊分析反映会话内容/)).toBeInTheDocument();
});

it("仅在已有分析出现新消息时提醒，保留原有意向", async () => {
  const analysis = { id: 30, summary: "旧结论", business_types: ["BUY"], intention: "HIGH", demand: null, follow_up: null, evidence_ids: [99], analyzed_at: "2026-12-10T08:00:00Z" };
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [
    { id: 7, name: "有新消息", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: { ...analysis, has_new_messages: true } },
    { id: 8, name: "覆盖完整", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: { ...analysis, has_new_messages: false, has_updated_recognition: true } },
    { id: 9, name: "未有结论", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: null },
  ], total: 3, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  const updated = (await screen.findByText("有新消息")).closest("tr")!;
  const complete = screen.getByText("覆盖完整").closest("tr")!;
  const pending = screen.getByText("未有结论").closest("tr")!;
  expect(within(updated).getByText("高意向")).toBeInTheDocument();
  expect(within(updated).getByText("有新消息待分析")).toBeInTheDocument();
  expect(within(updated).getByText("旧结论")).toBeInTheDocument();
  expect(within(complete).queryByText("有新消息待分析")).not.toBeInTheDocument();
  expect(within(complete).getByText("识别结果可能已更新，请核对分析")).toBeInTheDocument();
  expect(within(pending).queryByText("有新消息待分析")).not.toBeInTheDocument();
});

it("业务类型和意向筛选应用于分页与批量选择", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: "业务类型" }));
  fireEvent.click(await screen.findByText("合作"));
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "合作意向" }));
  fireEvent.click(await screen.findByText("高意向"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, business_type: "COOP", intention: "HIGH" }));
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  await waitFor(() => expect(wechatApi.manageableIds).toHaveBeenCalledWith({ business_type: "COOP", intention: "HIGH" }));
});

it("自定义及已停用分类可筛选，历史结果显示分析时的名称", async () => {
  vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 5, business_types: [{ code: "RENT", label: "租赁业务", enabled: true, keywords: [] }, { code: "BUY", label: "买号新名称", enabled: false, keywords: [] }] });
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "历史会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: { id: 8, summary: "旧分析", business_types: ["BUY"], business_type_labels: { BUY: "买号旧名称" }, intention: "HIGH", demand: null, follow_up: null, evidence_ids: [1], analyzed_at: "2026-12-10T08:00:00Z", has_new_messages: false } }], total: 1, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  expect(await screen.findByText("买号旧名称")).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "业务类型" }));
  fireEvent.click(await screen.findByText("租赁业务"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, business_type: "RENT" }));
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "业务类型" }));
  expect(await screen.findByText("买号新名称（已停用）")).toBeInTheDocument();
});

it("聊天关键词应用于会话列表和批量选择，支持最近沟通时间筛选", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.change(await screen.findByLabelText("搜索聊天内容"), { target: { value: "  长期合作  " } });
  fireEvent.keyDown(screen.getByLabelText("搜索聊天内容"), { key: "Enter", code: "Enter", keyCode: 13 });
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, message_keyword: "长期合作" }));
  expect(screen.getByPlaceholderText("沟通开始日期")).toBeInTheDocument();
  expect(screen.getByPlaceholderText("沟通结束日期")).toBeInTheDocument();
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByPlaceholderText("沟通开始日期"));
  await user.type(screen.getByPlaceholderText("沟通开始日期"), "2026-12-01{Enter}");
  await user.type(screen.getByPlaceholderText("沟通结束日期"), "2026-12-03{Enter}");
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, message_keyword: "长期合作", last_message_from: 1796054400, last_message_to: 1796313599 }));
  fireEvent.click(screen.getByRole("button", { name: "选中筛选结果" }));
  await waitFor(() => expect(wechatApi.manageableIds).toHaveBeenCalledWith({ message_keyword: "长期合作", last_message_from: 1796054400, last_message_to: 1796313599 }));
  fireEvent.change(screen.getByLabelText("搜索会话"), { target: { value: "未提交" } });
  await user.clear(screen.getByLabelText("搜索聊天内容"));
  await waitFor(() => expect(wechatApi.list).toHaveBeenLastCalledWith({
    limit: 20, offset: 0, last_message_from: 1796054400, last_message_to: 1796313599,
  }));
});

it("区分最新 AI 结果和历史人工确认并显示确认信息", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "确认测试", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: { id: 2, summary: "最新 AI 判断", business_types: [], intention: "UNKNOWN", demand: null, follow_up: null, evidence_ids: [], analyzed_at: "2026-01-02T10:00:00", has_new_messages: false }, latest_manual_confirmation: { analysis_id: 1, summary: "历史人工判断", confirmed_by: "员工甲", confirmed_at: "2026-01-01T10:00:00", is_latest_analysis: false } }], total: 1, limit: 20, offset: 0 } as never);
  render(<WechatPanel active />);
  expect(await screen.findByText("最新 AI 判断")).toBeInTheDocument();
  expect(screen.getByText("历史人工确认")).toBeInTheDocument();
  expect(screen.getByText("历史人工判断")).toBeInTheDocument();
  expect(screen.getByText(/员工甲/)).toBeInTheDocument();
});

it("确认分析后显示确认人和时间并刷新线索列表", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "确认会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([{ id: 42, kind: "BATCH_SUMMARY", summary: "AI 建议", evidence_ids: [], message_ids: [], manual_summary: null, status: "COMPLETE" }] as never);
  vi.mocked(wechatApi.confirm).mockResolvedValue({ id: 42, manual_summary: "人工判断", manual_confirmed_by: "员工甲", manual_confirmed_at: "2026-12-10T10:00:00" } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "人工确认 42" }), { target: { value: "人工判断" } });
  fireEvent.click(screen.getByRole("button", { name: "确认分析" }));
  expect(await screen.findByText(/已人工确认：员工甲 · 2026-12-10 10:00:00/)).toBeInTheDocument();
  expect(wechatApi.confirm).toHaveBeenCalledWith(42, "人工判断", null);
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledTimes(2));
});


it("手动识别后刷新线索，提示分析需要核对", async () => {
  const lead = { id: 30, summary: "旧分析", business_types: [], intention: "UNKNOWN", demand: null, follow_up: null, evidence_ids: [], analyzed_at: "2026-12-10T08:00:00Z", has_new_messages: false };
  const row = { id: 7, name: "识别会话", kind: "PRIVATE", account: "wx", owner_id: 1, can_manage: true, customer_ids: [], latest_analysis: lead };
  vi.mocked(wechatApi.list).mockResolvedValueOnce({ items: [row], total: 1, limit: 20, offset: 0 } as never).mockResolvedValue({ items: [{ ...row, latest_analysis: { ...lead, has_updated_recognition: true } }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: true });
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 99, sent_at: 1, sender: "客户", kind: "image", content: "[图片]" }], total: 1, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 99, voice: null, image: { status: "PENDING", text: null } });
  vi.mocked(wechatApi.recognizeImage).mockResolvedValue({ message_id: 99, status: "COMPLETE", text: "图片文字" });
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.click(await screen.findByRole("button", { name: "识别图片" }));
  expect(await screen.findByText("图片文字")).toBeInTheDocument();
  expect(await screen.findByText("识别结果可能已更新，请核对分析")).toBeInTheDocument();
});

it("从客户档案打开关联群时，默认查看和记录该客户的跟进", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "关联交易群", kind: "GROUP", account: "wx", owner_id: 1, can_manage: true, can_followup: true, customer_ids: [1, 2] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  vi.mocked(customersApi.optionsByIds).mockResolvedValue([{ id: 1, customer_no: "KH1", display_name: "客户甲" }, { id: 2, customer_no: "KH2", display_name: "客户乙" }] as never);
  vi.mocked(wechatApi.createFollowup).mockResolvedValue({ id: 23, latest_id: 23 } as never);
  render(<WechatPanel active initialCustomerId={2} />);
  await waitFor(() => expect(wechatApi.list).toHaveBeenCalledWith({ limit: 20, offset: 0, customer_id: 2 }));
  expect(vi.mocked(wechatApi.list).mock.calls.every(([params]) => params.customer_id === 2)).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const panel = await screen.findByRole("region", { name: "人工跟进" });
  await waitFor(() => expect(wechatApi.followups).toHaveBeenCalledWith(7, { limit: 50, offset: 0, customer_id: 2 }));
  const note = within(panel).getByRole("textbox", { name: "跟进内容" });
  await waitFor(() => expect(note).toBeEnabled());
  fireEvent.change(note, { target: { value: "跟进客户乙" } });
  fireEvent.click(within(panel).getByRole("button", { name: "添加跟进" }));
  await waitFor(() => expect(wechatApi.createFollowup).toHaveBeenCalledWith(7, { customer_id: 2, expected_latest_id: null, change_status: false, note: "跟进客户乙" }, expect.any(String)));
});



it("获客反馈使用人工纠正结果和手填情境，不带入聊天原文或自动确认分析", async () => {
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [{ id: 7, name: "业务群", kind: "GROUP", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] }], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [{ id: 7, sent_at: 1, sender: "客户", kind: "text", content: "本人账号是个隐私" }], total: 1, limit: 100, offset: 0 } as never);
  vi.mocked(wechatApi.analyses).mockResolvedValue([{ id: 2, summary: "购号意向", evidence_ids: [7], manual_summary: null, status: "COMPLETE" }] as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  fireEvent.change(await screen.findByLabelText("人工确认 2"), { target: { value: "初步咨询" } });
  fireEvent.click(screen.getByText("纠正"));
  expect(screen.getByLabelText("训练输入")).toHaveValue("");
  expect(screen.getByLabelText("纠正结果")).toHaveValue("初步咨询");
  fireEvent.change(screen.getByLabelText("训练输入"), { target: { value: "只问价格" } });
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "样本适用游戏" }));
  fireEvent.click(await screen.findByText("通用"));
  fireEvent.click(screen.getByText("保存并生效"));
  await screen.findByText(/获客反馈已保存并生效/);
  expect(aiTrainingApi.create).toHaveBeenCalledWith("acquisition", {
    input: "只问价格", game_id: null, output: "购号意向", correction: "初步咨询", feedback: "correct",
  }, expect.any(String));
  fireEvent.click(screen.getByText("教给知识库"));
  expect(screen.getByRole("combobox", { name: "知识所属游戏" })).toBeVisible();
  expect(screen.queryByLabelText("资料标准名")).not.toBeInTheDocument();
  expect(wechatApi.confirm).not.toHaveBeenCalled();
});

it("微信管理角色没有客户查看权时隐藏关联筛选和写入口", async () => {
  access.canReadCustomers = false;
  const row = { id: 7, name: "本人会话", kind: "GROUP", account: "wx", owner_id: 1, can_manage: true, customer_ids: [] };
  vi.mocked(wechatApi.list).mockResolvedValue({ items: [row], total: 1, limit: 20, offset: 0 } as never);
  vi.mocked(wechatApi.messages).mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 } as never);
  render(<WechatPanel active />);
  fireEvent.click(await screen.findByRole("button", { name: "查看聊天" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByRole("combobox", { name: "关联客户" })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "保存关联" })).not.toBeInTheDocument();
  expect(customersApi.options).not.toHaveBeenCalled();
});

it("已解除关联的客户回看原跟进时只读，主动切换到会话整体后才可填写", async () => {
  render(<WechatFollowupPanel conversationId={7} canManage canReadCustomers initialCustomerId={42}
    customerIds={[]} customers={[]} statuses={[]} statusesError="" onReloadStatuses={vi.fn()}
    onDirtyChange={vi.fn()} onPendingChange={vi.fn()} onSaved={vi.fn()} />);
  await waitFor(() => expect(wechatApi.followups).toHaveBeenCalledWith(7, { limit: 50, offset: 0, customer_id: 42 }));
  expect(screen.getByText(/已解除关联.*只读/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "跟进内容" })).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "跟进对象" }));
  fireEvent.click(await screen.findByText("会话整体 / 待关联"));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "跟进内容" })).toBeEnabled());
  expect(wechatApi.followups).toHaveBeenLastCalledWith(7, { limit: 50, offset: 0 });
});

it("切换跟进对象须确认放弃草稿，取消保留，确认后不串到另一位客户", async () => {
  const feedback = await import("@/shared/ui/appFeedback");
  const confirm = vi.spyOn(feedback, "appConfirm").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  try {
    render(<WechatFollowupPanel conversationId={7} canManage canReadCustomers initialCustomerId={1}
      customerIds={[1, 2]} customers={[]} statuses={[]} statusesError="" onReloadStatuses={vi.fn()}
      onDirtyChange={vi.fn()} onPendingChange={vi.fn()} onSaved={vi.fn()} />);
    const note = screen.getByRole("textbox", { name: "跟进内容" });
    await waitFor(() => expect(note).toBeEnabled());
    fireEvent.change(note, { target: { value: "甲的草稿" } });
    const selectOther = async () => {
      fireEvent.mouseDown(screen.getByRole("combobox", { name: "跟进对象" }));
      fireEvent.click(await screen.findByText("客户 #2"));
    };
    await selectOther();
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(note).toHaveValue("甲的草稿");
    expect(wechatApi.followups).toHaveBeenCalledTimes(1);
    await selectOther();
    await waitFor(() => expect(wechatApi.followups).toHaveBeenLastCalledWith(7, { limit: 50, offset: 0, customer_id: 2 }));
    expect(note).toHaveValue("");
    expect(wechatApi.createFollowup).not.toHaveBeenCalled();
  } finally {
    confirm.mockRestore();
  }
});
