import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { UsersPanel } from "@/settings/users/members/UsersPanel";
import * as optionSets from "@/shared/lib/options/optionSets";

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

import * as client from "@/shared/api/client";
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));

const user = {
  id: 7,
  username: "operator01",
  display_name: "业务同事",
  role: "OPERATOR",
  owner_scope: "SELF",
  team_ids: [],
  is_active: true,
  must_change_password: false,
};

beforeEach(() => {
  vi.mocked(client.api).get.mockResolvedValue({ data: [user] });
  vi.mocked(client.api).post.mockResolvedValue({ data: {} });
  vi.mocked(client.api).patch.mockResolvedValue({ data: user });
});

describe("UsersPanel：用户管理动作", () => {
  it("手机人员卡片显示姓氏、实际角色和用户名，详情与编辑仍可用", async () => {
    const base = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users"
      ? [{ ...user, display_name: "张三", role: "CUSTOM_OPERATOR", phone: "13900002222" }]
      : url === "/roles" ? [{ code: "CUSTOM_OPERATOR", name: "高级经办", permissions: [], system: false, is_active: true }] : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    const card = within((await screen.findByText("张三")).closest("tr")!);
    expect(card.getByText("张")).toHaveAttribute("aria-hidden", "true");
    expect(card.getByText("高级经办")).toBeVisible();
    expect(card.getByText("operator01")).toBeVisible();
    expect(card.queryByText("13900002222")).toBeNull();
    await ui.click(card.getByRole("button", { name: "更多字段" }));
    expect(card.getByText("13900002222")).toBeVisible();
    await ui.click(card.getByRole("button", { name: "编辑" }));
    expect(within(await screen.findByRole("dialog")).getByLabelText("姓名")).toHaveValue("张三");
  });
  it("角色管理列表中的系统角色即使旧词典缺项也可分配", async () => {
    const optionSpy = vi.spyOn(optionSets, "useOptionSet").mockImplementation((code) => code === "USER_ROLE" ? [{ value: "ADMIN", label: "系统管理员" }] : null);
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users" ? [user] : url === "/roles" ? [
      { code: "ADMIN", name: "ADMIN", permissions: [], system: true, is_active: true },
      { code: "EMPLOYEE", name: "EMPLOYEE", permissions: [], system: true, is_active: true },
    ] : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: "新增" }));
    await ui.click(screen.getByRole("combobox", { name: "角色" }));
    expect(await screen.findByText("普通员工")).toBeInTheDocument();
    optionSpy.mockRestore();
  });
  it("手机新增用户滚动到编辑区并保留角色、范围与多选字段标签", async () => {
    const base = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users" ? [user] : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("业务同事");
    expect(screen.queryByLabelText("用户名", { exact: true })).toBeNull();
    const editor = screen.getByRole("region", { hidden: true });
    editor.scrollIntoView = vi.fn();
    await ui.click(screen.getByRole("button", { name: "新增" }));
    await waitFor(() => expect(editor).toHaveFocus());
    expect(editor.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    for (const label of ["角色", "数据范围", "所属团队", "可见资金账户"]) {
      expect(within(editor).getByText(label, { selector: "label, label .ui-help-label" })).toBeVisible();
    }
    await ui.click(within(editor).getByRole("button", { name: "取消" }));
    expect(editor).not.toBeVisible();
  });
  it("打开角色选择时读取其他设备新增的角色", async () => {
    let roleLoads = 0;
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users" ? [user] : url === "/roles" ? (++roleLoads > 1 ? [{ code: "CUSTOM_NEW", name: "新角色", permissions: [], system: false }] : []) : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /编辑/ }));
    await ui.click(within(screen.getByRole("dialog")).getByRole("combobox", { name: "角色" }));
    expect(await screen.findByText("新角色")).toBeInTheDocument();
    await ui.click(screen.getByText("新角色"));
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: /OK|保存|确\s*定/ }));
    await waitFor(() => expect(client.api.patch).toHaveBeenCalledWith("/users/7", expect.objectContaining({ role: "CUSTOM_NEW" })));
  });
  it.each(["停用", "删除"])("默认角色已%s时新增用户必须明确选择可用角色", async (status) => {
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users" ? [user] : url === "/roles" ? [
      { code: "ADMIN", name: "ADMIN", permissions: [], system: true, is_active: true },
      ...(status === "停用" ? [{ code: "VIEWER", name: "VIEWER", permissions: [], system: true, is_active: false }] : []),
    ] : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: "新增" }));
    await ui.type(screen.getByLabelText("用户名", { exact: true }), "test-user");
    await ui.type(screen.getByLabelText("姓名", { exact: true }), "测试员工");
    await ui.type(screen.getByPlaceholderText("初始密码（至少 8 位）"), "password123");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("请选择可用角色")).toBeInTheDocument();
    expect(vi.mocked(client.api).post).not.toHaveBeenCalled();
  });
  it.each([
    [false, "所属团队", "运营团队"], [false, "可见资金账户", "运营账户"],
    [true, "所属团队", "运营团队"], [true, "可见资金账户", "运营账户"],
  ])("编辑状态 %s 下%s可按中文搜索", async (editing, field, name) => {
    vi.mocked(client.api).get.mockImplementation(async (url) => ({ data: url === "/users" ? [user] : url === "/teams" ? [{ id: 5, name: "运营团队", is_active: true }] : url === "/pools" ? [{ id: 9, name: "运营账户", status: "ACTIVE" }] : [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    if (editing) await ui.click(screen.getByRole("button", { name: /编辑/ }));
    else await ui.click(screen.getByRole("button", { name: "新增" }));
    const container = editing ? within(screen.getByRole("dialog", { name: "编辑用户：业务同事" })) : within(screen.getByLabelText("用户名", { exact: true }).closest("form") as HTMLElement);
    const input = container.getByRole("combobox", { name: field });
    await ui.click(input);
    await ui.type(input, name);
    expect(await screen.findByText(name, { selector: ".ant-select-item-option-content" })).toBeVisible();
  });

  it("人员资料加载期间显示加载状态并禁止新增用户", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(client.api).get.mockImplementation((url) => url === "/users" ? new Promise((resolve) => { finish = resolve; }) as never : Promise.resolve({ data: [] }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeInTheDocument();
    expect(screen.queryByText("暂无用户")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增" })).toBeDisabled();
    finish({ data: [user] });
    expect(await screen.findByText("operator01")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增" })).toBeEnabled();
  });
  it("已有人员刷新失败时禁用旧记录的操作", async () => {
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    vi.mocked(client.api).get.mockRejectedValue(new Error("人员刷新失败"));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "hj.reference-data-changed", newValue: JSON.stringify({ resource: "employees" }) })));
    await waitFor(() => expect(screen.getByText("人员刷新失败")).toBeInTheDocument());
    for (const name of ["编辑", "停用", "重置密码"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  });
  it("跨工作室仅修改用户姓名不重发不可见资金账户", async () => {
    vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users"
      ? [{ ...user, revision: "v1", team_ids: [5], pool_ids: [99] }] : [],
    }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑用户：业务同事" }));
    await ui.type(dialog.getByLabelText("姓名"), "甲");
    await ui.click(dialog.getByRole("button", { name: /OK/ }));
    await waitFor(() => expect(client.api.patch).toHaveBeenCalledWith("/users/7",
      { display_name: "业务同事甲", expected_revision: "v1" }));
  });

  it("修改用户姓名时可识别并保留已停用的团队和资金账户", async () => {
    vi.mocked(client.api).get.mockImplementation(async url => ({ data:
      url === "/users" ? [{ ...user, team_ids: [5], pool_ids: [9] }]
        : url === "/teams" ? [{ id: 5, name: "原运营组", is_active: false }]
        : url === "/pools" ? [{ id: 9, name: "旧账户", status: "DISABLED" }] : [],
    }) as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑用户：业务同事" }));
    expect(dialog.getByText("原运营组（已停用）")).toBeVisible();
    expect(dialog.getByText("旧账户（已停用）")).toBeVisible();
    expect(dialog.getByText("留空表示不启用免密登录")).toBeInTheDocument();
    await ui.type(dialog.getByLabelText("手机号"), "13900002222");
    await ui.type(dialog.getByDisplayValue("业务同事"), "甲");
    await ui.click(dialog.getByRole("button", { name: /OK/ }));
    await waitFor(() => expect(client.api.patch).toHaveBeenCalledWith("/users/7",
      { display_name: "业务同事甲", phone: "13900002222" }));
  });

  it("编辑用户进行中禁止重复提交和关闭", async () => {
    vi.mocked(client.api).patch.mockReturnValueOnce(new Promise(() => {}));
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /编辑/ }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑用户：业务同事" }));
    await ui.click(dialog.getByRole("button", { name: /OK/ }));
    await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledTimes(1));
    expect(dialog.getByRole("button", { name: /OK/ })).toBeDisabled();
    expect(dialog.getByLabelText("姓名")).toBeDisabled();
  });

  it("重置密码进行中禁止重复提交和关闭", async () => {
    vi.mocked(client.api).post.mockReturnValueOnce(new Promise(() => {}));
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /重置密码/ }));
    const dialog = within(screen.getByRole("dialog", { name: "重置密码：业务同事" }));
    await ui.type(dialog.getByLabelText("新密码"), "new-password");
    await ui.click(dialog.getByRole("button", { name: /OK/ }));
    await waitFor(() => expect(vi.mocked(client.api).post).toHaveBeenCalledTimes(1));
    expect(dialog.getByRole("button", { name: /OK/ })).toBeDisabled();
    expect(dialog.getByLabelText("新密码")).toBeDisabled();
  });

  // 手机号是免密登录（手机号验证码 / 微信扫码）的准入依据，2026-11-05 补进用户编辑：
  // 后端 UserUpdate 一直支持 phone，但界面上没有入口，管理员无法自助配置。
  it("手机号格式不对时前端即时拦截，不发请求", async () => {
    renderLight(<UsersPanel />, { user: "admin" });

    expect(await screen.findByText("operator01")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /编辑/ }));
    const dialog = within(screen.getByRole("dialog", { name: "编辑用户：业务同事" }));

    await ui.type(dialog.getByLabelText("手机号"), "1390000");
    await ui.click(dialog.getByRole("button", { name: /OK/ }));

    expect(await dialog.findByText("请输入正确的 11 位手机号")).toBeInTheDocument();
    expect(vi.mocked(client.api).patch).not.toHaveBeenCalled();
  });

  it("管理员停用按工作室交接与保留，取消不提交，再次确认防重", async () => {
    const staff = [{ ...user, team_ids: [1, 2], revision: "v1" },
      { ...user, id: 9, username: "blocked", display_name: "仅能进入甲组", team_ids: [1, 2] },
      { ...user, id: 8, username: "receiver", display_name: "乙组接手人", team_ids: [2] }];
    const teams = [{ id: 1, name: "甲工作室", is_active: true }, { id: 2, name: "乙工作室", is_active: true }];
    vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? staff : url === "/teams" ? teams : [] }) as never);
    const failure = { isAxiosError: true, response: { status: 422, data: {
      code: "VALIDATION_ERROR", message: "停用前必须转交或明确保留进行中订单",
      details: { active_order_count: 2, handover_groups: [
        { team_id: 1, active_order_count: 1, revision: "a1", recipient_ids: [9] }, { team_id: 2, active_order_count: 1, revision: "b2", recipient_ids: [8] },
      ] },
    } } };
    vi.mocked(client.api).patch.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
      .mockReturnValueOnce(new Promise(() => {}));
    await act(async () => { renderLight(<UsersPanel />, { user: "admin" }); });
    const open = async () => {
      const row = (await screen.findByText("operator01", {}, { timeout: 15000 })).closest("tr")!;
      await ui.click(within(row).getByRole("button", { name: "停用" }));
      await ui.click(await screen.findByRole("button", { name: "确认停用" }, { timeout: 15000 }));
      const dialog = within(await screen.findByRole("dialog", {}, { timeout: 15000 }));
      expect(dialog.getByText("停用用户：业务同事")).toBeVisible();
      return dialog;
    };
    const first = await open();
    await ui.click(first.getByRole("button", { name: /取消|Cancel/ }));
    expect(client.api.patch).toHaveBeenCalledTimes(1);
    const dialog = await open();
    expect(dialog.getByText(/甲工作室/)).toBeVisible();
    expect(dialog.getByText(/乙工作室/)).toBeVisible();
    await ui.type(dialog.getAllByLabelText("保留说明")[0], "原单留存");
    await ui.click(dialog.getAllByRole("combobox", { name: "交接人" })[1]);
    const allowed = await screen.findByText(/乙组接手人/, { selector: ".ant-select-item-option-content" }, { timeout: 15000 });
    expect(screen.queryByText(/仅能进入甲组/, { selector: ".ant-select-item-option-content" })).toBeNull();
    await ui.click(allowed);
    await ui.dblClick(dialog.getByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(client.api.patch).toHaveBeenLastCalledWith("/users/7",
      { expected_revision: "v1", is_active: false, handovers: [
        { team_id: 1, expected_revision: "a1", handover_note: "原单留存" },
        { team_id: 2, expected_revision: "b2", handover_user_id: 8 },
      ] }), { timeout: 15000 });
    expect(client.api.patch).toHaveBeenCalledTimes(3);
    expect(dialog.getAllByLabelText("保留说明")[0]).toBeDisabled();
  });

  it("管理员停用用户需二次确认", async () => {
    renderLight(<UsersPanel />, { user: "admin" });

    expect(await screen.findByText("operator01")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /停用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/users/7", { is_active: false }));
  });

  it("管理员可以重置密码", async () => {
    renderLight(<UsersPanel />, { user: "admin" });

    expect(await screen.findByText("operator01")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /重置密码/ }));
    const resetDialog = within(await screen.findByRole("dialog", { name: "重置密码：业务同事" }));
    await ui.type(resetDialog.getByPlaceholderText("新密码（至少 8 位）"), "new-password");
    await ui.click(resetDialog.getByRole("button", { name: /OK/ }));
    await waitFor(() => expect(vi.mocked(client.api).post).toHaveBeenCalledWith("/users/7/reset-password", { password: "new-password" }));
  });

  it("新增用户空提交被必填校验拦截并显示字段级错误（L1743）", async () => {
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /新增/ }));
    expect(screen.getByLabelText("用户名", { exact: true })).toHaveFocus();
    for (const label of ["角色", "数据范围", "所属团队", "可见资金账户"]) {
      expect(screen.getByText(label, { selector: "label, label .ui-help-label" })).toBeVisible();
    }
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: "新增" })).toHaveFocus();
    await ui.click(screen.getByRole("button", { name: "新增" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    // 必填校验拦截：出现字段级错误标记，且不发创建请求
    await waitFor(() => expect(document.querySelector(".ant-form-item-explain-error")).toBeTruthy());
    expect(vi.mocked(client.api).post).not.toHaveBeenCalledWith("/users", expect.any(Object));
  });
});

