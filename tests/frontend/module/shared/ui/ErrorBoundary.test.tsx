import { lazyForm } from "@/shared/ui/LazyForm";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isModuleLoadError, loadPageModule } from "@/shared/reload/moduleRecovery";
import { ErrorBoundary } from "@/shared/ui/ErrorBoundary";

function Boom({ msg }: { msg: string }): never {
  throw new Error(msg);
}

describe("ErrorBoundary 页面级错误边界", () => {
  let errSpy: ReturnType<typeof vi.spyOn>;
  let shouldThrow = true;

  function ToggleBoom({ msg }: { msg: string }) {
    if (shouldThrow) throw new Error(msg);
    return <span>已恢复内容</span>;
  }

  beforeEach(() => {
    shouldThrow = true;
    errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    errSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("正常渲染 children，不显示降级 UI", () => {
    render(
      <ErrorBoundary name="test">
        <span>健康内容</span>
      </ErrorBoundary>
    );
    expect(screen.getByText("健康内容")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("子组件抛错时显示降级 UI 并调用 componentDidCatch 记录日志 (DEV)", () => {
    vi.stubEnv("DEV", true);
    render(
      <ErrorBoundary name="leads">
        <Boom msg="boom-leads" />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("页面渲染出错")).toBeInTheDocument();
    expect(screen.getByText("boom-leads")).toBeInTheDocument();
    const hit = errSpy.mock.calls.find(
      (c: unknown[]) => typeof c[0] === "string" && c[0].includes("[ErrorBoundary:leads]")
    );
    expect(hit).toBeDefined();
    expect(hit![1]).toBeInstanceOf(Error);
  });

  it("生产模式不暴露错误明细，仅显示重试提示", () => {
    vi.stubEnv("DEV", false);
    render(
      <ErrorBoundary name="leads">
        <Boom msg="secret-detail" />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("secret-detail")).toBeNull();
    expect(
      screen.getByText(/页面出现意外错误，请点「重试」恢复/)
    ).toBeInTheDocument();
  });

  it("点击重试后恢复 children 渲染", () => {
    vi.stubEnv("DEV", true);
    render(
      <ErrorBoundary name="retry">
        <ToggleBoom msg="retry-boom" />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("已恢复内容")).toBeInTheDocument();
  });
});

describe("isModuleLoadError 模块加载失败判定", () => {
  it("识别动态 import 失败的多种浏览器措辞", () => {
    expect(
      isModuleLoadError(
        new Error("Failed to fetch dynamically imported module: http://192.168.124.12:5188/src/customers/CustomersPage.tsx?t=1793645133843")
      )
    ).toBe(true);
    expect(isModuleLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isModuleLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isModuleLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
  });

  it("识别 ChunkLoadError（错误名而非 message 携带信息）", () => {
    const err = new Error("timeout of 30000ms exceeded");
    err.name = "ChunkLoadError";
    expect(isModuleLoadError(err)).toBe(true);
  });

  it("不把普通接口失败误判为模块失败", () => {
    expect(isModuleLoadError(new Error("Failed to fetch"))).toBe(false);
    expect(isModuleLoadError(new Error("Request failed with status code 500"))).toBe(false);
    expect(isModuleLoadError(new Error("加载订单失败"))).toBe(false);
  });

  it("空值返回 false", () => {
    expect(isModuleLoadError(null)).toBe(false);
    expect(isModuleLoadError(undefined)).toBe(false);
  });
});

describe("ErrorBoundary 模块加载失败不可原地重试", () => {
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    errSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  async function retriedScripts(message: string, failedScript: string, trigger?: () => void): Promise<string[]> {
    const reload = vi.fn();
    const original = window.location;
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    const fetchResource = vi.fn(async (_url: string, _options: RequestInit) => ({ arrayBuffer: async () => new ArrayBuffer(0) } as Response));
    Object.defineProperty(window.performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ name: failedScript }, ...Array.from({ length: 12 }, (_, index) => ({ name: new URL(`/assets/dependency-${index}.js`, original.href).href }))],
    });
    Object.defineProperty(window, "fetch", { configurable: true, value: fetchResource });
    Object.defineProperty(window, "location", { configurable: true, writable: true, value: { href: original.href, reload } });
    try {
      trigger?.();
      render(<ErrorBoundary><Boom msg={message} /></ErrorBoundary>);
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      return fetchResource.mock.calls.map(([url]) => url);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
    }
  }

  it("依赖较多时优先刷新 Safari MIME 错误指向的脚本", async () => {
    const failedScript = new URL("/assets/FinancePage-stale.js", window.location.href).href;
    const requests = await retriedScripts(`'text/html' is not a valid JavaScript MIME type for module script '${failedScript}'.`, failedScript);
    expect(requests).toContain(failedScript);
  });

  it("依赖较多时优先刷新预加载失败的同源脚本", async () => {
    const failedScript = new URL("/assets/OrdersPage-stale.js", window.location.href).href;
    const preload = document.createElement("link");
    preload.rel = "modulepreload";
    preload.href = failedScript;
    const otherOrigin = document.createElement("link");
    otherOrigin.rel = "modulepreload";
    otherOrigin.href = "https://other.example/assets/foreign.js";
    document.head.append(preload, otherOrigin);
    try {
      const requests = await retriedScripts("Importing a module script failed.", failedScript, () => {
        fireEvent.error(preload);
        fireEvent.error(otherOrigin);
      });
      expect(requests).toContain(failedScript);
      expect(requests).not.toContain(otherOrigin.href);
    } finally {
      preload.remove();
      otherOrigin.remove();
    }
  });

  it("旧版 Safari 错误没有地址时刷新最近一批预加载脚本", async () => {
    const failedScript = new URL("/assets/CustomersPage-stale.js", window.location.href).href;
    const dependencies = Array.from({ length: 50 }, (_, index) => new URL(`/assets/dependency-${index}.js`, window.location.href).href);
    const links = [...dependencies.slice(0, 12), failedScript, ...dependencies.slice(12)].map((url) => {
      const link = document.createElement("link");
      link.rel = "modulepreload";
      link.href = url;
      return link;
    });
    document.head.append(...links);
    await Promise.resolve();
    try {
      const requests = await retriedScripts("'text/html' is not a valid JavaScript MIME type.", failedScript);
      expect(requests).toContain(failedScript);
      expect(requests.length).toBeLessThanOrEqual(32);
    } finally {
      links.forEach((link) => link.remove());
    }
  });

  it("Safari 把旧版脚本返回的 HTML 判为无效 MIME 时，提供有效的重新加载", async () => {
    vi.stubEnv("DEV", false);
    const reload = vi.fn();
    const original = window.location;
    const scriptUrl = new URL("/assets/CreateBusinessModal-stale.js", original.href).href;
    const otherOrigin = "https://other.example/assets/other.js";
    const preload = document.createElement("link");
    preload.rel = "modulepreload";
    preload.href = scriptUrl;
    document.head.append(preload);
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    let finishFetch: () => void = () => undefined;
    const fetchResource = vi.fn(() => new Promise<Response>((resolve) => {
      finishFetch = () => resolve({ arrayBuffer: async () => new ArrayBuffer(0) } as Response);
    }));
    Object.defineProperty(window.performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ name: otherOrigin }],
    });
    Object.defineProperty(window, "fetch", { configurable: true, value: fetchResource });
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { href: original.href, reload },
    });
    try {
      render(
        <ErrorBoundary name="workbench">
          <Boom msg="'text/html' is not a valid JavaScript MIME type." />
        </ErrorBoundary>
      );
      expect(screen.getByText(/页面资源已更新或加载中断/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      expect(fetchResource).toHaveBeenCalledTimes(1);
      expect(fetchResource).toHaveBeenCalledWith(scriptUrl, { cache: "reload" });
      expect(reload).not.toHaveBeenCalled();
      finishFetch();
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    } finally {
      preload.remove();
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
    }
  });

  it("Safari 无法读取性能记录时仍能刷新预加载脚本", async () => {
    const reload = vi.fn();
    const original = window.location;
    const scriptUrl = new URL("/assets/CreateBusinessModal-stale.js", original.href).href;
    const preload = document.createElement("link");
    preload.rel = "modulepreload";
    preload.href = scriptUrl;
    document.head.append(preload);
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    const fetchResource = vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) } as Response));
    Object.defineProperty(window.performance, "getEntriesByType", { configurable: true, value: () => { throw new Error("unavailable"); } });
    Object.defineProperty(window, "fetch", { configurable: true, value: fetchResource });
    Object.defineProperty(window, "location", { configurable: true, writable: true, value: { href: original.href, reload } });
    try {
      render(<ErrorBoundary><Boom msg="'text/html' is not a valid JavaScript MIME type." /></ErrorBoundary>);
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      expect(fetchResource).toHaveBeenCalledWith(scriptUrl, { cache: "reload" });
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    } finally {
      preload.remove();
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
    }
  });

  it("脚本更新请求超时后仍会重新加载", async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const original = window.location;
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    Object.defineProperty(window.performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ name: new URL("/assets/stale.js", original.href).href }],
    });
    Object.defineProperty(window, "fetch", { configurable: true, value: () => new Promise(() => undefined) });
    Object.defineProperty(window, "location", { configurable: true, writable: true, value: { href: original.href, reload } });
    try {
      render(<ErrorBoundary><Boom msg="'text/html' is not a valid JavaScript MIME type." /></ErrorBoundary>);
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      expect(screen.getByRole("button", { name: "正在重新加载…" })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
      vi.useRealTimers();
    }
  });

  it("更新脚本期间切换页面不会刷新新页面", async () => {
    const reload = vi.fn();
    const original = window.location;
    const location = { href: original.href, reload };
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    let finishFetch: () => void = () => undefined;
    Object.defineProperty(window.performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ name: new URL("/assets/stale.js", original.href).href }],
    });
    Object.defineProperty(window, "fetch", { configurable: true, value: () => new Promise<Response>((resolve) => {
      finishFetch = () => resolve({ arrayBuffer: async () => new ArrayBuffer(0) } as Response);
    }) });
    Object.defineProperty(window, "location", { configurable: true, writable: true, value: location });
    try {
      render(<ErrorBoundary><Boom msg="'text/html' is not a valid JavaScript MIME type." /></ErrorBoundary>);
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      location.href = `${original.href}#/business`;
      finishFetch();
      await waitFor(() => expect(screen.getByRole("button", { name: "重新加载" })).toBeEnabled());
      expect(reload).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
    }
  });

  it("模块失败时按钮变「重新加载」，点击触发整页重载而非重置 state", async () => {
    vi.stubEnv("DEV", true);
    const reload = vi.fn();
    const original = window.location;
    const scriptUrl = new URL("/assets/CustomersPage-stale.js", original.href).href;
    const originalEntries = Object.getOwnPropertyDescriptor(window.performance, "getEntriesByType");
    const originalFetch = Object.getOwnPropertyDescriptor(window, "fetch");
    const fetchResource = vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) } as Response));
    Object.defineProperty(window.performance, "getEntriesByType", { configurable: true, value: () => [{ name: scriptUrl }] });
    Object.defineProperty(window, "fetch", { configurable: true, value: fetchResource });
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { href: original.href, reload },
    });
    try {
      render(
        <ErrorBoundary name="customers">
          <Boom msg="Failed to fetch dynamically imported module: http://host/CustomersPage.tsx?t=1" />
        </ErrorBoundary>
      );
      // React.lazy 缓存的 rejected 是终态，界面必须给出「重新加载」而不是会空转的「重试」。
      fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
      expect(fetchResource).toHaveBeenCalledWith(scriptUrl, { cache: "reload" });
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    } finally {
      Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
      if (originalEntries) Object.defineProperty(window.performance, "getEntriesByType", originalEntries);
      else Reflect.deleteProperty(window.performance, "getEntriesByType");
      if (originalFetch) Object.defineProperty(window, "fetch", originalFetch);
      else Reflect.deleteProperty(window, "fetch");
    }
  });

  it("生产模式对模块失败只给重载提示，不暴露 chunk 地址", () => {
    vi.stubEnv("DEV", false);
    render(
      <ErrorBoundary name="customers">
        <Boom msg="Failed to fetch dynamically imported module: http://host/secret-CustomersPage.tsx?t=1" />
      </ErrorBoundary>
    );
    expect(screen.getByText(/页面资源已更新或加载中断，请点「重新加载」/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-CustomersPage\.tsx/)).toBeNull();
  });
});

