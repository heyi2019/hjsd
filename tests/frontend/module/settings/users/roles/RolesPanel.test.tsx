import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { ALL_PERMISSIONS } from "@/shared/state/session";
import { RolesPanel } from "@/settings/users/roles/RolesPanel";

// 先按可见标签定位，再在该标签内核对角色和可访问名称，避免每次计算全部权限的名称。
function permissionBox(scope: ReturnType<typeof within>, name: string) {
  const label = scope.getByText(name, { selector: "label span" }).closest("label");
  if (!label) throw new Error(`找不到权限标签 ${name}`);
  return within(label).getByRole("checkbox", { name });
}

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

describe("RolesPanel：角色与权限维护", () => {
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
    const funds = within(dialog).getByRole("group", { name: "资金中心" });
    const operations = within(dialog).getByRole("group", { name: "经营中心" });
    expect(permissionBox(within(funds), "注资")).not.toBeChecked();
    expect(permissionBox(within(funds), "提取利润")).not.toBeChecked();
    expect(permissionBox(within(operations), "查看投资与收益")).not.toBeChecked();
    for (const name of ["查看投资与收益", "注资", "提取利润", "编辑合作方", "关闭需求", "需求转单", "重置用户密码", "修改导入行", "查看分润通知", "使用 AI 找号", "进入用户中心", "补关联押金合作方"]) {
      expect(permissionBox(within(dialog), name)).not.toBeChecked();
    }
    await ui.click(within(dialog).getByRole("combobox", { name: "复制已有角色权限" }));
    await ui.click(await screen.findByText("业务经办人", { selector: ".ant-select-item-option-content" }));
    expect(count).toHaveTextContent(`已选择 2/${ALL_PERMISSIONS.length} 项权限`);
    expect(within(dialog).getByRole("group", { name: "客户中心" })).toHaveTextContent("1/24");
    await ui.type(within(dialog).getByLabelText("角色名称"), "客户专员");
    await ui.click(within(dialog).getByRole("button", { name: "保存" }));
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    expect(permissionBox(editor, "查看资金")).toBeChecked();
    expect(permissionBox(editor, "查看客户")).not.toBeChecked();
    expect(editor.queryByText("客户角色")).not.toBeInTheDocument();
    expect(editor.getByText("资金角色", { selector: ".ant-select-selection-item" })).toBeInTheDocument();
  });
  it("权限缺少必要查看权限时提示管理员", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const dialog = screen.getByRole("region", { name: "新增角色" });
    await ui.click(screen.getByText("全部权限"));
    await ui.click(permissionBox(within(dialog), "导出客户"));
    expect(within(dialog).getByText("导出客户还需要查看客户权限。")).toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "查看客户"));
    expect(within(dialog).queryByText("导出客户还需要查看客户权限。")).not.toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "发放工资"));
    expect(within(dialog).getByText("在工资页面操作还需要查看工资权限。")).toBeInTheDocument();
    expect(within(dialog).queryByText("进入工资页面还需要查看资金权限。")).not.toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "查看本人工资"));
    expect(within(dialog).getByText(/管理工资、确认结算和发放还需要查看全员工资/)).toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "查看全员工资"));
    await ui.click(permissionBox(within(dialog), "查看资金"));
    expect(within(dialog).queryByText("在工资页面操作还需要查看工资权限。")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("进入工资页面还需要查看资金权限。")).not.toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "导出报表"));
    expect(within(dialog).getByText("导出经营报表还需要查看报表权限。")).toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "查看报表"));
    expect(within(dialog).queryByText("导出经营报表还需要查看报表权限。")).not.toBeInTheDocument();
    const installmentExport = permissionBox(within(dialog), "导出分期与回款");
    const cashflowExport = permissionBox(within(dialog), "导出资金流水");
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
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    await ui.click(permissionBox(editor, "查看库存台账"));
    await ui.click(permissionBox(editor, "导出订单台账"));
    expect(editor.getByText("导出订单台账需要查看订单台账。")).toBeVisible();
    expect(editor.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(permissionBox(editor, "查看订单台账")).not.toBeChecked();
    await ui.click(permissionBox(editor, "查看订单台账"));
    expect(editor.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(editor.getByText(/移除 1 项.*查看库存台账/)).toBeVisible();
  });
  it("提示分期退款过账和订单凭证回看所需权限，不自动授予资金明细", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.click(permissionBox(editor, "分期取消与退款"));
    expect(editor.getByText(/分期取消与退款还需/)).toBeVisible();
    const finance = permissionBox(editor, "过账订单资金事件");
    await ui.click(finance);
    expect(editor.queryByText(/分期取消与退款还需/)).toBeNull();
    await ui.click(finance);
    await ui.click(permissionBox(editor, "登记订单事件"));
    expect(editor.queryByText(/分期取消与退款还需/)).toBeNull();
    expect(editor.getByText(/回看本人上传的凭证/)).toBeVisible();
    const detail = permissionBox(editor, "查看订单资金明细");
    expect(detail).not.toBeChecked();
    await ui.click(detail);
    expect(editor.queryByText(/回看本人上传的凭证/)).toBeNull();
  });

  it("普通退款仅勾选财务过账时保留缺少订单事件的提示", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<RolesPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = within(screen.getByRole("region", { name: "新增角色" }));
    await ui.click(screen.getByText("全部权限"));
    await ui.click(permissionBox(editor, "过账订单资金事件"));
    await ui.click(permissionBox(editor, "取消及退款"));
    const warning = "普通订单取消及退款还需要登记订单事件权限，过账订单资金事件仅支持买号和售出。";
    expect(editor.getByText(warning)).toBeVisible();
    const event = permissionBox(editor, "登记订单事件");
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
    expect(permissionBox(editor, "管理全局分润规则")).not.toBeChecked();
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    expect(editor.getByRole("group", { name: "资金中心" })).toHaveTextContent("1/38");
    for (const name of ["新增工作室收支", "编辑工作室收支", "删除工作室收支", "登记押金", "编辑押金", "释放押金", "登记押金损失",
      "登记对账", "核销差异", "校准余额", "更正校准", "资金划转", "查看本人工资", "查看全员工资", "编辑工资", "确认工资结算", "发放工资"]) {
      expect(permissionBox(editor, name)).not.toBeChecked();
    }
    expect(permissionBox(editor, "查看客户")).toBeChecked();
    expect(permissionBox(editor, "查看资金")).toBeChecked();
    await ui.click(permissionBox(editor, "查看客户"));
    expect(count).toHaveTextContent(`已选择 1/${ALL_PERMISSIONS.length} 项权限`);
    expect(editor.getByRole("group", { name: "客户中心" })).toHaveTextContent("0/24");
    await ui.click(permissionBox(editor, "查看报表"));
    expect(count).toHaveTextContent(`已选择 2/${ALL_PERMISSIONS.length} 项权限`);
    expect(editor.getByRole("group", { name: "经营中心" })).toHaveTextContent("1/9");
    await ui.click(editor.getByRole("button", { name: "保存" }));
    await ui.click(await screen.findByRole("button", { name: "确认保存" }));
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
    await ui.click(permissionBox(within(dialog), "新建客户"));
    await ui.click(permissionBox(within(dialog), "启停合作方"));
    expect(within(dialog).getByText("在客户档案页面操作还需要查看客户权限。")).toBeInTheDocument();
    expect(within(dialog).getByText("在合作方页面操作还需要查看合作方权限。")).toBeInTheDocument();
    await ui.click(permissionBox(within(dialog), "查看客户"));
    await ui.click(permissionBox(within(dialog), "查看合作方"));
    expect(within(dialog).queryByText("在客户档案页面操作还需要查看客户权限。")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("在合作方页面操作还需要查看合作方权限。")).not.toBeInTheDocument();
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
});

