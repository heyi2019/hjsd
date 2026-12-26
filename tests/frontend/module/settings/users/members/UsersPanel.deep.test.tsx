import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { UsersPanel } from "@/settings/users/members/UsersPanel";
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

const users = [
  { id: 7, username: "operator01", employee_code: "yy007", display_name: "业务同事", role: "OPERATOR", owner_scope: "SELF", team_ids: [], pool_ids: [], is_active: true, must_change_password: false },
  { id: 8, username: "viewer01", display_name: "查看人甲", role: "VIEWER", owner_scope: "ALL", team_ids: [1], pool_ids: [1], is_active: false, must_change_password: false },
];
const teams = [{ id: 1, code: "T1", name: "一队", is_active: true }];
const pools = [{ id: 1, name: "主池", code: "POOL-A", status: "ACTIVE" }];

beforeEach(() => {
  vi.mocked(client.api).get.mockImplementation(async (url: string) => {
    if (url === "/users") return { data: users };
    if (url === "/teams") return { data: teams };
    if (url === "/pools") return { data: pools };
    return { data: [] };
  });
  vi.mocked(client.api).post.mockResolvedValue({ data: {} });
  vi.mocked(client.api).patch.mockResolvedValue({ data: users[0] });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
});

describe("UsersPanel.deep：写路径与失败分支", () => {
  it("全部业务范围仍展示单独授权的资金账户", async () => {
    renderLight(<UsersPanel />, { user: "admin" });
    const row = (await screen.findByText("viewer01")).closest("tr") as HTMLElement;
    expect(within(row).getAllByText("全部", { selector: "td" })).toHaveLength(1);
    expect(within(row).getByText("主池")).toBeInTheDocument();
  });
  it("新增用户成功：提交表单调用 api.post 并提示已创建", async () => {
    let finish!: (value: { data: object }) => void;
    const pending = new Promise<{ data: object }>((resolve) => { finish = resolve; });
    vi.mocked(client.api).post.mockReturnValueOnce(pending as never);
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    expect(screen.getByText("yy007")).toBeInTheDocument();
    // 新建表单默认隐藏，先点「新增」展开，再填字段并点「保存」。
    await ui.click(screen.getByRole("button", { name: /新增/ }));
    expect(screen.getByText("用户名", { selector: "label" })).toBeVisible();
    await ui.type(screen.getByLabelText("用户名", { exact: true }), "newuser");
    await ui.type(screen.getByLabelText("姓名", { exact: true }), "新同事");
    await ui.type(screen.getByPlaceholderText("初始密码（至少 8 位）"), "password123");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() =>
      expect(vi.mocked(client.api).post).toHaveBeenCalledWith(
        "/users",
        expect.objectContaining({ username: "newuser", display_name: "新同事", password: "password123" }),
      ),
    );
    expect(screen.getByLabelText("用户名", { exact: true })).toBeDisabled();
    expect(screen.getByLabelText("姓名", { exact: true })).toBeDisabled();
    await act(async () => { finish({ data: {} }); await pending; });
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("用户已创建"));
  });

  it("新增用户失败：api.post reject 后 message.error", async () => {
    vi.mocked(client.api).post.mockRejectedValue(new Error("create fail"));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /新增/ }));
    await ui.type(screen.getByLabelText("用户名", { exact: true }), "newuser");
    await ui.type(screen.getByLabelText("姓名", { exact: true }), "新同事");
    await ui.type(screen.getByPlaceholderText("初始密码（至少 8 位）"), "password123");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(message.error).toHaveBeenCalled());
  });

  it("启用停用用户：is_active=false 行点启用调用 patch is_active:true", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("viewer01");
    await ui.click(screen.getByRole("button", { name: /启用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(vi.mocked(client.api).patch).toHaveBeenCalledWith("/users/8", { is_active: true }));
    expect(message.success).toHaveBeenCalledWith("用户已启用");
  });

  it("停用失败：api.patch reject 后 message.error", async () => {
    vi.mocked(client.api).patch.mockRejectedValue(new Error("toggle fail"));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("operator01");
    await ui.click(screen.getByRole("button", { name: /停用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(message.error).toHaveBeenCalled());
  });

  it("编辑失败时在弹窗内显示错误", async () => {
    vi.mocked(client.api).patch.mockRejectedValue(new Error("update fail"));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    const row = (await screen.findByText("operator01")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /编辑/ }));
    const dialog = within(await screen.findByRole("dialog", { name: "编辑用户：业务同事" }));
    await ui.click(dialog.getByRole("button", { name: /OK/ }));
    expect(await dialog.findByText("update fail")).toBeInTheDocument();
  });

  it("重置密码失败时在弹窗内显示错误", async () => {
    vi.mocked(client.api).post.mockRejectedValue(new Error("reset fail"));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    const row = (await screen.findByText("operator01")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /重置密码/ }));
    const resetDialog = within(await screen.findByRole("dialog", { name: "重置密码：业务同事" }));
    await ui.type(resetDialog.getByPlaceholderText("新密码（至少 8 位）"), "new-password");
    await ui.click(resetDialog.getByRole("button", { name: /OK/ }));
    expect(await resetDialog.findByText("reset fail")).toBeInTheDocument();
  });

  it("FE-255：人员主数据失败时显示错误态并锁定新增用户", async () => {
    vi.mocked(client.api).get.mockRejectedValue(new Error("users unavailable"));
    renderLight(<UsersPanel />, { user: "admin" });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(message.error).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /新增/ })).toBeDisabled();
    expect(screen.queryByText("用户数据不可用，请点击重新加载")).not.toBeInTheDocument();
  });
});
