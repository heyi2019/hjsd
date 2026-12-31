import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "@/settings/appearance/AppearancePanel";
import { renderApp } from "@fixtures/shared/render";
import { GLASS_DEFAULT, GLASS_MAX, GLASS_MIN } from "@/shared/state/glass";
import { brandingApi, DEFAULT_BRANDING, logoUrl, type Branding } from "@/shared/api/branding.api";
import { announceBranding } from "@/shared/state/branding";
import * as client from "@/shared/api/client";

vi.mock("@/shared/api/branding.api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/shared/api/branding.api")>(),
  brandingApi: { read: vi.fn(), save: vi.fn() },
}));
vi.mock("@/shared/state/branding", () => ({ announceBranding: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(brandingApi.read).mockResolvedValue(DEFAULT_BRANDING);
});

describe("AppearancePanel：系统名称与 Logo", () => {
  const custom = { name: "星河工作台", logo: "b".repeat(64) };
  const save = () => screen.getByRole("button", { name: "保存设置" });
  const selectFile = (file: File) => fireEvent.change(screen.getByLabelText("选择 Logo 图片"), { target: { files: [file] } });

  it("可管理背景的普通员工只能调整个人外观，不加载系统标识编辑器", async () => {
    const profile = vi.spyOn(client, "currentUser").mockResolvedValue({
      id: 13, role: "EMPLOYEE", username: "employee", display_name: "员工", permissions: ["schedule.manage"],
    });
    try {
      await act(async () => { renderApp(<AppearancePanel />, { user: "employee", syncDevUser: true }); });
      expect(profile).toHaveBeenCalled();
      expect(screen.getByRole("radiogroup", { name: "界面主题" })).toBeVisible();
      expect(screen.queryByRole("heading", { name: "系统名称与 Logo" })).toBeNull();
      expect(brandingApi.read).not.toHaveBeenCalled();
    } finally { profile.mockRestore(); }
  });

  it("管理员本地预览改名和选图，取消不上传，保存防重并同步系统标识", async () => {
    let finish!: (value: Branding) => void;
    vi.mocked(brandingApi.save).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderApp(<AppearancePanel />, { user: "admin" });
    const name = await screen.findByRole("textbox", { name: "系统名称" });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const file = new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], "logo.png", { type: "image/png" });
    fireEvent.change(name, { target: { value: custom.name } });
    expect(screen.getByText("星")).toBeVisible();
    expect(screen.getByText("全系统生效")).toBeVisible();
    expect(screen.getAllByText("仅当前浏览器")).toHaveLength(2);
    for (const scene of ["侧边栏", "手机顶栏", "登录页"]) {
      fireEvent.click(screen.getByText(scene));
      expect(screen.getByText(custom.name)).toBeVisible();
    }
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    const back = document.createElement("button");
    back.className = "h5-drilldown-page__back";
    const navigate = vi.fn();
    back.onclick = navigate;
    document.body.append(back);
    try {
      fireEvent.click(back);
      expect(navigate).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
      expect(name).toHaveValue(custom.name);
    } finally { back.remove(); }
    selectFile(file);
    expect(await screen.findByAltText("Logo 预览")).toHaveAttribute("src", "data:image/png;base64," + png);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(name).toHaveValue(DEFAULT_BRANDING.name);
    expect(screen.queryByAltText("Logo 预览")).toBeNull();
    expect(brandingApi.save).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "  " + custom.name + " " } });
    selectFile(file);
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    fireEvent.click(save());
    expect(brandingApi.save).toHaveBeenCalledTimes(1);
    expect(brandingApi.save).toHaveBeenCalledWith(custom.name, DEFAULT_BRANDING, png);
    expect(announceBranding).not.toHaveBeenCalled();
    await act(async () => { finish(custom); });
    expect(announceBranding).toHaveBeenCalledWith(custom);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    expect(screen.getByAltText("Logo 预览")).toHaveAttribute("src", logoUrl(custom.logo));
    expect(save()).toBeDisabled();
  });

  it("名称和图片独立保存，恢复默认时同时清除自定义图片与名称", async () => {
    const renamed = { ...custom, name: "星河系统" };
    vi.mocked(brandingApi.read).mockResolvedValue(custom);
    vi.mocked(brandingApi.save).mockResolvedValueOnce(renamed).mockResolvedValueOnce(DEFAULT_BRANDING);
    renderApp(<AppearancePanel />, { user: "admin" });
    const name = await screen.findByRole("textbox", { name: "系统名称" });
    fireEvent.change(name, { target: { value: renamed.name } });
    fireEvent.click(save());
    await waitFor(() => expect(announceBranding).toHaveBeenCalledWith(renamed));
    expect(brandingApi.save).toHaveBeenCalledWith(renamed.name, custom, undefined);
    fireEvent.click(screen.getByRole("button", { name: "使用文字图标" }));
    expect(screen.queryByAltText("Logo 预览")).toBeNull();
    expect(name).toHaveValue(renamed.name);
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(name).toHaveValue(DEFAULT_BRANDING.name);
    fireEvent.click(save());
    await waitFor(() => expect(announceBranding).toHaveBeenLastCalledWith(DEFAULT_BRANDING));
    expect(brandingApi.save).toHaveBeenLastCalledWith(DEFAULT_BRANDING.name, renamed, null);
  });

  it("空名称和非法选图提示校验，保存冲突时阻止覆盖并支持重新加载", async () => {
    vi.mocked(brandingApi.save).mockRejectedValueOnce({ isAxiosError: true, response: {
      status: 409, data: { code: "VERSION_CONFLICT", message: "系统标识已更新，请刷新后重试" },
    } });
    renderApp(<AppearancePanel />, { user: "admin" });
    const name = await screen.findByRole("textbox", { name: "系统名称" });
    for (const value of ["   ", "长".repeat(33), "测试\u202e名称"]) {
      fireEvent.change(name, { target: { value } });
      expect(save()).toBeDisabled();
    }
    fireEvent.change(name, { target: { value: "测试名称" } });
    selectFile(new File(["test"], "logo.svg", { type: "image/svg+xml" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("JPG");
    selectFile(new File(["broken"], "broken.png", { type: "image/png" }));
    fireEvent.error(await screen.findByAltText("Logo 预览"));
    expect(screen.getByRole("alert")).toHaveTextContent("图片无法预览");
    expect(save()).toBeDisabled();
    expect(brandingApi.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.change(name, { target: { value: "测试名称" } });
    fireEvent.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("系统标识已更新");
    expect(save()).toBeDisabled();
    expect(name).toHaveValue("测试名称");
    expect(announceBranding).not.toHaveBeenCalled();
    vi.mocked(brandingApi.read).mockResolvedValue(custom);
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByDisplayValue(custom.name)).toBeEnabled();
    expect(save()).toBeDisabled();
  });
});

describe("AppearancePanel：玻璃材质透明度滑桿", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("拖动滑桿调用 setAlpha 并写回 localStorage", () => {
    renderApp(<AppearancePanel />);
    const slider = screen.getByRole("slider", { name: "玻璃材质透明度" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "100");
    expect(slider).toHaveAttribute("aria-valuenow", "50");
    // rc-slider 的 onKeyDown 走 e.which/keyCode（Home=36），jsdom 的 fireEvent 默认不填，需显式补。
    fireEvent.keyDown(slider, { key: "Home", keyCode: 36, which: 36 });
    expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MIN));
    expect(screen.getByLabelText("当前透明度")).toHaveTextContent("20%");
    fireEvent.click(screen.getByRole("button", { name: "恢复默认透明度" }));
    expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_DEFAULT));
  });

  it("手机外观保留四个主题单选，切换后仍可对照玻璃样本和调整透明度", () => {
    const media = window.matchMedia("");
    const mock = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    try {
      renderApp(<AppearancePanel />);
      expect(screen.getAllByRole("radio")).toHaveLength(4);
      fireEvent.click(screen.getByRole("radio", { name: "科技黑" }));
      expect(screen.getByRole("radio", { name: "科技黑" })).toBeChecked();
      expect(screen.getByRole("img", { name: "清透、默认和厚实三种玻璃效果对比" })).toBeVisible();
      const slider = screen.getByRole("slider", { name: "玻璃材质透明度" });
      expect(slider).toHaveAttribute("aria-valuenow", "50");
      expect(slider).toHaveAttribute("aria-valuetext", "100%");
      fireEvent.keyDown(slider, { key: "ArrowLeft", keyCode: 37, which: 37 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe("0.9");
      expect(screen.getByRole("img", { name: "清透、当前和厚实三种玻璃效果对比" })).toBeVisible();
      fireEvent.keyDown(slider, { key: "ArrowRight", keyCode: 39, which: 39 });
      fireEvent.keyDown(slider, { key: "ArrowRight", keyCode: 39, which: 39 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe("1.1");
      fireEvent.keyDown(slider, { key: "End", keyCode: 35, which: 35 });
      expect(slider).toHaveAttribute("aria-valuetext", "160%");
      expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MAX));
      fireEvent.keyDown(slider, { key: "Home", keyCode: 36, which: 36 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MIN));
      expect(localStorage.getItem("heijin-theme-mode")).toBe("black");
    } finally { mock.mockRestore(); }
  });

  it("系统开启降低透明度时显示强制实底提示", () => {
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    renderApp(<AppearancePanel />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "恢复默认透明度" })).toBeDisabled();
    expect(screen.getByText(/强制为不透明实底/)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /玻璃效果对比/ })).not.toBeInTheDocument();
    media.mockRestore();
  });
});

