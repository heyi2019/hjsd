import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatCollectorControls } from "@/customers/wechat/sync/WechatCollectorControls";
import { collectorBridge } from "@/shared/api/wechatCollector.api";

vi.mock("@/shared/api/wechatCollector.api", () => ({ collectorBridge: { probe: vi.fn(), waitUntilAvailable: vi.fn(), launch: vi.fn(), connect: vi.fn(), command: vi.fn(), isOffline: (error: unknown) => error instanceof Error && error.message === "ERP offline", isExpired: () => false, isUnavailable: (error: unknown) => error instanceof TypeError } }));
vi.mock("@/shared/ui/PermissionButton", () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PermissionButton: ({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) => <button disabled={disabled} onClick={onClick}>{children}</button>,
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("wechatCollector.sessionLimit");
  vi.mocked(collectorBridge.probe).mockResolvedValue(true);
  vi.mocked(collectorBridge.waitUntilAvailable).mockResolvedValue();
});

async function connect() {
  const button = screen.getByRole("button", { name: "连接微信" });
  await waitFor(() => expect(button).not.toBeDisabled());
  await act(async () => { fireEvent.click(button); });
}

it("连接后不展示附件失败记录入口", async () => {
  vi.mocked(collectorBridge.connect).mockRejectedValueOnce(new Error("ERP offline")).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  expect(screen.getByText("同步设置")).toBeVisible();
  expect(screen.getByText("连接微信，选择业务会话")).toBeVisible();
  expect(screen.getByRole("button", { name: "同步选中会话（0）" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "收起同步面板" }));
  expect(screen.getByText("同步设置")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "展开同步面板" }));
  await connect();
  expect(await screen.findByText("助手已连接")).toBeInTheDocument();
  expect(collectorBridge.waitUntilAvailable).toHaveBeenCalledTimes(1);
  expect(collectorBridge.connect).toHaveBeenCalledTimes(2);
  expect(collectorBridge.launch).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /附件失败记录/ })).not.toBeInTheDocument();
});

it("连接后显示采集助手的版本号", async () => {
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    macos_arm64: true, windows_x64: true, macos_arm64_version: "0.2.0", windows_x64_version: "0.1.10", windows_x64_signature: "a".repeat(128),
  }) }));
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "version") return { version: "0.1.0", can_update: true } as never;
    if (command === "update") return { queued: true } as never;
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByText("助手版本 0.1.0")).toBeInTheDocument();
  expect(await screen.findByRole("link", { name: "下载更新 v0.1.10" })).toHaveAttribute("href", "/downloads/yiyouxuan-wechat-collector-windows-x64.zip");
  expect(screen.getByLabelText("微信账号")).toHaveValue("wx-a");
  const update = screen.getByRole("button", { name: "立即更新 v0.1.10" });
  fireEvent.click(update);
  fireEvent.click(update);
  await screen.findByText(/请在助手查看更新进度/);
  expect(vi.mocked(collectorBridge.command).mock.calls.filter(call => call[1] === "update"))
    .toEqual([["session", "update", { version: "0.1.10" }]]);
  platform.mockReturnValue("MacIntel");
  fireEvent.click(screen.getByRole("button", { name: "下载微信助手" }));
  await screen.findByText(/Apple 芯片.*0.2.0/);
  expect(screen.getByRole("link", { name: /Windows（64 位）.*0.1.10/ })).toHaveAttribute("href", "/downloads/yiyouxuan-wechat-collector-windows-x64.zip");
  fireEvent.click(screen.getByRole("button", { name: "下载微信助手" }));
  expect(await screen.findByRole("link", { name: /下载更新 v0.2.0/ })).toHaveAttribute("href", "/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz");
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
    macos_arm64: true, windows_x64: true, macos_arm64_version: "0.1.0", windows_x64_version: "0.1.10",
  })));
  fireEvent.click(screen.getByRole("button", { name: "下载微信助手" }));
  await screen.findByText(/Apple 芯片.*0.1.0/);
  fireEvent.click(screen.getByRole("button", { name: "下载微信助手" }));
  expect(screen.queryByRole("link", { name: /下载更新/ })).not.toBeInTheDocument();
  platform.mockRestore();
  vi.unstubAllGlobals();
});

