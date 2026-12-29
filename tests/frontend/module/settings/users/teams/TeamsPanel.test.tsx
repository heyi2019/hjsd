import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { TeamsPanel } from "@/settings/users/teams/TeamsPanel";

let ui: ReturnType<typeof userEvent.setup>;

import * as client from "@/shared/api/client";
// 列配置独立加载，团队接口的调用次数只统计初次加载与保存后刷新。
vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [] } }));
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

type Team = { id: number; code: string; name: string; description?: string | null; is_active: boolean };

const activeTeam: Team = { id: 1, code: "T01", name: "核心团队", description: "主营", is_active: true };
const inactiveTeam: Team = { id: 2, code: "T02", name: "备用团队", description: null, is_active: false };

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(client.api).get.mockResolvedValue({ data: [activeTeam] });
  vi.mocked(client.api).post.mockResolvedValue({ data: {} });
  vi.mocked(client.api).patch.mockResolvedValue({ data: activeTeam });
  // renderLight 不挂 antd <App>，静态 message 会告警；spy 消除告警并支持断言。
  vi.spyOn(message, "error").mockImplementation(() => ({} as never));
  vi.spyOn(message, "success").mockImplementation(() => ({} as never));
});

describe("TeamsPanel：团队管理", () => {
  it("空列表显示暂无团队", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [] });
    renderLight(<TeamsPanel />, { user: "admin" });
    expect(await screen.findByText("暂无团队")).toBeInTheDocument();
  });

  it("手机新增团队聚焦编辑区并显示名称和说明标签", async () => {
    const base = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    await ui.click(screen.getByRole("button", { name: "新增" }));
    const editor = screen.getByRole("region", { name: "新增团队" });
    await waitFor(() => expect(editor).toHaveFocus());
    expect(screen.getByText("团队名称", { selector: "label" })).toBeVisible();
    expect(screen.getByText("团队说明", { selector: "label" })).toBeVisible();
  });

  it("手机编辑团队使用自适应底部弹窗并保留团队资料", async () => {
    const base = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
    renderLight(<TeamsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", { name: "编辑团队" });
    expect(within(dialog).getByDisplayValue("核心团队")).toBeVisible();
    expect(dialog.closest(".ant-modal-wrap")).toHaveClass("h5-modal-sheet", "h5-sheet-adaptive");
  });

  it("新增团队提交表单并写回", async () => {
    let finish!: (value: { data: object }) => void;
    const pending = new Promise<{ data: object }>((resolve) => { finish = resolve; });
    vi.mocked(client.api).post.mockReturnValueOnce(pending as never);
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    expect(screen.queryByRole("columnheader", { name: "编码" })).toBeNull();
    expect(screen.queryByText("T01")).toBeNull();
    expect(vi.mocked(client.api).get).toHaveBeenCalledWith("/teams", { refreshCache: true });
    expect(screen.queryByPlaceholderText("团队编码")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "新增" }));
    expect(screen.getByLabelText("团队名称", { exact: true })).toHaveFocus();
    expect(screen.getByText("团队名称", { selector: "label" })).toBeVisible();
    expect(screen.getByText("团队说明", { selector: "label" })).toBeVisible();
    await ui.type(screen.getByLabelText("团队名称", { exact: true }), "新团队");
    await ui.type(screen.getByPlaceholderText("说明（可选）"), "测试");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(vi.mocked(client.api).post).toHaveBeenCalledWith(
        "/teams",
        { name: "新团队", description: "测试" },
      ),
    );
    expect(screen.getByLabelText("团队名称", { exact: true })).toBeDisabled();
    expect(screen.getByPlaceholderText("说明（可选）")).toBeDisabled();
    await act(async () => { finish({ data: {} }); await pending; });
    await waitFor(() => expect(screen.getByRole("button", { name: "新增" })).toHaveFocus());
    // 成功后重新加载（api.get 至少被调两次：初次 + 写回）。
    expect(vi.mocked(client.api).get).toHaveBeenCalledTimes(2);
    expect(vi.mocked(message.success)).toHaveBeenCalledWith("团队已创建");
  });

  it("新增失败提示错误", async () => {
    vi.mocked(client.api).post.mockRejectedValue(new Error("create fail"));
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    await ui.click(screen.getByRole("button", { name: "新增" }));
    await ui.type(screen.getByLabelText("团队名称", { exact: true }), "新团队");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(message.error).toHaveBeenCalled());
    expect(String(vi.mocked(message.error).mock.calls[0][0])).toMatch(/create fail/);
  });

  it("停用和启用团队均需二次确认", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [activeTeam, inactiveTeam] });
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    await ui.click(screen.getByRole("button", { name: /停用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() =>
      expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/teams/1", { is_active: false }),
    );
    expect(vi.mocked(message.success)).toHaveBeenCalledWith("团队已停用");
    const enable = await screen.findByRole("button", { name: /启用/ });
    await waitFor(() => expect(enable).toBeEnabled());
    await ui.click(enable);
    await ui.click(await screen.findByRole("button", { name: /确认启用/ }));
    await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/teams/2", { is_active: true }));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith("团队已启用");
  });

  it("管理员编辑团队可登记负责人和到期日并携带原版本", async () => {
    vi.mocked(client.api).get.mockResolvedValue({ data: [{ ...activeTeam, revision: "r1", team_type: "TRIAL" }] });
    renderLight(<TeamsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.type(modal.getByPlaceholderText("负责人姓名"), "张经理");
    await ui.type(modal.getByLabelText(/有效期至/), "2030-12-31{Enter}");
    await ui.click(screen.getByRole("button", { name: /确\s*定|^OK$/ }));
    await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/teams/1",
      expect.objectContaining({ contact_name: "张经理", expires_on: "2030-12-31", expected_revision: "r1" })));
  });

  it("切换状态失败提示错误", async () => {
    vi.mocked(client.api).patch.mockRejectedValue(new Error("toggle fail"));
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    await ui.click(screen.getByRole("button", { name: /停用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(message.error).toHaveBeenCalled());
    expect(String(vi.mocked(message.error).mock.calls[0][0])).toMatch(/toggle fail/);
  });

  it("P1/FE-217：团队数据失败时显示错误空态且禁用新增", async () => {
    vi.mocked(client.api).get.mockRejectedValueOnce(new Error("teams down"));
    renderLight(<TeamsPanel />, { user: "admin" });

    await waitFor(() => expect(message.error).toHaveBeenCalled());
    expect(String(vi.mocked(message.error).mock.calls[0][0])).toMatch(/teams down/);
    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("团队数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增/ })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("核心团队")).toBeVisible();
    expect(screen.getByRole("button", { name: /新增/ })).toBeEnabled();
  });
  it("已有团队刷新失败时禁止基于旧数据切换状态", async () => {
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("核心团队");
    vi.mocked(client.api).get.mockRejectedValue(new Error("刷新失败"));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "hj.reference-data-changed", newValue: JSON.stringify({ resource: "teams" }) })));
    await waitFor(() => expect(screen.getByText("刷新失败")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "停用" })).toBeDisabled();
  });
});