it("切页断网后联网重试一次，普通请求失败不重试", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module")).mockResolvedValueOnce("page");
  const result = loadPageModule(load);
  await Promise.resolve();
  window.dispatchEvent(new Event("online"));
  await expect(result).resolves.toBe("page");
  expect(load).toHaveBeenCalledTimes(2);
  const api = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
  await expect(loadPageModule(api)).rejects.toThrow("Failed to fetch");
  expect(api).toHaveBeenCalledOnce();
});

it("表单模块连续下载失败时局部重试，保留页面草稿", async () => {
  const error = new Error("Failed to fetch dynamically imported module");
  const load = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(error)
    .mockResolvedValueOnce(() => <span>表单已打开</span>);
  const Form = lazyForm(load);
  render(<ErrorBoundary><input aria-label="草稿" /><Form onClose={vi.fn()} /></ErrorBoundary>);
  fireEvent.change(screen.getByLabelText("草稿"), { target: { value: "未保存" } });
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  fireEvent(window, new Event("online"));
  fireEvent.click(await screen.findByRole("button", { name: "重试加载" }));
  expect(await screen.findByText("表单已打开")).toBeVisible();
  expect(screen.getByLabelText("草稿")).toHaveValue("未保存");
  expect(load).toHaveBeenCalledTimes(3);
});