it("旧版助手不支持版本查询时仍能连接", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "version") throw new Error("不支持的操作");
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByText("助手版本未知")).toBeInTheDocument();
  expect(screen.getByLabelText("微信账号")).toHaveValue("wx-a");
});

it("查询版本时助手断开不会显示已连接", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "version") throw new TypeError("Failed to fetch");
    if (command === "accounts") return { accounts: [] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByText(/无法连接本机助手/)).toBeInTheDocument();
  expect(screen.queryByText("助手已连接")).not.toBeInTheDocument();
});

it("可配置最近读取的会话数量并发送到采集助手", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    if (command === "sessions") return { sessions: [] } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(screen.getByLabelText("读取会话数量")).toHaveValue("100");
  fireEvent.change(screen.getByLabelText("读取会话数量"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "读取微信会话" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "sessions", { account: "wx-a", limit: 500 }));
  expect(localStorage.getItem("wechatCollector.sessionLimit")).toBe("500");
  fireEvent.change(screen.getByLabelText("读取会话数量"), { target: { value: "all" } });
  fireEvent.click(screen.getByRole("button", { name: "读取微信会话" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "sessions", { account: "wx-a" }));
});

it("旧版助手不支持数量配置时提示更新", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    if (command === "sessions") throw new Error("不支持的操作");
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(screen.getByRole("button", { name: "读取微信会话" }));
  expect(await screen.findByText(/请更新微信助手/)).toBeInTheDocument();
});

it("账号选择显示本人昵称并保留标识，无法读取昵称时显示标识", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => command === "accounts" ? { accounts: [{ wxid: "wx-a", display_name: "微信昵称甲" }, { wxid: "wx-b" }] } as never : command === "auto_state" ? { enabled: false, minutes: null } as never : { status: "IDLE", message: "" } as never);
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByRole("option", { name: "微信昵称甲（wx-a）" })).toHaveValue("wx-a");
  expect(screen.getByRole("option", { name: "wx-b" })).toHaveValue("wx-b");
});

it("按私聊和群聊筛选业务会话，并排除公众号", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    if (command === "restore_scope") return { chats: ["friend", "older"], remaining: 1 } as never;
    if (command === "sessions") return { unsupported_count: 1, sessions: [
      { username: "friend", last_timestamp: 1797033600, synced_until: "2026-12-01T00:00:00Z", display_name: "客户甲", is_group: false, contact_only: false, labels: [] },
      { username: "group", last_timestamp: 1797033600, synced_until: null, display_name: "交易群", is_group: true, contact_only: false, labels: [] },
      { username: "gh_news", display_name: "公众号", is_group: false, contact_only: false, labels: [] },
      { username: "brandservicesessionholder", display_name: "公众号入口", is_group: false, contact_only: false, labels: [] },
      { username: "@placeholder_foldgroup", display_name: "折叠的群聊", is_group: false, contact_only: false, labels: [] },
      { username: "qqmail", display_name: "QQ邮箱提醒", is_group: false, contact_only: false, labels: [] },
      { username: "cmb4008205555", display_name: "招商银行信用卡", is_group: false, contact_only: false, labels: [] },
    ] } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(await screen.findByRole("button", { name: "读取微信会话" }));
  expect(await screen.findByText(/1 个企业微信群暂不支持/)).toBeInTheDocument();
  expect(await screen.findByRole("checkbox", { name: /客户甲/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /公众号/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /折叠的群聊|QQ邮箱提醒/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /招商银行信用卡/ })).not.toBeInTheDocument();
  expect(screen.getByText(/本次列表最近同步至 2026-12-01/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "有新消息" }));
  expect(screen.getByRole("checkbox", { name: /客户甲.*已同步至/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /交易群/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "未同步" }));
  expect(screen.getByRole("checkbox", { name: /交易群.*本机未同步/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /客户甲/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "群聊" }));
  expect(screen.getByRole("checkbox", { name: /交易群/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /客户甲/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /交易群/ }));
  fireEvent.click(screen.getByRole("button", { name: "全部" }));
  fireEvent.click(screen.getByRole("button", { name: "取消当前筛选结果" }));
  expect(screen.getByRole("checkbox", { name: /交易群/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: /交易群/ }));
  fireEvent.click(screen.getByRole("button", { name: "私聊" }));
  expect(screen.getByText(/另有 1 个已选会话/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "全选当前结果" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "全选当前结果" }));
  fireEvent.click(screen.getByRole("button", { name: "已选 1" }));
  expect(screen.getByRole("checkbox", { name: /交易群/ })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: /客户甲/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("返回筛选结果"));
  expect(screen.getByRole("checkbox", { name: /客户甲/ })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: /客户甲/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /交易群/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("恢复未完成范围"));
  await screen.findByText(/已恢复 2 个会话/);
  fireEvent.click(screen.getByText("查看全部已选"));
  fireEvent.click(screen.getByRole("checkbox", { name: /older · 本次未读取/ }));
  expect(screen.queryByRole("checkbox", { name: /older/ })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /客户甲/ })).toBeChecked();
});