it("角色影响预览提示新增全量微信导出并拦截已过期的授权草稿", async () => {
  const role = { code: "CUSTOM_CHAT", revision: "one", name: "聊天", system: false,
    user_count: 3, permissions: ["wechat.read", "wechat.export"] };
  vi.mocked(client.api).get.mockResolvedValue({ data: [role] });
  renderLight(<RolesPanel />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const editor = within(screen.getByRole("region", { name: "编辑角色" }));
  await ui.click(screen.getByText("全部权限"));
  await ui.click(permissionBox(editor, "查看全部微信会话"));
  expect(editor.getByText(/保存后影响 3 个账号/)).toBeVisible();
  expect(editor.getByText(/将可导出工作室全部微信会话/)).toBeVisible();
  await ui.click(editor.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("确认保存")).toBeVisible();
  vi.mocked(client.api).get.mockResolvedValue({ data: [{ ...role, revision: "two" }] });
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(await editor.findByText(/角色配置已变化/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText("确认保存")).not.toBeInTheDocument());
  expect(editor.getByRole("button", { name: "保存" })).toBeDisabled();
});

it("补齐多级依赖只改草稿，筛选保留隐藏权限，越权角色禁止保存", async () => {
  const role = { code: "CUSTOM_A", name: "客服", system: false, permissions: ["customer.contact.export", "order.read"] };
  vi.mocked(client.api).get.mockResolvedValue({ data: [role, { ...role, code: "CUSTOM_B", name: "财务", permissions: ["unknown.restricted"] }] });
  renderLight(<RolesPanel />, { user: "admin" });
  await ui.click(await screen.findByText("权限对比"));
  expect(await screen.findByText(/共同权限 0 项 · 3 项差异/)).toBeVisible();
  await ui.click(screen.getByText("权限对比"));
  await ui.click((await screen.findAllByRole("button", { name: "编辑" }))[0]);
  await ui.click(screen.getByText("一键补齐"));
  await ui.click(await screen.findByText("确认补齐"));
  await ui.type(screen.getByPlaceholderText("搜索页面或权限"), "客户");
  await ui.click(screen.getByText("已修改"));
  expect(screen.getByText("查看客户", { selector: "label span" })).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText(/新增 3 项/, { selector: ".ant-modal-body *" })).toBeVisible();
  await ui.click(screen.getByText("继续编辑"));
  await ui.click(screen.getAllByRole("button", { name: "编辑" })[1]);
  await ui.click(await screen.findByText("放弃修改"));
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
});
