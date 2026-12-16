import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { LoginPage } from "@/settings/auth/LoginPage";
import projectVersion from "../../../../../VERSION?raw";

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

describe("LoginPage：后端前置检查", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("展示品牌介绍与清晰的账号密码登录入口", () => {
    vi.mocked(client.checkBackendHealth).mockResolvedValueOnce(undefined);
    renderLight(<LoginPage />);
    expect(screen.getByRole("heading", { name: "登录工作台", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "产品介绍" })).toHaveTextContent("让经营更清晰");
    expect(screen.getByLabelText("用户名")).toHaveAttribute("autocomplete", "username");
    expect(screen.getByLabelText("用户名")).not.toHaveFocus();
    expect(screen.getByLabelText("密码")).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(screen.getByText(`V${projectVersion.trim()}`)).toBeInTheDocument();
  });

  it("未登录时无凭据读取背景，读取失败保留内置场景和登录表单", async () => {
    vi.setSystemTime(new Date(2026, 11, 16, 8, 0));
    vi.mocked(client.checkBackendHealth).mockResolvedValueOnce(undefined);
    await act(async () => { renderLight(<LoginPage />); });

    expect(fetch).toHaveBeenCalledWith(`${client.API_BASE}/workbench/login-background`,
      expect.objectContaining({ credentials: "omit", cache: "no-store" }));
    expect(screen.getByRole("main")).toHaveAttribute("data-lake", "morning");
    expect(screen.getByRole("main").style.getPropertyValue("--login-scene-image")).toBe("");
    expect(screen.getByRole("button", { name: "登录" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("后端不可达时显示连接提示，而不是等待登录后才报 500", async () => {
    vi.mocked(client.checkBackendHealth).mockRejectedValueOnce(new Error("后端不可达"));

    renderLight(<LoginPage />, { user: "admin" });

    expect(await screen.findByRole("alert")).toHaveTextContent("后端不可达");
  });

  it("登录失败后保留本次提示并允许修改账号重新提交", async () => {
    let failHealth!: (error: Error) => void;
    vi.mocked(client.checkBackendHealth).mockReturnValueOnce(new Promise((_, reject) => { failHealth = reject; }));
    vi.mocked(client.login).mockRejectedValueOnce(new Error("账号或密码错误"))
      .mockRejectedValueOnce(new Error("请稍后再试"));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<LoginPage />);
    const username = screen.getByLabelText("用户名");
    await ui.type(username, "staff");
    await ui.type(screen.getByLabelText("密码"), "test-password");
    await ui.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("账号或密码错误");
    await act(async () => failHealth(new Error("连接检查超时")));
    expect(screen.getByRole("alert")).toHaveTextContent("账号或密码错误");
    await ui.type(username, "2");
    await ui.click(screen.getByRole("button", { name: "登录" }));
    expect(client.login).toHaveBeenLastCalledWith("staff2", "test-password");
    expect(await screen.findByRole("alert")).toHaveTextContent("请稍后再试");
  });

  it("DEV 态 admin 留空密码可以直接登录", async () => {
    vi.mocked(client.checkBackendHealth).mockResolvedValueOnce(undefined);
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<LoginPage />);

    await ui.type(screen.getByLabelText("用户名"), "admin");
    await ui.click(screen.getByRole("button", { name: "登录" }));

    expect(client.login).not.toHaveBeenCalled();
    expect(screen.queryByText("请输入密码")).toBeNull();
  });
});