it("新增和编辑按所选角色预览微信范围与资金依赖，不自动授予权限", async () => {
  const roles = [
    { code: "VIEWER", name: "经营查看人", permissions: ["wechat.read", "wechat.read.all", "wechat.export"] },
    { code: "OPERATOR", name: "业务经办人", permissions: ["order.event.post"] },
  ];
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? [user]
    : url === "/roles" ? roles : [] }) as never);
  renderLight(<UsersPanel />, { user: "admin" });
  await screen.findByText("业务同事");
  await ui.click(screen.getByRole("button", { name: "新增" }));
  expect(await screen.findByText(/本人范围仍可查看并导出工作室全部微信会话/)).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "取消" }));
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(await dialog.findByText(/尚未分配资金账户/)).toBeVisible();
  expect(dialog.getByText(/工作室手工收支未授权/)).toBeVisible();
  await ui.click(dialog.getByText(/查看角色权限/));
  expect(within(dialog.getByText(/查看角色权限/).closest("details")!).getByText(/登记订单事件/)).toBeVisible();
  expect(client.api.patch).not.toHaveBeenCalled();
});

it("权限体检只列启用且需要核对的账号，区分范围和依赖", async () => {
  const rows = [user, { ...user, id: 8, username: "offline", is_active: false },
    { ...user, id: 9, username: "safe", role: "SAFE" }];
  const roles = [{ code: "OPERATOR", name: "经办", permissions: ["wechat.read", "wechat.read.all", "wechat.export", "finance.transfer", "order.export"] },
    { code: "SAFE", name: "普通", permissions: ["order.read"] }];
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? rows
    : url === "/roles" ? roles : [] }) as never);
  renderLight(<UsersPanel />, { user: "admin" });
  await ui.click(await screen.findByText("权限体检 · 1 个账号需核对"));
  const report = within(screen.getByLabelText("账号权限体检"));
  expect(report.getByText(/operator01/)).toBeVisible();
  expect(report.getByText(/本人范围仍可查看并导出/)).toBeVisible();
  expect(report.getByText(/内部划转需要两个/)).toBeVisible();
  expect(report.getByText(/导出订单台账需要查看订单台账/)).toBeVisible();
  expect(report.queryByText(/offline|safe/)).toBeNull();
});

