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

describe("Vitest 图标按需加载", () => {
  it("保留真实图标与别名，只改写静态导入语句", async () => {
    const { directIconImports } = await import("../../../../frontend/scripts/testing/iconImportsPlugin");
    const source = `import { PlusOutlined as Add, StarFilled, HeartTwoTone } from "@ant-design/icons";
const example = 'import { OtherOutlined } from "@ant-design/icons"';`;
    const result = directIconImports(source);
    expect(result?.code).toBe(`import Add from "@ant-design/icons/es/icons/PlusOutlined";
import StarFilled from "@ant-design/icons/es/icons/StarFilled";
import HeartTwoTone from "@ant-design/icons/es/icons/HeartTwoTone";
const example = 'import { OtherOutlined } from "@ant-design/icons"';`);
    expect(result?.map.mappings).toBeTruthy();
  });

  it("混合导入、动态加载和非图标模块保留原样", async () => {
    const { directIconImports } = await import("../../../../frontend/scripts/testing/iconImportsPlugin");
    for (const code of [
      'import Icon, { PlusOutlined } from "@ant-design/icons";',
      'import { PlusOutlined, createFromIconfontCN } from "@ant-design/icons";',
      'import * as icons from "@ant-design/icons";',
      'import("@ant-design/icons");',
      'import { PlusOutlined } from "./other";',
    ]) expect(directIconImports(code)).toBeUndefined();
  });
});
