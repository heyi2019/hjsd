import { act, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { message } from "antd";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { renderLight } from "@fixtures/shared/render";
import { prepareDictionaryEntry } from "@/settings/business_dictionary/businessDictionaryEntry";
import { SettingsPage } from "@/settings/SettingsPage";
import { BUSINESS_DICTIONARY_ENTRIES } from "@/settings/business_dictionary/businessDictionaryData";
import { api } from "@/shared/api/client";
import h5Version from "@h5/VERSION?raw";
import projectVersion from "../../../../VERSION?raw";

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { request: vi.fn(), get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

afterEach(async () => {
  await act(async () => { message.destroy(); });
});

function setUpTextareaLayout() {
  // jsdom 不加载 Ant Design 的布局样式，为自动高度计算提供可测量的边框和内边距。
  const style = document.createElement("style");
  style.textContent = "textarea { box-sizing: border-box; padding: 4px 11px; border: 1px solid; }";
  document.head.append(style);
  onTestFinished(() => style.remove());
}

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({ data: { overrides: {}, revision: "v1" } });
});


it("桌面直达设置接手首个字典请求，离开后重新读取", async () => {
  const { settingsPanelPreload } = await import("@/settings/panels/panelRegistry");
  await settingsPanelPreload("business-dictionary")?.();
  const href = window.location.href;
  window.history.replaceState(null, "", "#/settings");
  const clear = prepareDictionaryEntry();
  try {
    const view = renderLight(<SettingsPage />, { user: "admin" });
    await screen.findByRole("navigation", { name: "业务字典目录" });
    const reads = () => vi.mocked(api.get).mock.calls.filter(([path]) => path === "/business-dictionary");
    expect(reads()).toHaveLength(1);
    view.rerender(<SettingsPage active={false} />);
    view.rerender(<SettingsPage />);
    await waitFor(() => expect(reads()).toHaveLength(2));
  } finally {
    clear?.();
    window.history.replaceState(null, "", href);
  }
});

it("人员与团队、角色与权限页提供二级标题", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/business-dictionary"
    ? { overrides: {}, revision: "v1" } : [] }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "人员与团队" }));
  expect(screen.getByRole("heading", { name: "人员与团队", level: 2 })).toBeInTheDocument();
  await ui.click(screen.getByRole("tab", { name: "角色与权限" }));
  expect(screen.getByRole("heading", { name: "角色与权限", level: 2 })).toBeInTheDocument();
});

it("设置表单跨手机和电脑宽度时保留弹窗和草稿，关闭后切换页面布局", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const viewport = new EventTarget();
  const base = window.matchMedia("");
  let narrow = true;
  const media = vi.spyOn(window, "matchMedia").mockImplementation(query => query.includes("max-width: 640px") ? {
    ...base, media: query, get matches() { return narrow; },
    addEventListener: viewport.addEventListener.bind(viewport),
    removeEventListener: viewport.removeEventListener.bind(viewport),
  } : base);
  const change = (mobile: boolean) => act(() => {
    narrow = mobile;
    viewport.dispatchEvent(new Event("change"));
  });
  vi.mocked(api.get).mockImplementation(async path => ({ data: path === "/users"
    ? [{ id: 7, username: "member", display_name: "同事", role: "OPERATOR", is_active: true }]
    : path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
  try {
    renderLight(<MemoryRouter initialEntries={["/settings/organization/users"]}><SettingsPage /></MemoryRouter>, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "重置密码" }, { timeout: 10000 }));
    const draft = await screen.findByPlaceholderText("新密码（至少 8 位）");
    await ui.type(draft, "draft");
    for (const mobile of [false, true, false]) {
      change(mobile);
      expect(screen.getByRole("dialog")).toContainElement(draft);
      expect(draft).toHaveValue("draft");
    }
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: /取消|Cancel/ }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    expect(await screen.findByRole("tab", { name: "人员与团队" })).toBeInTheDocument();
  } finally { media.mockRestore(); }
});

it("未授予版本更新权限时设置里不出现版本记录", () => {
  renderLight(<SettingsPage />, { user: "restricted" });
  expect(screen.getByRole("tab", { name: "配置中心" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "版本记录" })).toBeNull();
});

