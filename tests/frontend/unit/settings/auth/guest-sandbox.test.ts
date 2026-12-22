import axios from "axios";
import { beforeAll, expect, it, vi } from "vitest";
import type { DemoOrder } from "@/shared/api/guest.api";

const sample: DemoOrder[] = [["HS0001", "王者荣耀", "星河", 120, 0, "在库"]];
const nativeFetch = vi.fn(async () => ({ ok: true, status: 200 }));
const realLocalStorage = window.localStorage;
realLocalStorage.setItem("hj.access-token", "staff-secret");

beforeAll(async () => {
  window.history.pushState({}, "", "/experience/");
  vi.stubGlobal("fetch", nativeFetch);
  const { installGuestSandbox } = await import("@/settings/auth/guest/GuestWorkspace");
  installGuestSandbox(sample);
});

it("临时存储替换员工会话存储，且不与真实 localStorage 或 sessionStorage 共享", () => {
  expect(window.localStorage).not.toBe(realLocalStorage);
  expect(window.localStorage.getItem("hj.access-token")).toBeNull();
  expect(realLocalStorage.getItem("hj.access-token")).toBe("staff-secret");
  window.localStorage.setItem("guest.temp", "1");
  expect(window.sessionStorage.getItem("guest.temp")).toBeNull();
  window.localStorage.clear();
  expect(window.localStorage.length).toBe(0);
  expect(realLocalStorage.getItem("hj.access-token")).toBe("staff-secret");
});

it("原生 fetch 禁止访问员工接口与跨站地址，仅放行邀请码预览与静态资源", async () => {
  nativeFetch.mockClear();
  await expect(fetch("/api/orders")).rejects.toThrow("游客沙箱禁止访问员工接口");
  await expect(fetch("https://8.155.132.208/api/orders")).rejects.toThrow("游客沙箱禁止跨站请求");
  expect(nativeFetch).not.toHaveBeenCalled();

  await fetch("/experience/api/guest/preview", { method: "POST" });
  await fetch("/release-info/1.0.0.json");
  expect(nativeFetch).toHaveBeenCalledTimes(2);
});

it("XMLHttpRequest 禁止打开员工接口", () => {
  const xhr = new XMLHttpRequest();
  expect(() => xhr.open("GET", "/api/orders")).toThrow("游客沙箱禁止访问员工接口");
  expect(() => xhr.open("GET", "/experience/api/guest/preview")).not.toThrow();
});

it("Axios 默认适配器走内存账本，未知请求不发真实 HTTP", async () => {
  nativeFetch.mockClear();
  const api = axios.create();
  await expect(api.get("/orders")).resolves.toMatchObject({ status: 200 });
  await expect(api.get("/unknown-employee-endpoint")).rejects.toMatchObject({ response: { status: 422 } });
  expect(nativeFetch).not.toHaveBeenCalled();
});
