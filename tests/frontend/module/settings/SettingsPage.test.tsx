import { act, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { renderLight } from "@fixtures/render";
import { SettingsPage } from "@/settings/SettingsPage";
import { BUSINESS_DICTIONARY_ENTRIES } from "@/settings/business_dictionary/businessDictionaryData";
import { api } from "@/shared/api/client";

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), put: vi.fn() },
}));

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

it.each(["admin", "operator", "finance", "auditor", "viewer", "employee"])("%s 角色的手机和电脑设置入口权限一致", async (user) => {
  const base = window.matchMedia("");
  const matchMedia = vi.spyOn(window, "matchMedia");
  const setMobile = (mobile: boolean) => matchMedia.mockImplementation((query) => ({
    ...base, media: query, matches: mobile && (query.includes("max-width: 640px") || query.includes("max-width: 960px")),
  }));
  setMobile(true);
  const mobile = renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user });
  const mobileItems = within(screen.getByRole("navigation", { name: "设置项目" })).getAllByRole("link").map((item) => item.textContent);
  mobile.unmount();
  setMobile(false);
  const desktop = renderLight(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /></MemoryRouter>, { user });
  const desktopItems = screen.getAllByRole("tab").map((item) => item.textContent);
  expect(mobileItems).toEqual(desktopItems);
  expect(mobileItems.includes("人员与团队")).toBe(user === "admin");
  expect(mobileItems.includes("角色与权限")).toBe(user === "admin");
  expect(mobileItems.includes("审计记录")).toBe(["admin", "finance", "auditor"].includes(user));
  expect(mobileItems.includes("订单导入")).toBe(["admin", "operator", "employee"].includes(user));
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
    expect(await screen.findByRole("button", { name: "新建角色" })).toBeInTheDocument();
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
  await act(async () => fail(new Error("读取失败")));
  expect(await screen.findByText(/业务字典加载失败/)).toBeInTheDocument();
  expect(screen.queryByText("本方承担资金、库存和利润。")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
  vi.mocked(api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary"
    ? { overrides: { "business_mode.self": "已保存的自营说明" }, revision: "v2" } : [] }) as never);
  await ui.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("已保存的自营说明")).toBeInTheDocument();
});

it("业务字典按账号流转、资金动作和账务动作三层结构渲染", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());

  // 三层分组结构渲染（结构断言，不锁具体文案）
  expect(document.querySelectorAll(".business-dictionary__group").length).toBeGreaterThanOrEqual(3);
  // 动作行数量健康，防止整段误删
  expect(document.querySelectorAll(".business-dictionary__action-line").length).toBeGreaterThan(10);
});

it("业务字典说明实际退款，不再提供冲销操作说明", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  expect(screen.queryByText("业务事实冲销")).not.toBeInTheDocument();
  expect(screen.getByText(/实际退回的资金按退款登记/)).toBeInTheDocument();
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
  vi.mocked(api.put).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v2" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const initial = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.clear(initial);
  await ui.type(initial, "自营新说明");
  await ui.click(screen.getByRole("tab", { name: "返点规则" }));
  const rebate = screen.getByLabelText("返点规则 · 买号返点");
  await ui.clear(rebate);
  await ui.type(rebate, "返点新说明");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith("/business-dictionary", expect.objectContaining({ overrides: expect.objectContaining({ "business_mode.self": "自营新说明", "rebate.buy": "返点新说明" }) })));
});

it("业务字典保存期间锁定说明输入", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  vi.mocked(api.put).mockReturnValueOnce(new Promise(() => {}));
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  const field = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  expect(field).toBeDisabled();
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

it("业务字典每个说明均有唯一稳定标识", () => {
  const entries = BUSINESS_DICTIONARY_ENTRIES;
  expect(entries).toHaveLength(59);
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);

});

it("业务字典页面展示全部说明", async () => {
  const { container } = renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  for (const entry of BUSINESS_DICTIONARY_ENTRIES) {
    expect(container.textContent).toContain(entry.defaultText);
  }
});

it("业务字典在分润规则下方展示取消模型", async () => {
  renderLight(<SettingsPage />, { user: "admin" });

  const profitRule = await screen.findByText("分润规则");
  const cancellationModel = screen.getByText("取消模型");
  expect(profitRule.compareDocumentPosition(cancellationModel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("回收/提号未售出")).toBeInTheDocument();
  expect(screen.getByText("已售出")).toBeInTheDocument();
});

it("业务字典展示账号入库规则：未售出禁止重复，已售出允许回流复购", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());

  expect(screen.getByText("入库规则")).toBeInTheDocument();
  expect(screen.getByText(/只要历史账号仍未售出，就禁止重复入库/)).toBeInTheDocument();
  expect(screen.getByText(/历史账号已售出后，重复建单视为账号回流/)).toBeInTheDocument();
  expect(
    screen.getByText("取消模型").compareDocumentPosition(screen.getByText("入库规则")) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