it("电脑设置可查看 ERP 和 H5 版本记录", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<SettingsPage />, { user: "employee" });
  await ui.click(screen.getByRole("tab", { name: "版本记录" }));
  const current = await screen.findByRole("region", { name: "当前版本" });
  expect(current).toHaveTextContent(`V${projectVersion.trim()}`);
  expect(current).toHaveTextContent(`V${h5Version.trim()}`);
  expect(screen.getByRole("heading", { name: "发布记录" })).toBeInTheDocument();
});

it("手机设置可查看版本记录并返回", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...base, media: query, matches: query.includes("max-width: 640px") || query.includes("max-width: 960px") }));
  try {
    renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user: "employee" });
    await ui.click(screen.getByRole("link", { name: "版本记录" }));
    const records = document.querySelectorAll(".version-history__list [aria-expanded]");
    expect(records.length).toBeGreaterThan(0);
    records.forEach(record => expect(record).toHaveAttribute("aria-expanded", "false"));
    await ui.click(records[0]);
    expect(records[0]).toHaveAttribute("aria-expanded", "true");
    await ui.click(records[0]);
    expect(records[0]).toHaveAttribute("aria-expanded", "false");
    const current = screen.getByRole("region", { name: "当前版本" });
    expect(current).toHaveTextContent(`V${projectVersion.trim()}`);
    expect(current).toHaveTextContent(`V${h5Version.trim()}`);
    await ui.click(screen.getByRole("button", { name: "返回设置" }));
    expect(screen.getByRole("navigation", { name: "设置项目" })).toBeInTheDocument();
  } finally { media.mockRestore(); }
});

it("AI 配置下可切换 AI 接入和 AI 找号", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
    : path === "/ai-search-configuration" ? { website_url: "" }
    : path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
  let refreshed = false;
  let finish!: () => void;
  let modelList = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(api.request).mockImplementation(async ({ url }) => {
    if (url?.endsWith("/configuration")) await modelList;
    return { data: url?.endsWith("/model-selection")
      ? { revision: refreshed ? "2" : "1", values: { acquisition: refreshed ? "cloud" : "", artwork: "", description: "", finder: "" }, choices: [{ value: "cloud", label: "OpenAI · test", features: ["acquisition", "artwork", "description", "finder"] }], default_model: "未配置" }
      : url?.endsWith("/configuration") ? { revision: 0, mode: "CLOUD", providers: { "https://api.openai.com/v1": "OpenAI" }, models: [] } : [] } as never;
  });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "配置中心" }));
  expect(await screen.findByRole("heading", { name: "配置中心", level: 2 })).toBeInTheDocument();
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  expect(screen.getByRole("heading", { name: "AI 配置", level: 2 })).toBeInTheDocument();
  expect(await screen.findByLabelText("API Key", {}, { timeout: 10000 })).toBeInTheDocument();
  expect(await screen.findByText("功能模型")).toBeVisible();
  const loadingModels = screen.getByRole("status", { name: "正在加载模型列表" });
  expect(loadingModels.querySelector(".ant-skeleton")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "新增模型" })).toBeNull();
  await act(async () => { finish(); });
  expect(await screen.findByRole("button", { name: "新增模型" })).toBeEnabled();
  await ui.click(screen.getByRole("tab", { name: "配置中心" }));
  modelList = new Promise<void>(resolve => { finish = resolve; });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  expect(await screen.findByRole("status", { name: "上次模型列表" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "新增模型" })).toBeNull();
  await act(async () => { finish(); });
  expect(await screen.findByRole("button", { name: "新增模型" })).toBeEnabled();
  for (const name of ["AI获客分析", "AI作图", "AI描述", "AI找号"]) expect(await screen.findByRole("combobox", { name })).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "编辑功能模型" }));
  await ui.click(screen.getByRole("combobox", { name: "AI描述" }));
  await ui.click(await screen.findByText("OpenAI · test"));
  await ui.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("combobox", { name: "AI描述" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "AI描述" }).closest(".ant-select")).toHaveTextContent("跟随默认配置 · 未配置");
  await ui.click(screen.getByRole("button", { name: "编辑功能模型" }));
  await ui.click(screen.getByRole("combobox", { name: "AI描述" }));
  await ui.click(await screen.findByText("OpenAI · test"));
  await ui.click(screen.getByRole("button", { name: "新增模型" }));
  await ui.type(screen.getByPlaceholderText("视觉模型名称"), "new-model");
  vi.mocked(api.request).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } })
    .mockResolvedValueOnce({ data: { revision: 2, default_id: 2, mode: "CLOUD",
      providers: { "https://api.openai.com/v1": "OpenAI" }, models: [] } } as never);
  await ui.click(screen.getByRole("button", { name: "保存模型" }));
  expect(await screen.findByText(/模型列表已刷新，草稿已保留/)).toBeVisible();
  expect(screen.getByPlaceholderText("视觉模型名称")).toHaveValue("new-model");
  refreshed = true;
  await ui.click(screen.getByRole("button", { name: "保存模型" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "AI获客分析" }).closest(".ant-select")).toHaveTextContent("OpenAI · test"));
  expect(screen.getByRole("combobox", { name: "AI描述" }).closest(".ant-select")).toHaveTextContent("OpenAI · test");
  vi.mocked(api.request).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } })
    .mockResolvedValueOnce({ data: {
      revision: "3", values: { acquisition: "cloud", artwork: "", description: "other", finder: "" },
      choices: ["cloud", "other"].map(value => ({ value, label: value, features: ["acquisition", "description"] })),
      default_model: "未配置",
    } } as never);
  await ui.click(screen.getByRole("button", { name: "保存功能模型" }));
  expect(await screen.findByText(/这项配置已被修改，当前使用 other/)).toBeVisible();
  expect(screen.getByRole("button", { name: "保存功能模型" })).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "保留我的选择" }));
  await ui.click(screen.getByRole("button", { name: "保存功能模型" }));
  await waitFor(() => expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
    method: "PUT", url: "/artwork-settings/model-selection",
    data: { acquisition: "cloud", artwork: "", description: "cloud", finder: "", revision: "3" },
  })));
  expect(screen.queryByRole("tab", { name: "AI作图" })).toBeNull();
  await ui.click(await screen.findByRole("tab", { name: "AI 找号" }, { timeout: 5000 }));
  expect(await screen.findByLabelText("选号网址")).toBeInTheDocument();
});

