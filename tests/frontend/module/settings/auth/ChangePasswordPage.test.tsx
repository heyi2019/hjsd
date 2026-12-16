import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { renderLight } from "@fixtures/shared/render";
import { ChangePasswordPage } from "@/settings/auth/ChangePasswordPage";

const changePassword = vi.fn();
const logout = vi.fn();
vi.mock("@/shared/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/state/session")>();
  return {
    ...actual,
    useSession: () => ({ changePassword, logout }),
  };
});

let ui: ReturnType<typeof userEvent.setup>;
function renderPage() {
  return renderLight(<MemoryRouter><ChangePasswordPage /></MemoryRouter>);
}
beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  changePassword.mockResolvedValue(undefined);
  logout.mockResolvedValue(undefined);
});

describe("ChangePasswordPage：首次登录改密", () => {
  it("首次登录改密复用登录页的品牌布局", () => {
    renderPage();
    expect(screen.getByRole("region", { name: "产品介绍" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "首次登录设置密码" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByLabelText("当前密码")).not.toHaveFocus();
  });

  it("两次新密码不一致给出错误提示", async () => {
    renderPage();
    await ui.type(screen.getByLabelText("当前密码"), "old");
    await ui.type(screen.getByLabelText("新密码"), "newpassword");
    await ui.type(screen.getByLabelText("确认新密码"), "different");
    await ui.click(screen.getByRole("button", { name: /保存新密码/ }));
    expect(await screen.findByText("两次输入的新密码不一致")).toBeInTheDocument();
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("提交成功调用 changePassword", async () => {
    renderPage();
    await ui.type(screen.getByLabelText("当前密码"), "old");
    await ui.type(screen.getByLabelText("新密码"), "newpassword");
    await ui.type(screen.getByLabelText("确认新密码"), "newpassword");
    await ui.click(screen.getByRole("button", { name: /保存新密码/ }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith("old", "newpassword"));
  });

  it("首次改密提交期间锁定输入并允许退出", async () => {
    changePassword.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await ui.type(screen.getByLabelText("当前密码"), "old");
    await ui.type(screen.getByLabelText("新密码"), "newpassword");
    await ui.type(screen.getByLabelText("确认新密码"), "newpassword");
    await ui.click(screen.getByRole("button", { name: /保存新密码/ }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("当前密码")).toBeDisabled();
    expect(screen.getByLabelText("新密码")).toBeDisabled();
    expect(screen.getByLabelText("确认新密码")).toBeDisabled();
    expect(screen.getByRole("button", { name: "退出登录" })).toBeEnabled();
  });

  it("提交失败展示后端错误", async () => {
    changePassword.mockRejectedValue(new Error("原密码错误"));
    renderPage();
    await ui.type(screen.getByLabelText("当前密码"), "old");
    await ui.type(screen.getByLabelText("新密码"), "newpassword");
    await ui.type(screen.getByLabelText("确认新密码"), "newpassword");
    await ui.click(screen.getByRole("button", { name: /保存新密码/ }));
    expect(await screen.findByText(/原密码错误/)).toBeInTheDocument();
  });

  it("退出登录调用 logout", async () => {
    const router = createMemoryRouter([{ path: "*", element: <ChangePasswordPage /> }], {
      initialEntries: ["/business/ledger?keyword=HS0022"],
    });
    renderLight(<RouterProvider router={router} />);
    await ui.click(screen.getByRole("button", { name: /退出登录/ }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(router.state.location).toMatchObject({ pathname: "/workbench", search: "" });
  });
});
