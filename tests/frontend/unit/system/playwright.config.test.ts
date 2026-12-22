import { afterEach, describe, expect, it, vi } from "vitest";

const originalArgv = [...process.argv];
afterEach(() => {
  process.argv = [...originalArgv];
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("E2E 报告配置", () => {
  it.each([true, false])("只列出用例=%s 时选择正确的报告输出", async (listOnly) => {
    vi.stubEnv("HEIJIN_EPHEMERAL_E2E", "1");
    process.argv = ["node", "playwright", "test", ...(listOnly ? ["--list"] : [])];
    vi.resetModules();
    const { default: config } = await import("../../../../frontend/playwright.config");
    const reporters = config.reporter;
    if (!Array.isArray(reporters)) throw new Error("报告配置不是列表");
    expect(reporters.some(([name]) => name === "json")).toBe(!listOnly);
    expect(reporters.some(([name]) => name === "list")).toBe(true);
  });
});

describe("Mock 浏览器隔离与构建复用", () => {
  it("空闲时最多双进程，高负载或低内存保持串行，正式配置仍要求隔离库", async () => {
    const { mockWorkers, default: config } = await import("../../../../frontend/playwright.mock.config");
    expect(mockWorkers(8, 2, 2 ** 31)).toBe(2);
    expect(mockWorkers(8, 20, 2 ** 31)).toBe(1);
    expect(mockWorkers(8, 2, 2 ** 28)).toBe(1);
    expect(mockWorkers(2, 1, 2 ** 31)).toBe(1);
    expect(config.projects?.[0].grep).toEqual(/@mock-ui\b/);
    expect(config.webServer).toMatchObject({ reuseExistingServer: false });
    vi.stubEnv("HEIJIN_EPHEMERAL_E2E", "");
    await expect(import("../../../../frontend/playwright.config")).rejects.toThrow("隔离临时库");
  });

  it("源码变化、环境变化和构建损坏均使缓存失效", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { digest, validBuild } = await import("../../../../frontend/scripts/testing/mock-build.mjs");
    const dir = mkdtempSync(join(tmpdir(), "heijin-mock-cache-"));
    try {
      const key = digest(dir, ["source"]);
      expect(validBuild(dir, key)).toBe(false);
      mkdirSync(join(dir, "site"));
      writeFileSync(join(dir, "site/index.html"), "first");
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ key, output: digest(dir, ["site"]) }));
      expect(validBuild(dir, key)).toBe(true);
      expect(validBuild(dir, digest(dir, ["source"], { version: "new" }))).toBe(false);
      writeFileSync(join(dir, "source"), "input");
      expect(validBuild(dir, digest(dir, ["source"]))).toBe(false);
      writeFileSync(join(dir, "site/index.html"), "other");
      expect(validBuild(dir, key)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