it("AI 接入和找号配置需要进入编辑才能修改并可取消", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: true }
    : path === "/ai-search-configuration" ? { website_url: "https://yxjyzh.com/#/game/nnOv?id=1" } : { overrides: {}, revision: "v1" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  expect(await screen.findByLabelText("API Key")).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  expect(screen.getByLabelText("API Key")).toBeEnabled();
  await ui.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("API Key")).toBeDisabled();
  await ui.click(await screen.findByRole("tab", { name: "AI 找号" }, { timeout: 5000 }));
  expect(await screen.findByLabelText("选号网址")).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.clear(screen.getByLabelText("选号网址"));
  await ui.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("选号网址")).toHaveValue("https://yxjyzh.com/#/game/nnOv?id=1");
});

it("手机设置中 AI 配置包含两个页面", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...base, media: query, matches: query.includes("max-width: 640px") || query.includes("max-width: 960px") }));
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
    : path === "/ai-search-configuration" ? { website_url: "" } : { overrides: {}, revision: "v1" } }) as never);
  vi.mocked(api.request).mockImplementation(async ({ url }) => ({ data: url?.endsWith("/configuration")
    ? { providers: { cloud: "云端模型" }, models: [{ id: 1, model: "image-test", endpoint: "cloud", enabled: true }] }
    : url?.endsWith("/model-selection") ? { values: {}, choices: [], revision: "1" } : [] }) as never);
  try {
    renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user: "admin" });
    await ui.click(screen.getByRole("link", { name: "AI 配置" }));
    expect(await screen.findByLabelText("API Key")).toBeInTheDocument();
    await screen.findByText("image-test");
    const groups = document.querySelectorAll<HTMLElement>(".ai-model-row .h5-inline-actions");
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getAllByRole("button", { name: /^(编辑|测试连接)$/ }).map(button => button.textContent)).toEqual(["编辑", "测试连接"]);
    expect(within(groups[1]).getAllByRole("button", { name: /^(编辑|测试连接|停用)$/ }).map(button => button.textContent)).toEqual(["编辑", "测试连接", "停用"]);
    const testHint = screen.getByRole("button", { name: "测试连接说明" });
    expect(testHint.parentElement).toBe(within(groups[0]).getByRole("button", { name: /^测试连接$/ }).parentElement);
    await ui.click(testHint);
    expect(await screen.findByText(/测试使用已保存的密钥和模型/)).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "image-test 测试连接说明" }));
    expect(await screen.findByText(/测试连接会调用所选模型/)).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "新增模型" }));
    const model = await screen.findByLabelText("视觉模型");
    await waitFor(() => expect(model.closest(".ai-model-editor")).toHaveFocus());
    expect(screen.getByLabelText("背景生图模型")).toBeVisible();
    expect(screen.getByLabelText("接口密钥")).toBeVisible();
    expect(api.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: "POST" }));
    await ui.click(await screen.findByRole("tab", { name: "AI 找号" }, { timeout: 5000 }));
    expect(await screen.findByLabelText("选号网址")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "返回设置" }));
    expect(await screen.findByRole("navigation", { name: "设置项目" })).toBeInTheDocument();
  } finally { media.mockRestore(); }
});

