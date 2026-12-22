import { lazy } from "react";
import axios from "axios";
import type { DemoOrder } from "@/shared/api/guest.api";
import { createGuestAdapter } from "@/shared/api/guest/adapter";

const GUEST_PREVIEW_PATH = "/experience/api/guest/preview";

// 沙箱无权使用员工存储。只在独立游客文档中、加载 ERP 模块之前提供本页临时存储。
function temporaryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    removeItem: key => data.delete(key),
    setItem: (key, value) => { data.set(key, String(value)); },
  };
}

/** 仅放行游客邀请码预览与本站静态资源，封堵原生请求直连员工接口。 */
function assertGuestUrl(raw: string): void {
  const url = new URL(raw, window.location.href);
  if (url.origin !== window.location.origin) throw new Error("游客沙箱禁止跨站请求");
  if (url.pathname === GUEST_PREVIEW_PATH) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    throw new Error("游客沙箱禁止访问员工接口");
  }
}

const Shell = lazy(() => import("./GuestShell"));
let initialized = false;

/** 在导入 ERP 模块之前安装存储、Axios 与原生网络隔离；重复调用幂等。 */
export function installGuestSandbox(orders: DemoOrder[]): void {
  if (initialized) return;
  for (const key of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(window, key, { value: temporaryStorage(), configurable: true });
  }
  // 普通客户端和 GET 缓存各自创建 Axios 实例，必须在导入它们之前安装。
  axios.defaults.adapter = createGuestAdapter(orders);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assertGuestUrl(url);
    return nativeFetch(input, init);
  };
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method, url, ...rest) {
    assertGuestUrl(typeof url === "string" ? url : url.href);
    return (nativeOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  initialized = true;
}

export default function GuestWorkspace({ orders }: { orders: DemoOrder[] }) {
  installGuestSandbox(orders);
  return <Shell />;
}
