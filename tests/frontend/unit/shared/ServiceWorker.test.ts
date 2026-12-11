import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

it("安装包下载绕过离线缓存，普通静态资源仍使用缓存", () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const source = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");
  const self = { location: { origin: "https://erp.example.com" }, addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; } };
  const caches = { match: () => Promise.resolve(undefined), open: () => Promise.resolve({ put: () => Promise.resolve() }) };
  runInNewContext(source, { self, caches, URL, fetch: () => Promise.resolve({ status: 200, type: "basic", clone: () => ({}) }) });
  const download = vi.fn();
  handlers.fetch({ request: { method: "GET", url: "https://erp.example.com/downloads/assistant.zip", mode: "cors" }, respondWith: download });
  expect(download).not.toHaveBeenCalled();
  const staticAsset = vi.fn();
  handlers.fetch({ request: { method: "GET", url: "https://erp.example.com/assets/app.js", mode: "cors" }, respondWith: staticAsset });
  expect(staticAsset).toHaveBeenCalledOnce();
});