it("管理员可以配置 AI 找号网址", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-search-configuration"
    ? { website_url: "" } : { overrides: {}, revision: "v1" } }) as never);
  const website_url = "https://yxjyzh.com/#/game/nnOv?id=1";
  vi.mocked(api.put).mockReset().mockResolvedValue({ data: { website_url } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await ui.click(await screen.findByRole("tab", { name: "AI 找号" }, { timeout: 5000 }));
  await screen.findByLabelText("选号网址");
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.type(await screen.findByLabelText("选号网址"), website_url);
  await ui.click(screen.getByRole("button", { name: "保存网址" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/ai-search-configuration", { website_url }));
});

it("模型提供官方选项并保留已保存的旧模型", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-chat", has_api_key: true }
    : { overrides: {}, revision: "v1" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  expect(await screen.findByText("已保存的旧模型：deepseek-chat，请选择可用模型后保存。")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("combobox", { name: "模型" }));
  expect(await screen.findByTitle("deepseek-flash")).toBeInTheDocument();
  expect(screen.getByTitle("deepseek-v4-pro")).toBeInTheDocument();
});

it("管理员可以填写 DeepSeek 密钥并保存，保存后不回显密钥", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
    : { overrides: {}, revision: "v1" } }) as never);
  vi.mocked(api.put).mockResolvedValue({ data: { provider: "deepseek", model: "deepseek-flash", has_api_key: true } });
  vi.mocked(api.request).mockImplementation(async ({ url }) => ({ data: url?.endsWith("/configuration")
    ? { revision: 1, mode: "CLOUD", models: [], providers: { "https://api.openai.com/v1": "OpenAI" } }
    : url?.endsWith("/model-selection") ? { values: {}, choices: [], revision: "1" } : [] }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  expect(await screen.findByText("未配置 API Key", {}, { timeout: 5000 })).toBeInTheDocument();
  await ui.click(await screen.findByRole("button", { name: "新增模型" }));
  await ui.type(screen.getByPlaceholderText("视觉模型名称"), "other-model");
  await ui.type(screen.getByPlaceholderText("请输入 API Key"), "other-test-key");
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.type(screen.getByLabelText("API Key"), "sk-example");
  await ui.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/ai-configuration", { api_key: "sk-example", model: "deepseek-flash" }));
  expect(await screen.findByText("已配置 API Key")).toBeInTheDocument();
  expect(screen.getByLabelText("API Key")).toHaveValue("");
  expect(screen.getByPlaceholderText("视觉模型名称")).toHaveValue("other-model");
  expect(screen.getByPlaceholderText("请输入 API Key")).toHaveValue("other-test-key");
  await ui.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByDisplayValue("other-test-key")).toBeNull();
});

it("AI 配置保存期间防重复提交，失败时在页面显示错误", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
    : { overrides: {}, revision: "v1" } }) as never);
  let rejectSave!: (reason: Error) => void;
  vi.mocked(api.put).mockReset().mockImplementation(() => new Promise((_resolve, reject) => { rejectSave = reject; }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await screen.findByText("未配置 API Key");
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.type(screen.getByLabelText("API Key"), "sk-example");
  const saveButton = screen.getByRole("button", { name: "保存配置" });
  await ui.click(saveButton);
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  expect(saveButton).toBeDisabled();
  await act(async () => rejectSave(new Error("保存失败")));
  expect(await screen.findByText("保存失败")).toBeInTheDocument();
  expect(screen.getByLabelText("API Key")).toHaveValue("sk-example");
});