it("团队授权预览按角色取交集，保存仅提交所选功能和原版本", async () => {
  vi.mocked(client.api).get.mockImplementation(async url => ({ data: url === "/teams/modules" ? [
    { key: "customers", label: "客户与合作方", permissions: ["customer.read", "customer.create"] },
    { key: "finder", label: "AI 找号", permissions: ["ai-finder.use"] },
  ] : url === "/roles" ? [
    { code: "VIEWER", name: "查看员", permissions: ["customer.read", "ai-finder.use"] },
  ] : [{ ...activeTeam, revision: "g1", enabled_modules: null }] }));
  renderLight(<TeamsPanel />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "授权" }));
  const dialog = within(await screen.findByRole("dialog"));
  await waitFor(() => expect(dialog.getByRole("radio", { name: "指定开放功能" })).toBeEnabled());
  await ui.click(dialog.getByRole("radio", { name: "指定开放功能" }));
  await ui.click(dialog.getByRole("checkbox", { name: "AI 找号" }));
  expect(dialog.getByText(/限制 1 项 · 使用 AI 找号/)).toBeVisible();
  expect(dialog.getByText(/保留 1 项 · 查看客户/)).toBeVisible();
  expect(dialog.queryByText(/新建客户/)).toBeNull();
  await ui.click(dialog.getByRole("button", { name: "保存授权" }));
  await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/teams/1",
    { enabled_modules: ["customers"], expected_revision: "g1" }));
});

it("团队筛选保留停用项并拦截并发修改后的旧草稿", async () => {
  const team = { ...activeTeam, revision: "v1" };
  vi.mocked(client.api).get.mockResolvedValue({ data: [team, inactiveTeam] });
  renderLight(<TeamsPanel />, { user: "admin" });
  await screen.findByText("核心团队");
  const search = screen.getByPlaceholderText("搜索团队名称");
  await ui.type(search, "备用");
  expect(screen.queryByText("核心团队")).toBeNull();
  expect(screen.getByText("备用团队")).toBeVisible();
  await ui.clear(search);
  await ui.click(within(screen.getByText("核心团队").closest("tr")!).getByRole("button", { name: "编辑" }));
  vi.mocked(client.api).get.mockResolvedValue({ data: [{ ...team, revision: "v2" }] });
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(await screen.findByText(/团队资料已变化/)).toBeVisible();
  expect(client.api.patch).not.toHaveBeenCalled();
});