describe("AppearancePanel：默认浅色主题", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("浏览器拒绝外观存储时，仍可切换主题和玻璃透明度", async () => {
    const keys = ["heijin-theme-mode", "heijin-glass-alpha"];
    const { getItem, setItem } = Storage.prototype;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (keys.includes(key)) throw new DOMException("禁止读取", "SecurityError");
      return getItem.call(this, key);
    });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (keys.includes(key)) throw new DOMException("无法保存", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    try {
      await act(async () => { renderApp(<AppearancePanel />); });
      fireEvent.click(screen.getByRole("radio", { name: "深色" }));
      expect(screen.getByRole("radio", { name: "深色" })).toBeChecked();
      fireEvent.keyDown(screen.getByRole("slider"), { key: "End", keyCode: 35, which: 35 });
      expect(screen.getByLabelText("当前透明度")).toHaveTextContent("160%");
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  it("在外观设置中切换主题并持久化选择", () => {
    renderApp(<AppearancePanel />);
    expect(screen.getByRole("radiogroup", { name: "界面主题" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "浅色" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "深色" }));
    expect(localStorage.getItem("heijin-theme-mode")).toBe("dark");

    const black = screen.getByRole("radio", { name: "科技黑" });
    fireEvent.click(black);
    expect(black).toBeChecked();
    expect(document.documentElement.dataset.darkSurface).toBe("black");
    expect(localStorage.getItem("heijin-theme-mode")).toBe("black");

    fireEvent.click(screen.getByRole("radio", { name: "浅色" }));
    expect(document.documentElement.dataset.darkSurface).toBeUndefined();
    expect(localStorage.getItem("heijin-theme-mode")).toBe("light");
  });
});

it("工作台首次品牌读取让行期间，保存会取消尚未发出的旧读取", async () => {
  const { BrandingProvider, announceBranding: saved } = await vi.importActual<typeof import("@/shared/state/branding")>("@/shared/state/branding");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const page = render(<BrandingProvider initialWait={() => wait}><div /></BrandingProvider>);
  await act(async () => { await Promise.resolve(); });
  expect(brandingApi.read).not.toHaveBeenCalled();
  act(() => saved(DEFAULT_BRANDING));
  await act(async () => { release(); });
  expect(brandingApi.read).not.toHaveBeenCalled();
  page.unmount();
});

it("品牌首次聚焦不补读，真正切回窗口只刷新一次，跨标签变更仍立即读取", async () => {
  const { BrandingProvider } = await vi.importActual<typeof import("@/shared/state/branding")>("@/shared/state/branding");
  const page = render(<BrandingProvider><div /></BrandingProvider>);
  await waitFor(() => expect(brandingApi.read).toHaveBeenCalledTimes(1));
  await act(async () => { fireEvent(window, new Event("focus")); });
  expect(brandingApi.read).toHaveBeenCalledTimes(1);
  fireEvent(window, new Event("blur"));
  await act(async () => { fireEvent(window, new Event("focus")); });
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(brandingApi.read).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent(window, new StorageEvent("storage", { key: "erp.public-branding" })); });
  expect(brandingApi.read).toHaveBeenCalledTimes(3);
  page.unmount();
});