it("测试连接使用已保存的配置并展示结果", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: true }
    : { overrides: {}, revision: "v1" } }) as never);
  vi.mocked(api.post).mockResolvedValue({ data: { message: "连接成功" } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await screen.findByText("已配置 API Key");
  expect(screen.queryByText(/密钥保存后不会显示/)).not.toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "API Key说明" }));
  expect(await screen.findByText(/密钥保存后不会显示/)).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "测试连接说明" }));
  expect(await screen.findByText(/测试使用已保存的密钥和模型/)).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "测试连接" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/ai-configuration/test", undefined, expect.any(Object)));
  expect(await screen.findByText("连接成功")).toBeInTheDocument();
});

it("已保存密钥后可以单独修改模型", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-v4-pro", has_api_key: true }
    : { overrides: {}, revision: "v1" } }) as never);
  vi.mocked(api.put).mockReset().mockResolvedValue({ data: { provider: "deepseek", model: "deepseek-flash", has_api_key: true } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await screen.findByText("已配置 API Key");
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("combobox", { name: "模型" }));
  await ui.click(await screen.findByTitle("deepseek-flash"));
  await ui.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/ai-configuration", { model: "deepseek-flash" }));
});

it("未保存密钥不能测试，连接失败后显示原因", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/ai-configuration"
    ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
    : { overrides: {}, revision: "v1" } }) as never);
  vi.mocked(api.put).mockResolvedValue({ data: { provider: "deepseek", model: "deepseek-flash", has_api_key: true } });
  vi.mocked(api.post).mockReset().mockRejectedValue(new Error("连接失败"));
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await screen.findByText("未配置 API Key");
  await ui.click(screen.getByRole("button", { name: "测试连接" }));
  expect(await screen.findByText("请先保存 DeepSeek API Key")).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  expect(screen.getByRole("button", { name: "测试连接" })).toBeEnabled();
  await ui.type(screen.getByLabelText("API Key"), "sk-example");
  await ui.click(screen.getByRole("button", { name: "保存配置" }));
  await screen.findByText("已配置 API Key");
  await ui.click(screen.getByRole("button", { name: "测试连接" }));
  expect(await screen.findByText("连接失败")).toBeInTheDocument();
});

it.each(["admin", "operator", "finance", "auditor", "viewer", "employee"])("%s 角色的手机和电脑设置入口权限一致", async (user) => {
  const base = window.matchMedia("");
  const matchMedia = vi.spyOn(window, "matchMedia");
  const setH5 = (mobile: boolean) => matchMedia.mockImplementation((query) => ({
    ...base, media: query, matches: mobile && (query.includes("max-width: 640px") || query.includes("max-width: 960px")),
  }));
  setH5(true);
  const mobile = renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user });
  const h5Items = within(screen.getByRole("navigation", { name: "设置项目" })).getAllByRole("link").map((item) => item.textContent);
  mobile.unmount();
  setH5(false);
  const desktop = renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user });
  const desktopItems = screen.getAllByRole("tab").map((item) => item.textContent);
  expect(h5Items).toEqual(desktopItems);
  expect(h5Items.includes("人员与团队")).toBe(user === "admin");
  expect(h5Items.includes("角色与权限")).toBe(user === "admin");
  expect(h5Items.includes("审计记录")).toBe(["admin", "finance", "auditor"].includes(user));
  expect(h5Items.includes("订单导入")).toBe(["admin", "operator", "employee"].includes(user));
  expect(h5Items.includes("AI 配置")).toBe(user === "admin");
  desktop.unmount();
  matchMedia.mockRestore();
});

it("手机端可从设置进入角色管理并返回", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...base, media: query, matches: query.includes("max-width: 640px") || query.includes("max-width: 960px") }));
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/roles" ? [] : { overrides: {}, revision: "v1" } }) as never);
  try {
    renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user: "admin" });
    await ui.click(screen.getByRole("link", { name: "角色与权限" }));
    expect(await screen.findByRole("button", { name: "新增" })).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "返回设置" }));
    expect(await screen.findByRole("navigation", { name: "设置项目" })).toBeInTheDocument();
  } finally { media.mockRestore(); }
});

