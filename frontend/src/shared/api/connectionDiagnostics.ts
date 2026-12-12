import axios, { type AxiosRequestConfig } from "axios";

// 只发送固定分类。不要记录原始 URL、异常文本、请求头、参数、响应或用户标识。
const pages = new Set(["workbench", "business", "customers", "funds", "operations", "settings", "me"]);
const resources = new Set(["health", "orders", "order-form-fields", "option-sets", "customers", "workbench",
  "reports", "notifications", "cashflows", "deposits", "stocks", "installments", "auth", "users", "wechat", "pools", "transfers", "rebates"]);
const queue: string[] = [];
let sending = false;
let listening = false;
let resumedAt = 0;
let failures = 0;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("online", flush);
  window.addEventListener("erp:connection-restored", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      resumedAt = Date.now();
      flush();
    }
  });
}

// 不经业务客户端，避免上报失败触发新的诊断或重连。只在当前标签页内暂存。
function flush() {
  if (sending || !queue.length || !navigator.onLine || typeof AbortController === "undefined") return;
  sending = true;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 4000);
  void Promise.resolve().then(() => fetch("/_connection-log", {
    method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    headers: { "X-ERP-Diagnostic": queue[0] }, signal: controller.signal, keepalive: true,
  })).then(response => {
    if (response.status !== 204) throw new Error();
    queue.shift();
    failures = 0;
  }).catch(() => {
    failures++;
  }).finally(() => {
    window.clearTimeout(timeout);
    sending = false;
    if (failures >= 3) {
      failures = 0;
      return;
    }
    if (queue.length) {
      sending = true;
      window.setTimeout(() => { sending = false; flush(); }, failures ? failures * 5000 : 1000);
    }
  });
}

function device() {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "desktop";
  const browser = /MicroMessenger/.test(ua) ? "wechat" : /Edg/.test(ua) ? "edge" :
    /Chrome|CriOS/.test(ua) ? "chrome" : /Firefox|FxiOS/.test(ua) ? "firefox" : /Safari/.test(ua) ? "safari" : "other";
  return os + " " + browser;
}

function diagnosticResource(path: string) {
  if (path === "/option-sets/BUSINESS_PERIOD") return "business-period";
  const [, resource, id, action] = path.split("/");
  if (!resources.has(resource)) return "other";
  let label = resource;
  if (/^\d+$/.test(id)) {
    if (resource === "orders" && action === "cashflows") label = "order-cashflows";
    if (resource === "deposits" && (action === "returns" || action === "losses")) label = "deposit-" + action;
  }
  return path.endsWith("/confirmation") ? label + "-confirmation" : label;
}

export function startConnectionTrace(config: AxiosRequestConfig) {
  if (!import.meta.env.PROD) return;
  listen();
  const started = Date.now();
  const page = location.hash.split(/[/?#]/)[2];
  const path = config.url?.split("?")[0] ?? "";
  const api = diagnosticResource(path);
  const method = config.method?.toUpperCase() ?? "GET";
  const state = document.visibilityState === "hidden" ? "hidden" : started - resumedAt < 10000 ? "resumed" : "visible";
  return (error: unknown, retries: number, outcome: boolean | "confirmed" | "unconfirmed") => {
    if (!axios.isAxiosError(error) || axios.isCancel(error) || queue.length >= 20) return;
    const code = error.code;
    const status = error.response?.status;
    const reason = status && status >= 500 ? String(status) : code === "ERR_NETWORK" ? "network" :
      code === "ECONNABORTED" || code === "ETIMEDOUT" ? "timeout" : null;
    if (!reason || !/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) return;
    queue.push([started, Math.min(999999, Math.max(0, Date.now() - started)), pages.has(page) ? page : "other",
      method, api, reason, retries, typeof outcome === "string" ? outcome : outcome ? "recovered" : "failed", state, device()].join(" "));
    flush();
  };
}