it("员工视角按工作室收窄权限，解释被拒操作并可重新检测", async () => {
  const result = { revision: "v1", same_team: false, team_id: 2, permissions: ["customer.read"], role_permissions: ["customer.read", "wechat.read"] };
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? [{ ...user, revision: "v1" }]
    : url === "/users/7/access-preview" ? result : [] }) as never);
  renderLight(<UsersPanel />, { user: "admin" });
  await ui.click(await screen.findByText("员工视角与权限检测"));
  await ui.click(screen.getByRole("combobox", { name: "选择预览员工" }));
  await ui.click(await screen.findByText("业务同事（operator01）", { selector: ".ant-select-item-option-content" }));
  const preview = within(screen.getByLabelText("员工视角与权限检测"));
  expect(await preview.findByText(/工作室限制.*查看微信聊天/)).toBeVisible();
  expect(preview.getByText(/PC 菜单/)).toHaveTextContent("客户中心");
  expect(preview.getByText(/H5 菜单/)).not.toHaveTextContent("资金");
  expect(preview.getByText("微信会话无权查看")).toBeVisible();
  expect(preview.getByText(/导出聊天记录 · 缺少/)).toHaveTextContent("查看微信聊天");
  expect(preview.getByText(/请切换至员工所在工作室核对/)).toBeVisible();
  result.permissions = ["customer.read", "wechat.read"];
  await ui.click(preview.getByRole("button", { name: "重新检测" }));
  expect(await preview.findByText("微信会话仅本人")).toBeVisible();
  expect(client.api.post).not.toHaveBeenCalled();
  expect(client.api.patch).not.toHaveBeenCalled();
});

