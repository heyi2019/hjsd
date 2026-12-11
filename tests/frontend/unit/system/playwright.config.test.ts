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
