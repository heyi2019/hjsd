import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "@/app/AppProviders";
import { LoginAside } from "@/settings/auth/LoginAside";
import { TopbarBrand } from "@/shared/ui/TopbarBrand";
import { API_BASE } from "@/shared/api/client";
import { announceBranding } from "@/shared/state/branding";

const digest = "b".repeat(64);
const custom = { name: "星河业务系统", logo: digest };
const fetchConfig = vi.fn<typeof fetch>();
const showBrand = () => render(<AppProviders><LoginAside scene /><TopbarBrand /></AppProviders>);

beforeEach(() => {
  localStorage.clear();
  document.title = "宜游轩 ERP";
  document.head.insertAdjacentHTML("beforeend", '<link rel="icon" href="/android-icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.json">');
  vi.stubGlobal("fetch", fetchConfig.mockReset());
});
afterEach(() => {
  document.head.querySelectorAll("link").forEach(link => link.remove());
  vi.unstubAllGlobals();
});

describe("系统名称与 Logo", () => {
  it("保存后拒绝迟到的旧配置，刷新等待接口时仍显示已保存的名称", async () => {
    let finish!: (response: Response) => void;
    fetchConfig.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("offline"));
    const first = showBrand();
    await act(async () => {});
    act(() => announceBranding(custom));
    await act(async () => finish(Response.json({ name: "旧系统", logo: null })));
    expect(document.title).toBe("星河业务系统");
    first.unmount();
    const second = showBrand();
    await act(async () => {});
    expect(second.container.querySelector(".login-aside__brand")).toHaveTextContent("星河业务系统");
    act(() => announceBranding({ name: "宜游轩 ERP", logo: null }));
    expect(second.container.querySelector(".topbar__brand")).toHaveTextContent("宜游轩");
    expect(document.querySelector('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.json");
    expect(document.querySelector('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/apple-touch-icon.png");
  });

  it("登录前无凭据读取同一套标识，登录页、手机顶栏、标题和桌面图标保持一致", async () => {
    fetchConfig.mockResolvedValueOnce(Response.json(custom));
    const { container } = showBrand();
    await waitFor(() => expect(document.title).toBe("星河业务系统"));
    expect(fetchConfig).toHaveBeenCalledWith(API_BASE + "/settings/branding",
      expect.objectContaining({ credentials: "omit", cache: "no-store" }));
    const url = API_BASE + "/settings/branding/logo/" + digest;
    expect(container.querySelector(".login-aside__brand")).toHaveTextContent(/^星河业务系统$/);
    expect(container.querySelector(".topbar__brand")).toHaveTextContent(/^星河业务系统$/);
    expect(container.querySelectorAll("img[src='" + url + "']")).toHaveLength(2);
    for (const rel of ["icon", "apple-touch-icon"]) {
      expect(document.querySelector('link[rel="' + rel + '"]')).toHaveAttribute("href", url);
    }
    expect(document.querySelector('link[rel="manifest"]')).toHaveAttribute("href", API_BASE + "/settings/branding/manifest.webmanifest");
    fireEvent.error(container.querySelector(".login-aside img")!);
    expect(container.querySelector(".login-brand-mark")).toHaveTextContent("星");
  });

  it("异常配置不加载外部地址，回到前台后刷新名称并用首字作图标", async () => {
    fetchConfig.mockResolvedValueOnce(Response.json({ name: "无效", logo: "https://invalid.example" }))
      .mockResolvedValueOnce(Response.json({ name: "新工作台", logo: null }));
    const { container } = showBrand();
    await act(async () => {});
    expect(container.querySelector(".login-brand-mark")).toHaveTextContent("宜");
    expect(container.querySelector("img")).toBeNull();
    fireEvent.focus(window);
    expect(fetchConfig).toHaveBeenCalledTimes(1);
    fireEvent.blur(window);
    fireEvent.focus(window);
    await waitFor(() => expect(document.title).toBe("新工作台"));
    expect(container.querySelector(".app-brand__mark")).toHaveTextContent("新");
    expect(container.querySelector(".login-aside__brand")).toHaveTextContent(/^新工作台$/);
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toMatch(/^data:image/);
  });
});