it("人员搜索匹配账号，未保存的人员编辑取消前需确认", async () => {
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? [user] : [] }) as never);
  renderLight(<UsersPanel />, { user: "admin" });
  await screen.findByText("业务同事");
  const search = screen.getByPlaceholderText("搜索姓名或账号");
  await ui.type(search, "other");
  expect(screen.getByText("没有匹配的人员")).toBeVisible();
  await ui.clear(search);
  await ui.type(search, "OPERATOR01");
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  const dialog = within(await screen.findByRole("dialog"));
  await ui.type(dialog.getByLabelText("姓名"), "甲");
  await ui.click(dialog.getByRole("button", { name: /取消|Cancel/ }));
  await ui.click(await screen.findByText("继续编辑"));
  expect(dialog.getByLabelText("姓名")).toHaveValue("业务同事甲");
  expect(client.api.patch).not.toHaveBeenCalled();
});

it("无管理权限时筛选不暴露团队、账户和越权写入入口", async () => {
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users" ? [user] : [] }) as never);
  renderLight(<UsersPanel />, { user: "viewer" });
  await screen.findByText("业务同事");
  expect(screen.queryByLabelText("团队筛选")).toBeNull();
  expect(screen.queryByText("资金账户")).toBeNull();
  for (const name of ["编辑", "重置密码", "新增", "停用"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  expect(client.api.get).not.toHaveBeenCalledWith("/teams");
});

it("人员角色被其他管理员修改后旧表单不得覆盖新授权", async () => {
  let revision = "r1";
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/users"
    ? [{ ...user, revision, role: revision === "r1" ? "OPERATOR" : "VIEWER" }] : [] }) as never);
  renderLight(<UsersPanel />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const dialog = within(await screen.findByRole("dialog"));
  revision = "r2";
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(await dialog.findByText(/人员资料已变化/)).toBeVisible();
  expect(dialog.getByRole("button", { name: /保存|确定|OK/ })).toBeDisabled();
  expect(client.api.patch).not.toHaveBeenCalled();
});
