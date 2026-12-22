import type { Page, TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";

// ERP_E2E_CAPTURE_UI=1 时按用例保存接口样本，供本地制作 UI mock。
export async function captureUiResponses({ page }: { page: Page }, testInfo: TestInfo) {
  if (process.env.ERP_E2E_CAPTURE_UI !== "1" || process.env.HEIJIN_EPHEMERAL_E2E !== "1") return;
  let index = 0;
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.method() !== "GET" || request.resourceType() === "document") return route.fallback();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/auth/")) return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.ok() && response.headers()["content-type"]?.includes("application/json")) {
      const name = encodeURIComponent(url.pathname.slice(5)).slice(0, 150);
      await writeFile(testInfo.outputPath(`${++index}-${name}.json`), await response.body(), { mode: 0o600 });
    }
    await route.fulfill({ response });
  });
}
