import { lazy } from "react";
import axios from "axios";
import type { DemoOrder } from "@/shared/api/guest.api";
import { createGuestAdapter } from "@/shared/api/guest/adapter";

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

const Shell = lazy(() => import("./GuestShell"));
let initialized = false;
export default function GuestWorkspace({ orders }: { orders: DemoOrder[] }) {
  if (!initialized) {
    for (const key of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, key, { value: temporaryStorage(), configurable: true });
    }
    // 普通客户端和 GET 缓存各自创建 Axios 实例，必须在导入它们之前安装。
    axios.defaults.adapter = createGuestAdapter(orders);
    initialized = true;
  }
  return <Shell />;
}