it("手机端无管理权限时直达角色管理会返回设置", async () => {
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...base, media: query, matches: query.includes("max-width: 640px") || query.includes("max-width: 960px") }));
  try {
    renderLight(<MemoryRouter initialEntries={["/settings/roles"]}><SettingsPage /></MemoryRouter>, { user: "viewer" });
    expect(await screen.findByRole("navigation", { name: "设置项目" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新建角色" })).not.toBeInTheDocument();
  } finally { media.mockRestore(); }
});

it("业务字典读取失败时不显示未经确认的默认说明，重试后显示保存内容", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let fail!: (error: Error) => void;
  vi.mocked(api.get).mockImplementation((path) => path === "/business-dictionary"
    ? new Promise((_resolve, reject) => { fail = reject; }) as never
    : Promise.resolve({ data: [] }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  expect(screen.queryByText("本方承担资金、库存和利润。")).not.toBeInTheDocument();
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  await act(async () => fail(new Error("读取失败")));
  expect(await screen.findByText(/业务字典加载失败/)).toBeInTheDocument();
  expect(screen.queryByText("本方承担资金、库存和利润。")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary"
    ? { overrides: { "business_mode.self": "已保存的自营说明" }, revision: "v2" } : [] }) as never);
  await ui.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("已保存的自营说明")).toBeInTheDocument();
});

it("配置中心切回保留导航搜索，业务字典重新读取", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const read = vi.fn(async () => ({ data: { overrides: {}, revision: "v1" } }));
  vi.mocked(api.get).mockImplementation(path => (path === "/business-dictionary" ? read() : Promise.resolve({ data: [] })) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await ui.click(screen.getByRole("tab", { name: "配置中心" }));
  const search = await screen.findByPlaceholderText("搜索配置名称或用途");
  await ui.type(search, "编号");
  await ui.click(screen.getByRole("tab", { name: "业务字典" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await ui.click(screen.getByRole("tab", { name: "配置中心" }));
  expect(await screen.findByPlaceholderText("搜索配置名称或用途")).toHaveValue("编号");
});

it("业务字典编辑说明后保存并更新页面", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
  vi.mocked(api.put).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v2" } }) as never);
  const view = renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const field = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.clear(field);
  await ui.type(field, "自营业务说明");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("自营业务说明")).toBeInTheDocument();
  expect(api.put).toHaveBeenCalledWith("/business-dictionary", expect.objectContaining({ expected_revision: "v1" }));
  const saved = vi.mocked(api.put).mock.calls[0][1] as { overrides: Record<string, string> };
  expect(saved.overrides).toEqual({ "business_mode.self": "自营业务说明" });
  view.unmount();
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: saved.overrides, revision: "v2" } : [] }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  expect(await screen.findByText("自营业务说明")).toBeInTheDocument();
});

it("业务字典按主题分组编辑并保留跨组草稿", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
  let finish!: () => void;
  vi.mocked(api.put).mockImplementation((_path, data) => new Promise(resolve => {
    finish = () => resolve({ data: { ...(data as object), revision: "v2" } } as never);
  }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const editor = await screen.findByRole("dialog", { name: "编辑业务字典说明" });
  await waitFor(() => expect(within(editor).getAllByRole("textbox")[0]).toHaveFocus());
  const initial = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.clear(initial);
  await ui.type(initial, "自营新说明");
  await ui.click(screen.getByRole("tab", { name: "返点规则" }));
  const rebate = screen.getByLabelText("返点规则 · 买号返点");
  await ui.clear(rebate);
  await ui.type(rebate, "返点新说明");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/business-dictionary", expect.objectContaining({ overrides: expect.objectContaining({ "business_mode.self": "自营新说明", "rebate.buy": "返点新说明" }) })));
  expect(rebate).toBeDisabled();
  await act(async () => finish());
});


it("业务字典保存冲突后重新加载最新版本", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  let updated = false;
  vi.mocked(api.get).mockImplementation((path, config) => {
    if (path !== "/business-dictionary") return Promise.resolve({ data: [] }) as never;
    const fresh = updated && (config as { refreshCache?: boolean } | undefined)?.refreshCache;
    return Promise.resolve({ data: fresh
      ? { overrides: { "business_mode.self": "其他用户的新说明" }, revision: "v2" }
      : { overrides: {}, revision: "v1" } }) as never;
  });
  vi.mocked(api.put).mockImplementationOnce(() => {
    updated = true;
    return Promise.reject(new Error("版本已变化"));
  }).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v3" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await ui.click(await screen.findByRole("button", { name: "放弃修改并重新加载" }));
  expect(await screen.findByText("其他用户的新说明")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenLastCalledWith("/business-dictionary", expect.objectContaining({ expected_revision: "v2" })));
});