it("网页只同步员工选中的业务会话", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null, scope: null } as never;
    if (command === "job") return { status: "IDLE", message: "" } as never;
    if (command === "sessions") return { sessions: [{ username: "chat-a", display_name: "客户甲", is_group: false, contact_only: false, labels: [] }, { username: "chat-b", display_name: "客户乙", is_group: false, contact_only: false, labels: [] }] } as never;
    return { status: "RUNNING", message: "正在同步" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(await screen.findByRole("button", { name: "读取微信会话" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /客户甲/ }));
  fireEvent.click(screen.getByRole("button", { name: "同步选中会话（1）" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "sync", expect.objectContaining({ account: "wx-a", chats: ["chat-a"] })));
});

it("网页开启自动同步时保留员工确认的会话范围", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null, scope: null } as never;
    if (command === "job") return { status: "IDLE", message: "" } as never;
    if (command === "sessions") return { sessions: [{ username: "chat-a", display_name: "客户甲", is_group: false, contact_only: false, labels: [] }] } as never;
    return { enabled: true } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(await screen.findByRole("button", { name: "读取微信会话" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /客户甲/ }));
  fireEvent.click(screen.getByRole("button", { name: "开启自动同步" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "auto_start", expect.objectContaining({ account: "wx-a", chats: ["chat-a"], incremental: true, minutes: 15 })));
  expect(await screen.findByRole("button", { name: "停止自动同步" })).toBeInTheDocument();
});

it("刷新网页后可以继续确认正在同步的附件", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    if (command === "job") return { status: "WAITING_CONFIRMATION", message: "请确认附件归属", confirmation: { id: "confirmation", chat: "客户甲", source: "1", filename: "contract.pdf" } } as never;
    return { accepted: true } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(await screen.findByRole("button", { name: "确认上传" }));
  await waitFor(() => expect(collectorBridge.command).toHaveBeenCalledWith("session", "confirm_attachment", { id: "confirmation", confirmed: true }));
});

it("无法连接助手时推荐下载 Mac 版本", async () => {
  vi.mocked(collectorBridge.connect).mockRejectedValue(new Error("连接失败"));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ macos_arm64: true, windows_x64: false }) }));
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByText(/无法连接本机助手/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载微信助手" }));
  expect(await screen.findByRole("link", { name: /Mac（Apple 芯片）/ })).toHaveAttribute("href", "/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz");
  expect(screen.getByText(/Windows 版本尚未提供/)).toBeInTheDocument();
  vi.unstubAllGlobals();
});

it("助手未启动时点击连接自动唤起并等待授权完成", async () => {
  vi.mocked(collectorBridge.probe).mockResolvedValue(false);
  let finish!: () => void;
  vi.mocked(collectorBridge.waitUntilAvailable).mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    return { status: "IDLE", message: "" } as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(collectorBridge.launch).toHaveBeenCalledOnce();
  expect(screen.getByText(/等待授权/)).toBeInTheDocument();
  finish();
  expect(await screen.findByText("助手已连接")).toBeInTheDocument();
});





