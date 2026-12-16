import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { UserCenterPage } from "@/settings/auth/UserCenterPage";
import { ACCESS_TOKEN_KEY, changePassword as changePasswordApi } from "@/shared/api/client";
import * as client from "@/shared/api/client";
import { useSession } from "@/shared/state/session";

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
  changeUsername: vi.fn(),
  checkBackendHealth: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem(ACCESS_TOKEN_KEY, "test-token");
});

afterEach(async () => {
  await act(async () => {
    message.destroy();
    await Promise.resolve();
  });
});

describe("UserCenterPage：账号信息与修改密码", () => {
  it("填写新密码前显示允许的长度范围", () => {
    renderLight(<UserCenterPage section="password" />, { user: "admin" });
    expect(screen.getByText("密码长度为 8 至 128 位")).toBeVisible();
  });
  it("密码可见性按钮可通过键盘切换并说明当前动作", async () => {
    renderLight(<UserCenterPage section="password" />, { user: "admin" });
    const input = screen.getByLabelText("新密码");
    const toggle = within(input.closest(".ant-input-affix-wrapper") as HTMLElement).getByRole("button", { name: "显示密码" });
    expect(input).toHaveAttribute("type", "password");
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(input).toHaveAttribute("type", "text");
    expect(within(input.closest(".ant-input-affix-wrapper") as HTMLElement).getByRole("button", { name: "隐藏密码" })).toBeInTheDocument();
  });
  it("旧账号改密完成不会解除新账号的首次改密要求", async () => {
    let finish!: () => void;
    vi.mocked(client.changePassword).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(client.login).mockResolvedValueOnce({ id: 2, username: "alice", role: "OPERATOR", display_name: "Alice", must_change_password: true });
    function Probe() {
      const session = useSession();
      return <><span>{`${session.username}:${session.mustChangePassword ? "需要改密" : "无需改密"}`}</span><button onClick={() => void session.changePassword("old", "new-password")}>修改旧账号密码</button><button onClick={() => void session.login("alice", "password")}>登录新账号</button></>;
    }
    renderLight(<Probe />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "修改旧账号密码" }));
    fireEvent.click(screen.getByRole("button", { name: "登录新账号" }));
    expect(await screen.findByText("alice:需要改密")).toBeInTheDocument();
    await act(async () => { finish(); });
    expect(screen.getByText("alice:需要改密")).toBeInTheDocument();
  });
  it("切换账号后旧账号的改密失败不显示在新账号表单", async () => {
    let rejectOld!: (error: Error) => void;
    vi.mocked(client.changePassword).mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }));
    function Screen() {
      const session = useSession();
      return <><UserCenterPage section="password" /><button onClick={() => session.switchUser("viewer")}>切换账号</button></>;
    }
    renderLight(<Screen />, { user: "admin" });
    fireEvent.change(screen.getByLabelText("当前密码"), { target: { value: "old-pass-123" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "new-pass-123" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "new-pass-123" } });
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    await waitFor(() => expect(client.changePassword).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "切换账号" }));
    await act(async () => { rejectOld(new Error("旧账号密码错误")); });
    expect(screen.queryByText("旧账号密码错误")).not.toBeInTheDocument();
  });

  it("修改用户名提交期间锁定该表单", async () => {
    vi.mocked(client.changeUsername).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<UserCenterPage />, { user: "admin" });
    const input = screen.getByLabelText("更改用户名");
    const form = within(input.closest("form")!);
    fireEvent.change(input, { target: { value: "admin-new" } });
    fireEvent.change(form.getByLabelText("当前密码"), { target: { value: "current-pass" } });
    fireEvent.click(form.getByRole("button", { name: "修改用户名" }));
    await waitFor(() => expect(client.changeUsername).toHaveBeenCalledTimes(1));
    expect(input).toBeDisabled();
    expect(form.getByLabelText("当前密码")).toBeDisabled();
  });

  it("修改密码提交期间锁定该表单", async () => {
    vi.mocked(changePasswordApi).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<UserCenterPage />, { user: "admin" });
    const input = screen.getByLabelText("新密码");
    const form = within(input.closest("form")!);
    fireEvent.change(form.getByLabelText("当前密码"), { target: { value: "old-pass-123" } });
    fireEvent.change(input, { target: { value: "new-pass-12345" } });
    fireEvent.change(form.getByLabelText("确认新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.click(form.getByRole("button", { name: "修改密码" }));
    await waitFor(() => expect(changePasswordApi).toHaveBeenCalledTimes(1));
    expect(input).toBeDisabled();
    expect(form.getByLabelText("当前密码")).toBeDisabled();
  });

  it("旧退出请求结束不会覆盖新登录会话", async () => {
    let finish!: () => void;
    vi.mocked(client.logout).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(client.login).mockResolvedValueOnce({ id: 2, username: "alice", role: "OPERATOR", display_name: "Alice" });
    function Probe() {
      const session = useSession();
      return <><span>{session.authenticated ? session.username : "已退出"}</span><button onClick={() => void session.logout()}>退出</button><button onClick={() => void session.login("alice", "password")}>登录新用户</button></>;
    }
    renderLight(<Probe />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    expect(await screen.findByText("已退出")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "登录新用户" }));
    expect(await screen.findByText("alice")).toBeInTheDocument();
    await act(async () => { finish(); });
    expect(screen.getByText("alice")).toBeInTheDocument();
  });
  it("展示当前角色与权限点列表", () => {
    renderLight(<UserCenterPage />, { user: "admin" });
    expect(screen.getByText("系统管理员", { exact: true })).toBeTruthy();
    expect(screen.getByText("admin", { exact: true })).toBeInTheDocument();
    // admin 拥有全部权限点（以「权限点列表」区域为准，避免撞顶栏同名按钮）
    const list = screen.getByLabelText("权限点列表");
    expect(list.querySelectorAll("li").length).toBeGreaterThan(0);
    expect(list.textContent).not.toMatch(/[a-z-]+\.[a-z-]+/);
    expect(document.querySelectorAll(".user-center__form")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /修改密码/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /保存新密码/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /退出登录/ })).not.toBeInTheDocument();
  });

  it("两次新密码不一致时不发请求，错误落入横幅", async () => {
    renderLight(<UserCenterPage />, { user: "admin" });
    fireEvent.change(within(screen.getByLabelText("新密码").closest("form")!).getByLabelText("当前密码"), { target: { value: "old-pass-123" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "different-999" } });
    fireEvent.click(screen.getByRole("button", { name: /修改密码/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(changePasswordApi).not.toHaveBeenCalled();
  });

  it("改密成功调用 API 并提示（不清空需后端确认的场景由后端把关）", async () => {
    renderLight(<UserCenterPage />, { user: "admin" });
    fireEvent.change(within(screen.getByLabelText("新密码").closest("form")!).getByLabelText("当前密码"), { target: { value: "old-pass-123" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.click(screen.getByRole("button", { name: /修改密码/ }));
    await waitFor(() => expect(changePasswordApi).toHaveBeenCalledWith("old-pass-123", "new-pass-12345"));
    expect(await screen.findByText("密码已更新")).toBeInTheDocument();
  });

  it("FE-046：错误旧密码留在用户中心，保留表单并恢复提交按钮", async () => {
    vi.mocked(changePasswordApi).mockRejectedValueOnce(new Error("原密码错误"));
    renderLight(<UserCenterPage />, { user: "admin" });
    fireEvent.change(within(screen.getByLabelText("新密码").closest("form")!).getByLabelText("当前密码"), { target: { value: "wrong-old-pass" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "new-pass-12345" } });
    fireEvent.click(screen.getByRole("button", { name: /修改密码/ }));

    expect(await screen.findByText(/原密码错误/)).toBeInTheDocument();
    expect(within(screen.getByLabelText("新密码").closest("form")!).getByLabelText("当前密码")).toHaveValue("wrong-old-pass");
    expect(screen.getByRole("button", { name: /修改密码/ })).toBeEnabled();
    expect(screen.queryByText("登录工作台")).not.toBeInTheDocument();
  });

  it("修改登录用户名成功后立即更新账号信息，错误时留在表单", async () => {
    vi.mocked(client.changeUsername)
      .mockRejectedValueOnce(new Error("用户名已存在"))
      .mockResolvedValueOnce({ id: 1, username: "admin-new", role: "ADMIN", display_name: "系统管理员" });
    renderLight(<UserCenterPage />, { user: "admin" });
    const input = screen.getByLabelText("更改用户名");
    const form = within(input.closest("form")!);
    const current = form.getByText("admin", { exact: true });
    expect(current).toHaveClass("user-center__username");
    expect(current).not.toHaveAttribute("tabindex");
    expect(form.queryByRole("textbox", { name: "当前用户名" })).not.toBeInTheDocument();
    expect([...input.closest("form")!.querySelectorAll("label")].map((label) => label.textContent)).toEqual([
      "当前用户名", "更改用户名", "当前密码",
    ]);
    fireEvent.change(input, { target: { value: " admin-new " } });
    fireEvent.change(form.getByLabelText("当前密码"), { target: { value: "current-pass" } });
    fireEvent.click(form.getByRole("button", { name: "修改用户名" }));
    expect(await screen.findByText(/用户名已存在/)).toBeInTheDocument();
    expect(input).toHaveValue(" admin-new ");
    expect(screen.getByText("admin", { exact: true })).toBeInTheDocument();
    fireEvent.click(form.getByRole("button", { name: "修改用户名" }));
    expect(await form.findByText("admin-new", { exact: true })).toBeInTheDocument();
    expect(client.changeUsername).toHaveBeenLastCalledWith("admin-new", "current-pass");
  });
});