it("业务字典读取并保存稳定标识，保留未知配置", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  const overrides = {
    "business_mode.self": "新版自营说明",
    "account_flow.unlist_platform": "旧版下架说明",
    unknown_future_key: "其他配置",
  };
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides, revision: "v1" } : [] }) as never);
  vi.mocked(api.put).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v2" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  expect(await screen.findByText("新版自营说明")).toBeInTheDocument();
  expect(screen.getByText(/旧版下架说明/)).toBeInTheDocument();
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/business-dictionary", {
    overrides: { "business_mode.self": "新版自营说明", "account_flow.unlist_platform": "旧版下架说明", unknown_future_key: "其他配置" },
    expected_revision: "v1",
  }));
});


it("业务字典按自定义全文定位，恢复单项默认并对比修改", async () => {
  setUpTextareaLayout();
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockResolvedValue({ data: { revision: "v1", overrides: { "rebate.buy": "新说明[1]" } } });
  vi.mocked(api.put).mockResolvedValue({ data: { revision: "v2", overrides: {} } });
  renderLight(<SettingsPage />, { user: "admin" });
  const search = await screen.findByLabelText("搜索业务字典");
  await ui.type(search, "新说明");
  expect(screen.getByText("匹配 1 条")).toBeVisible();
  await ui.click(screen.getByText("新说明", { selector: "mark" }));
  await waitFor(() => expect(screen.getByText("新说明[1]")).toHaveFocus());
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.type(await screen.findByLabelText("定位编辑条目"), "买号返点");
  await ui.click(screen.getByText("买号返点", { selector: "mark" }));
  await ui.click(await screen.findByRole("button", { name: "返点规则 · 买号返点恢复默认" }));
  await ui.click(screen.getByText("对比修改（1）"));
  expect(screen.getByText("修改前")).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/business-dictionary", { expected_revision: "v1", overrides: {} }));
});