it("助手运行中断时给出中文提示并允许重新连接", async () => {
  vi.mocked(collectorBridge.connect).mockRejectedValue(new TypeError("Failed to fetch"));
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  expect(await screen.findByText(/助手连接中断，请重新点击/)).toBeInTheDocument();
  expect(screen.queryByText("Failed to fetch")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "连接微信" })).not.toBeDisabled();
});

it("会话读取时助手断开，网页清除过期连接并提示重新连接", async () => {
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_session, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false, minutes: null } as never;
    if (command === "job") return { status: "IDLE", message: "" } as never;
    if (command === "sessions") throw new TypeError("Failed to fetch");
    return {} as never;
  });
  render(<WechatCollectorControls onComplete={() => {}} />);
  await connect();
  fireEvent.click(await screen.findByRole("button", { name: "读取微信会话" }));
  expect(await screen.findByText(/助手连接已断开/)).toBeInTheDocument();
  expect(screen.queryByText("助手已连接")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "连接微信" })).toBeEnabled();
});

async function connectPolling(job: () => Promise<unknown>, initial = "RUNNING") {
  let first = true;
  vi.mocked(collectorBridge.connect).mockResolvedValue("session");
  vi.mocked(collectorBridge.command).mockImplementation(async (_, command) => {
    if (command === "accounts") return { accounts: [{ wxid: "wx-a" }] } as never;
    if (command === "auto_state") return { enabled: false } as never;
    if (command === "job") {
      if (!first) return await job() as never;
      first = false;
      return { status: initial, message: "初始进度" } as never;
    }
    return {} as never;
  });
  const completed = vi.fn();
  const view = render(<WechatCollectorControls onComplete={completed} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "连接微信" })).toBeEnabled());
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "连接微信" })); });
  return { completed, unmount: view.unmount };
}

it("进度读取暂时失败后自动恢复，手动重试连点只发送一次", async () => {
  let finish!: () => void;
  const job = vi.fn().mockRejectedValueOnce(new Error("临时错误")).mockRejectedValueOnce(new Error("再次失败"))
    .mockImplementation(() => new Promise(resolve => { finish = () => resolve({ status: "COMPLETE", message: "同步成功" }); }));
  const { completed, unmount } = await connectPolling(job);
  try {
    await act(() => vi.advanceTimersByTimeAsync(1500));
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(job).toHaveBeenCalledTimes(2);
    const retry = screen.getByRole("button", { name: "重试" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(job).toHaveBeenCalledTimes(3);
    await act(async () => finish());
    expect(completed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/无法获取同步进度/)).toBeNull();
  } finally { unmount(); vi.useRealTimers(); }
});

it("初始化成功后，之前的空闲轮询不能覆盖新任务或触发完成通知", async () => {
  let finish!: () => void;
  const { completed, unmount } = await connectPolling(() => new Promise(resolve => {
    finish = () => resolve({ status: "COMPLETE", message: "旧任务完成" });
  }), "IDLE");
  try {
    await act(() => vi.advanceTimersByTimeAsync(10000));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "初始化微信连接" })); });
    await act(async () => finish());
    expect(screen.getByText("正在初始化微信连接")).toBeVisible();
    expect(completed).not.toHaveBeenCalled();
  } finally { unmount(); vi.useRealTimers(); }
});

it("旧助手查询未返回时重新连接，新会话仍能轮询", async () => {
  const job = vi.fn().mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ status: "RUNNING", message: "新助手运行中" })
    .mockResolvedValueOnce({ status: "COMPLETE", message: "新助手完成" });
  const { completed, unmount } = await connectPolling(job, "IDLE");
  try {
    await act(() => vi.advanceTimersByTimeAsync(10000));
    vi.mocked(collectorBridge.connect).mockResolvedValueOnce("next-session");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "连接微信" })); });
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(completed).toHaveBeenCalledTimes(1);
    expect(screen.getByText("新助手完成")).toBeVisible();
  } finally { unmount(); vi.useRealTimers(); }
});
