import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { UsersPanel } from "@/settings/users/UsersPanel";
import { ALL_PERMISSIONS } from "@/shared/state/session";
import { RolesPanel } from "@/settings/users/RolesPanel";
import * as optionSets from "@/shared/lib/optionSets";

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
  it("预设角色可编辑，普通角色可停用和删除", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [
      { code: "ADMIN", name: "ADMIN", permissions: ["user.manage"], system: true, is_active: true, user_count: 1 },
      { code: "OPERATOR", name: "OPERATOR", permissions: ["customer.read"], system: true, is_active: true, user_count: 0 },
      { code: "CUSTOM_1", name: "测试角色", permissions: [], system: false, is_active: true, user_count: 2 },
    ] });
    renderLight(<RolesPanel />, { user: "admin" });
    expect(await screen.findByRole("columnheader", { name: "操作" })).toBeVisible();
    const operator = (await screen.findByText("业务经办人")).closest("tr") as HTMLElement;
    await ui.click(within(operator).getByRole("button", { name: "编辑" }));
    expect(within(screen.getByRole("region", { name: "编辑角色" })).getByDisplayValue("业务经办人")).toBeInTheDocument();
    await ui.click(within(screen.getByRole("region", { name: "编辑角色" })).getByRole("button", { name: "取消" }));
    expect(within(operator).getByRole("button", { name: "删除" })).toBeEnabled();
    const custom = (await screen.findByText("测试角色")).closest("tr") as HTMLElement;
    expect(within(custom).getByRole("button", { name: "停用" })).toBeInTheDocument();
    expect(within(custom).getByRole("button", { name: "删除" })).toBeDisabled();
    const administrator = (await screen.findByText("系统管理员")).closest("tr") as HTMLElement;
    expect(within(administrator).queryByRole("button", { name: "停用" })).not.toBeInTheDocument();
    expect(within(administrator).getByRole("button", { name: "删除" })).toBeDisabled();
    await ui.click(within(custom).getByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认" }));
    await waitFor(() => expect(client.api.patch).toHaveBeenCalledWith("/roles/CUSTOM_1/status", { is_active: false }));
  });
  it("删除无用户使用的角色后刷新列表", async () => {
    let roles = [{ code: "CUSTOM_DELETE", revision: "test-revision", name: "待删除角色", permissions: [], system: false, is_active: true, user_count: 0 }];
    vi.mocked(client.api).get.mockImplementation(async () => ({ data: roles }) as never);
    vi.mocked(client.api).delete.mockImplementation(async () => { roles = []; return { data: { ok: true } } as never; });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "删除" }));
    expect(screen.getByText("删除后不可恢复；仍有用户使用的角色不能删除。")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(screen.queryByText(/待删除角色/)).not.toBeInTheDocument());
    expect(vi.mocked(client.api).delete).toHaveBeenCalledWith("/roles/CUSTOM_DELETE", { headers: { "If-Match": "test-revision" } });
  });
  it("删除时用户引用发生变化，页面显示服务端拒绝原因", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ code: "CUSTOM_RACE", name: "待检查角色", permissions: [], system: false, is_active: true, user_count: 0 }] });
    vi.mocked(client.api).delete.mockRejectedValue(new Error("角色仍有用户使用，请先调整用户角色"));
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "删除" }));
    await ui.click(screen.getByRole("button", { name: "确认" }));
    expect(await screen.findByText("角色仍有用户使用，请先调整用户角色")).toBeInTheDocument();
    expect(screen.getByText(/待检查角色/)).toBeInTheDocument();
  });
  it("重新聚焦时刷新使用人数和删除状态", async () => {
    let userCount = 1;
    vi.mocked(client.api).get.mockImplementation(async () => ({ data: [{ code: "CUSTOM_2", name: "使用中的角色", permissions: [], system: false, is_active: true, user_count: userCount }] }) as never);
    renderLight(<RolesPanel />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "删除" })).toBeDisabled();
    userCount = 0;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByRole("button", { name: "删除" })).toBeEnabled());
  });
  it("角色列表首次加载失败仅展示一次错误并可重试", async () => {
    vi.mocked(client.api).get.mockRejectedValueOnce(new Error("角色读取失败")).mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    expect(await screen.findByText("角色读取失败")).toBeVisible();
    expect(screen.queryByText(/角色数据不可用/)).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("暂无角色")).toBeVisible();
  });

  it("角色列表刷新失败时禁用旧角色的操作", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ code: "CUSTOM_1", name: "旧角色", permissions: [], system: false, is_active: true, user_count: 0 }] });
    renderLight(<RolesPanel />, { user: "admin" });
    await screen.findByText("旧角色");
    vi.mocked(client.api).get.mockRejectedValue(new Error("角色刷新失败"));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.getByText("角色刷新失败")).toBeInTheDocument());
    for (const name of ["编辑", "停用", "删除"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  });
  it("可以复制已有角色并保存新角色的权限", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ code: "OPERATOR", name: "OPERATOR", permissions: ["customer.read", "user.manage"], system: true }] });
    renderLight(<RolesPanel />, { user: "admin" });
    await screen.findByText("业务经办人");
    expect(screen.queryByRole("button", { name: "复制" })).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const dialog = screen.getByRole("region", { name: "新增角色" });
    await ui.click(screen.getByText("全部权限"));
    const count = within(dialog).getByRole("status");
    expect(count).toHaveTextContent(`已选择 0/${ALL_PERMISSIONS.length} 项权限`);
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(ALL_PERMISSIONS.length);
    for (const name of ["查看投资与收益", "注资", "提取利润", "编辑合作方", "关闭需求", "需求转单", "重置用户密码", "修改导入行", "查看分润通知", "使用 AI 找号", "进入用户中心", "补关联押金合作方"]) {
      expect(within(dialog).getByRole("checkbox", { name })).not.toBeChecked();
    }
    await ui.click(within(dialog).getByRole("combobox", { name: "复制已有角色权限" }));
    await ui.click(await screen.findByText("业务经办人", { selector: ".ant-select-item-option-content" }));
    expect(count).toHaveTextContent(`已选择 2/${ALL_PERMISSIONS.length} 项权限`);
    expect(within(dialog).getByRole("group", { name: "客户中心" })).toHaveTextContent("1/22");
    await ui.type(within(dialog).getByLabelText("角色名称"), "客户专员");
    await ui.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(vi.mocked(client.api).post).toHaveBeenCalledWith("/roles", { name: "客户专员", permissions: ["customer.read", "user.manage"] }));
  });
  it("工作台可单独授权微博铺货，不附加 AI 找号权限", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    vi.mocked(client.api).post.mockResolvedValue({ data: {} });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.type(editor.getByLabelText("角色名称"), "微博运营");
    const group = within(editor.getByRole("group", { name: "工作台" }));
    await ui.click(group.getByRole("checkbox", { name: "使用微博铺货" }));
    expect(group.getByRole("checkbox", { name: "使用 AI 找号" })).not.toBeChecked();
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(client.api.post).toHaveBeenCalledWith("/roles", { name: "微博运营", permissions: ["weibo.use"] }));
  });
  it("切换复制角色时不保留上一次选择的来源", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [
      { code: "CUSTOM_A", name: "客户角色", permissions: ["customer.read"], system: false },
      { code: "CUSTOM_B", name: "资金角色", permissions: ["finance.read"], system: false },
    ] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.click(editor.getByRole("combobox", { name: "复制已有角色权限" }));
    await ui.click(await screen.findByText("客户角色", { selector: ".ant-select-item-option-content" }));
    await ui.click(editor.getByRole("combobox", { name: "复制已有角色权限" }));
    await ui.click(await screen.findByText("资金角色", { selector: ".ant-select-item-option-content" }));
    expect(editor.getByRole("checkbox", { name: "查看资金" })).toBeChecked();
    expect(editor.getByRole("checkbox", { name: "查看客户" })).not.toBeChecked();
    expect(editor.queryByText("客户角色")).not.toBeInTheDocument();
    expect(editor.getByText("资金角色", { selector: ".ant-select-selection-item" })).toBeInTheDocument();
  });
  it("权限缺少必要查看权限时提示管理员", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const dialog = screen.getByRole("region", { name: "新增角色" });
    await ui.click(screen.getByText("全部权限"));
    await ui.click(within(dialog).getByRole("checkbox", { name: "导出客户" }));
    expect(within(dialog).getByText("导出客户还需要查看客户权限。")).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看客户" }));
    expect(within(dialog).queryByText("导出客户还需要查看客户权限。")).not.toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "发放工资" }));
    expect(within(dialog).getByText("在工资页面操作还需要查看工资权限。")).toBeInTheDocument();
    expect(within(dialog).queryByText("进入工资页面还需要查看资金权限。")).not.toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看本人工资" }));
    expect(within(dialog).getByText(/管理工资、确认结算和发放还需要查看全员工资/)).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看全员工资" }));
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看资金" }));
    expect(within(dialog).queryByText("在工资页面操作还需要查看工资权限。")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("进入工资页面还需要查看资金权限。")).not.toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "导出报表" }));
    expect(within(dialog).getByText("导出经营报表还需要查看报表权限。")).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看报表" }));
    expect(within(dialog).queryByText("导出经营报表还需要查看报表权限。")).not.toBeInTheDocument();
    const installmentExport = within(dialog).getByRole("checkbox", { name: "导出分期与回款" });
    const cashflowExport = within(dialog).getByRole("checkbox", { name: "导出资金流水" });
    await ui.click(installmentExport);
    expect(installmentExport).toBeChecked();
    expect(cashflowExport).not.toBeChecked();
  });
  it("按业务板块分组并保存不同板块的权限", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.type(editor.getByLabelText("角色名称"), "跨板块角色");
    for (const [group, permission] of [["业务中心", "新建订单"], ["客户中心", "查看客户"], ["资金中心", "查看资金"], ["经营中心", "查看报表"], ["设置", "管理字段配置"]]) {
      await ui.click(within(editor.getByRole("group", { name: group })).getByRole("checkbox", { name: permission }));
    }
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(vi.mocked(client.api).post).toHaveBeenCalledWith("/roles", expect.objectContaining({ name: "跨板块角色", permissions: expect.arrayContaining(["order.create", "customer.read", "finance.read", "report.read", "field-definition.manage"]) })));
  });
  it("角色权限可独立配置微信查看、管理和导出", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ code: "CUSTOM_WX", name: "微信角色", permissions: ["wechat.read", "wechat.export"], system: false, is_active: true }] });
    vi.mocked(client.api).put.mockResolvedValue({ data: {} });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    await ui.click(screen.getByText("全部权限"));
    const group = within(within(screen.getByRole("region", { name: "编辑角色" })).getByRole("group", { name: "客户中心" }));
    expect(group.getByRole("checkbox", { name: "查看微信聊天" })).toBeChecked();
    expect(group.getByRole("checkbox", { name: "导出微信聊天" })).toBeChecked();
    await ui.click(group.getByRole("checkbox", { name: "添加微信跟进" }));
    expect(group.getByRole("checkbox", { name: "管理微信业务记录" })).not.toBeChecked();
    await ui.click(group.getByRole("checkbox", { name: "导出微信聊天" }));
    await ui.click(within(screen.getByRole("region", { name: "编辑角色" })).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(vi.mocked(client.api).put).toHaveBeenCalledWith("/roles/CUSTOM_WX", { name: "微信角色", permissions: expect.arrayContaining(["wechat.read", "wechat.followup"]) }));
    const payload = vi.mocked(client.api).put.mock.calls[0][1] as { permissions: string[] };
    expect(payload.permissions).not.toContain("wechat.export");
  });
  it("独立配置台账读取与导出，缺少读取时阻止保存并列出变更", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{
      code: "CUSTOM_LEDGER", name: "台账查看", system: false, permissions: ["inventory.read"],
    }] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("region", { name: "编辑角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.click(editor.getByRole("checkbox", { name: "查看库存台账" }));
    await ui.click(editor.getByRole("checkbox", { name: "导出订单台账" }));
    expect(editor.getByText("导出订单台账需要查看订单台账。")).toBeVisible();
    expect(editor.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(editor.getByRole("checkbox", { name: "查看订单台账" })).not.toBeChecked();
    await ui.click(editor.getByRole("checkbox", { name: "查看订单台账" }));
    expect(editor.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(editor.getByText(/移除 1 项.*查看库存台账/)).toBeVisible();
  });
  it("普通退款仅勾选财务过账时保留缺少订单事件的提示", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.click(editor.getByRole("checkbox", { name: "过账订单资金事件" }));
    await ui.click(editor.getByRole("checkbox", { name: "取消及退款" }));
    const warning = "普通订单取消及退款还需要登记订单事件权限，过账订单资金事件仅支持买号和售出。";
    expect(editor.getByText(warning)).toBeVisible();
    const event = editor.getByRole("checkbox", { name: "登记订单事件" });
    expect(event).not.toBeChecked();
    await ui.click(event);
    expect(editor.queryByText(warning)).not.toBeInTheDocument();
  });

  it("业务角色可独立选择售出、退款和分润权限，不自动授权全局规则", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{
      code: "CUSTOM_ORDER", name: "订单人员", system: false, is_active: true,
      permissions: ["order.create", "order.event.post", "order.update", "order.sale", "order.cancel"],
    }] });
    vi.mocked(client.api).put.mockResolvedValue({ data: {} });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("region", { name: "编辑角色" }));
    await ui.click(screen.getByText("全部权限"));
    const group = within(editor.getByRole("group", { name: "业务中心" }));
    await ui.click(group.getByRole("checkbox", { name: "售出及再售" }));
    await ui.click(group.getByRole("checkbox", { name: "取消及退款" }));
    await ui.click(group.getByRole("checkbox", { name: "编辑订单分润" }));
    expect(editor.getByText("编辑订单分润还需要查看订单分润权限。")).toBeVisible();
    await ui.click(group.getByRole("checkbox", { name: "查看订单分润" }));
    expect(editor.getByRole("checkbox", { name: "管理全局分润规则" })).not.toBeChecked();
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(client.api.put).toHaveBeenCalled());
    const payload = vi.mocked(client.api).put.mock.calls[0][1] as { permissions: string[] };
    expect([...payload.permissions].sort()).toEqual(["order.allocation.manage", "order.allocation.read", "order.create", "order.event.post", "order.update"]);
  });
  it("编辑角色时回显已有权限并保留其他板块的选择", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ code: "CUSTOM_EDIT", name: "现有角色", permissions: ["customer.read", "finance.read"], system: false, is_active: true }] });
    vi.mocked(client.api).put.mockResolvedValue({ data: {} });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("region", { name: "编辑角色" }));
    expect(editor.getByRole("textbox", { name: "角色名称" })).toHaveFocus();
    await ui.click(screen.getByText("全部权限"));
    const count = editor.getByRole("status");
    expect(count).toHaveTextContent(`已选择 2/${ALL_PERMISSIONS.length} 项权限`);
    expect(editor.getByRole("group", { name: "资金中心" })).toHaveTextContent("1/36");
    for (const name of ["新增工作室收支", "编辑工作室收支", "删除工作室收支", "登记押金", "编辑押金", "释放押金", "登记押金损失",
      "登记对账", "核销差异", "校准余额", "更正校准", "资金划转", "查看本人工资", "查看全员工资", "编辑工资", "确认工资结算", "发放工资"]) {
      expect(editor.getByRole("checkbox", { name })).not.toBeChecked();
    }
    expect(editor.getByRole("checkbox", { name: "查看客户" })).toBeChecked();
    expect(editor.getByRole("checkbox", { name: "查看资金" })).toBeChecked();
    await ui.click(editor.getByRole("checkbox", { name: "查看客户" }));
    expect(count).toHaveTextContent(`已选择 1/${ALL_PERMISSIONS.length} 项权限`);
    expect(editor.getByRole("group", { name: "客户中心" })).toHaveTextContent("0/22");
    await ui.click(editor.getByRole("checkbox", { name: "查看报表" }));
    expect(count).toHaveTextContent(`已选择 2/${ALL_PERMISSIONS.length} 项权限`);
    expect(editor.getByRole("group", { name: "经营中心" })).toHaveTextContent("1/11");
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(vi.mocked(client.api).put).toHaveBeenCalledWith("/roles/CUSTOM_EDIT", { name: "现有角色", permissions: expect.arrayContaining(["finance.read", "report.read"]) }));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toHaveFocus());
    const payload = vi.mocked(client.api).put.mock.calls[0][1] as { permissions: string[] };
    expect(payload.permissions).not.toContain("customer.read");
  });
  it("客户和合作方操作缺少对应查看权限时提示", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const dialog = screen.getByRole("region", { name: "新增角色" });
    await ui.click(screen.getByText("全部权限"));
    await ui.click(within(dialog).getByRole("checkbox", { name: "新建客户" }));
    await ui.click(within(dialog).getByRole("checkbox", { name: "启停合作方" }));
    expect(within(dialog).getByText("在客户档案页面操作还需要查看客户权限。")).toBeInTheDocument();
    expect(within(dialog).getByText("在合作方页面操作还需要查看合作方权限。")).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看客户" }));
    await ui.click(within(dialog).getByRole("checkbox", { name: "查看合作方" }));
    expect(within(dialog).queryByText("在客户档案页面操作还需要查看客户权限。")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("在合作方页面操作还需要查看合作方权限。")).not.toBeInTheDocument();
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
    const editor = screen.getByLabelText("用户名", { exact: true }).closest<HTMLElement>('[role="region"]')!;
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
  it.each(["team.create", "team.status"])("团队管理权限 %s 提示已归队成员没有可操作的团队", async permission => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{
      code: "CUSTOM_TEAM", name: "团队管理员", permissions: [permission], system: false, is_active: true,
    }] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("region", { name: "编辑角色" }));
    expect(await editor.findByText(/已加入工作室的普通成员/)).toBeVisible();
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