it("业务字典并发编辑按条目合并，冲突需明确选择后才能保存", async () => {
  setUpTextareaLayout();
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let changed = false;
  const other = { "rebate.sell": "新的卖号说明", future: "保留配置" };
  vi.mocked(api.get).mockImplementation(async path => ({ data: path === "/business-dictionary" && changed
    ? { revision: "v2", overrides: { ...other, "business_mode.self": "他人修改" } }
    : { revision: "v1", overrides: {} } }) as never);
  vi.mocked(api.put).mockImplementationOnce(async () => { changed = true; throw new Error("版本已变化"); })
    .mockImplementation(async (_, data) => ({ data: { ...data as object, revision: "v3" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const field = await screen.findByLabelText("业务模式 · 自营");
  await ui.clear(field);
  await ui.type(field, "我的说明");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await ui.click(await screen.findByText("加载新版并保留草稿"));
  await screen.findByText("保留我的修改");
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  await ui.click(screen.getByText("保留我的修改"));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenLastCalledWith("/business-dictionary", {
    expected_revision: "v2", overrides: { ...other, "business_mode.self": "我的说明" },
  }));
});

it("业务字典页面展示全部说明", async () => {
  expect(BUSINESS_DICTIONARY_ENTRIES).toHaveLength(59);
  expect(new Set(BUSINESS_DICTIONARY_ENTRIES.map((entry) => entry.id)).size).toBe(BUSINESS_DICTIONARY_ENTRIES.length);
  const { container } = renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  for (const entry of BUSINESS_DICTIONARY_ENTRIES) {
    expect(container.textContent).toContain(entry.defaultText);
  }
});


it("业务字典按动作分组展示入库规则", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());

  const dictionary = within(screen.getByRole("table"));
  const profitRule = dictionary.getByText("分润规则");
  const cancellationModel = dictionary.getByText("取消模型");
  expect(profitRule.compareDocumentPosition(cancellationModel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(dictionary.getByText("回收/提号未售出")).toBeInTheDocument();
  expect(dictionary.getByText("已售出")).toBeInTheDocument();
  expect(dictionary.getByText("入库规则")).toBeInTheDocument();
  expect(dictionary.getByText(/只要历史账号仍未售出，就禁止重复入库/)).toBeInTheDocument();
  expect(dictionary.getByText(/历史账号已售出后，重复建单视为账号回流/)).toBeInTheDocument();
  expect(
    dictionary.getByText("取消模型").compareDocumentPosition(dictionary.getByText("入库规则")) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // 三层分组结构渲染（结构断言，不锁具体文案）
  expect(document.querySelectorAll(".business-dictionary__group").length).toBeGreaterThanOrEqual(3);
  // 动作行数量健康，防止整段误删
  expect(document.querySelectorAll(".business-dictionary__action-line").length).toBeGreaterThan(10);
  expect(screen.queryByText("业务事实冲销")).not.toBeInTheDocument();
  expect(screen.getByText(/实际退回的资金按退款登记/)).toBeInTheDocument();
});

it("游戏知识库与四类专项训练按入口加载，保留样图和排版审核路径", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.startsWith("/artwork/")) return { data: { items: [], total: 0 } } as never;
    if (path.startsWith("/ai-training/")) return { data: { items: [], stats: {
      total: 0, pending: 0, approved: 0, withdrawn: 0, evaluated: 0, accurate: 0, adopted: 0, corrected: 0,
      accuracy: null, adoption_rate: null, correction_rate: null,
    } } } as never;
    return { data: path === "/business-dictionary" ? { overrides: {}, revision: "v1" }
      : path === "/ai-configuration" ? { provider: "deepseek", model: "deepseek-flash", has_api_key: false }
      : path === "/ai-finder/samples" ? { items: [] } : [] } as never;
  });
  renderLight(<MemoryRouter><SettingsPage /></MemoryRouter>, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "游戏知识库" }));
  expect(await screen.findByRole("tab", { name: "游戏管理" }, { timeout: 10000 })).toBeVisible();
  expect(screen.getByRole("tab", { name: "价值管理" })).toBeVisible();
  expect(api.get).not.toHaveBeenCalledWith("/ai-training/finder", expect.anything());
  await ui.click(screen.getByRole("tab", { name: "AI 配置" }));
  await ui.click(await screen.findByRole("tab", { name: "专项训练" }, { timeout: 10000 }));
  for (const name of ["找号", "作图", "描述", "获客"]) {
    await ui.click(screen.getByRole("tab", { name: name + "训练" }));
    expect(await screen.findByRole("heading", { name: new RegExp(name + "专项样本") })).toBeVisible();
    if (name === "作图" || name === "描述") {
      await ui.click(screen.getByRole("tab", { name: name === "作图" ? "样图学习库" : "描述学习库" }));
      expect(screen.getByRole("link", { name: /学习库/ })).toHaveAttribute("href",
        "/workbench/artwork/" + (name === "描述" ? "describe/" : "") + "samples");
    }
  }
});

it("游戏知识库和人员与团队回访保留只读行，刷新完成后展示新记录", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const pending = new Map<string, () => void>();
  let refreshing = false;
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === "/business-dictionary") return { data: { overrides: {}, revision: "v1" } } as never;
    if (path !== "/game-types" && path !== "/users") return { data: [] } as never;
    if (refreshing) await new Promise<void>(resolve => pending.set(path, resolve));
    const prefix = refreshing ? "更新后" : "初始";
    return { data: [path === "/game-types"
      ? { id: 1, name: prefix + "游戏", is_active: true }
      : { id: 2, username: "tester", display_name: prefix + "人员", role: "VIEWER", is_active: true }] } as never;
  });
  renderLight(<MemoryRouter><SettingsPage /></MemoryRouter>, { user: "admin" });
  const visit = (name: string) => ui.click(screen.getByRole("tab", { name }));
  const pages = [["游戏知识库", "游戏", "/game-types"], ["人员与团队", "人员", "/users"]];
  for (const [tab, label] of pages) {
    await visit(tab);
    await screen.findByText("初始" + label, {}, { timeout: 10000 });
  }
  refreshing = true;
  for (const [tab, label, path] of pages) {
    await visit(tab);
    await waitFor(() => expect(pending.has(path)).toBe(true));
    expect(screen.getByText("初始" + label).closest("[inert]")).not.toBeNull();
    await act(async () => { pending.get(path)!(); });
    expect(await screen.findByText("更新后" + label)).toBeVisible();
  }
});
