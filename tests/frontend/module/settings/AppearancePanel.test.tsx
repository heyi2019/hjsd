import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "@/app/AppearancePanel";
import { renderApp } from "@fixtures/shared/render";
import { GLASS_DEFAULT, GLASS_MAX, GLASS_MIN } from "@/shared/state/glass";

describe("AppearancePanel：玻璃材质透明度滑桿", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("拖动滑桿调用 setAlpha 并写回 localStorage", () => {
    renderApp(<AppearancePanel />);
    const slider = screen.getByRole("slider", { name: "玻璃材质透明度" });
    expect(slider).toHaveAttribute("aria-valuemin", String(GLASS_MIN));
    expect(slider).toHaveAttribute("aria-valuemax", String(GLASS_MAX));
    expect(slider).toHaveAttribute("aria-valuenow", String(GLASS_DEFAULT));
    // rc-slider 的 onKeyDown 走 e.which/keyCode（Home=36），jsdom 的 fireEvent 默认不填，需显式补。
    fireEvent.keyDown(slider, { key: "Home", keyCode: 36, which: 36 });
    expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MIN));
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
      expect(slider).toHaveAttribute("aria-valuetext", String(GLASS_DEFAULT));
      fireEvent.keyDown(slider, { key: "ArrowLeft", keyCode: 37, which: 37 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe("0.9");
      fireEvent.keyDown(slider, { key: "ArrowRight", keyCode: 39, which: 39 });
      fireEvent.keyDown(slider, { key: "ArrowRight", keyCode: 39, which: 39 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe("1.1");
      fireEvent.keyDown(slider, { key: "End", keyCode: 35, which: 35 });
      expect(slider).toHaveAttribute("aria-valuetext", String(GLASS_MAX));
      expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MAX));
      fireEvent.keyDown(slider, { key: "Home", keyCode: 36, which: 36 });
      expect(localStorage.getItem("heijin-glass-alpha")).toBe(String(GLASS_MIN));
      expect(localStorage.getItem("heijin-theme-mode")).toBe("black");
    } finally { mock.mockRestore(); }
  });

  it("系统开启降低透明度时显示强制实底提示", () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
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
    expect(screen.getByText(/强制为不透明实底/)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /玻璃效果对比/ })).not.toBeInTheDocument();
  });
});

describe("AppearancePanel：默认浅色主题", () => {
  beforeEach(() => {
    localStorage.clear();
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
