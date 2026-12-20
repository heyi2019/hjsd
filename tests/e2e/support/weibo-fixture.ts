// 旧页面脚本仍需 chrome API。仅在拦截所有站点请求的测试上下文组装，生产环境由 ERP 提供这些接口。
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "@playwright/test";

export function registerWeiboFixture() {
  let folder: string;
  test.beforeAll(() => {
    folder = mkdtempSync(path.join(tmpdir(), "yyx-weibo-e2e-"));
    cpSync(path.resolve(__dirname, "../../../desktop/workbench/weibo_publisher"), folder, { recursive: true });
    cpSync(path.join(__dirname, "weibo-fixture"), folder, { recursive: true });
  });
  test.afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });
  return () => folder;
}
