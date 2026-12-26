import { describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

it("快速层的纯脚本测试运行在 Node 环境", () => {
  expect(typeof document).toBe("undefined");
});

describe("开发服务器 API 转发", () => {
  it("将同源 /api 请求转给本机后端", async () => {
    const { default: config } = await import("../../../../frontend/vite.config");
    if (typeof config !== "function") throw new Error("缺少 Vite 配置工厂");
    const root = mkdtempSync(path.join(tmpdir(), "proxy-env-"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      const check = async (port: string) => {
        const resolved = await config({ command: "serve", mode: "development" });
        for (const proxy of [resolved.server?.proxy, resolved.preview?.proxy]) {
          expect(proxy?.["/api"]).toMatchObject({ target: "http://127.0.0.1:" + port, changeOrigin: true });
        }
      };
      vi.stubEnv("VITE_BACKEND_PORT", undefined);
      vi.stubEnv("ERP_E2E_BACKEND_PORT", undefined);
      await check("8123");
      writeFileSync(path.join(root, ".env"), "ERP_E2E_BACKEND_PORT=9123\n");
      await check("9123");
      appendFileSync(path.join(root, ".env"), "VITE_BACKEND_PORT=9124\n");
      await check("9124");
      vi.stubEnv("ERP_E2E_BACKEND_PORT", "9125");
      await check("9125");
      vi.stubEnv("VITE_BACKEND_PORT", "9126");
      await check("9126");
    } finally {
      cwd.mockRestore();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
