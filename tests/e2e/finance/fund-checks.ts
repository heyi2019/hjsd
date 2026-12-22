import { writeFileSync } from "node:fs";
import { expect, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";

export const base = process.env.ERP_E2E_API_BASE!;
export const admin = { "X-Dev-User": "admin" };
export const button = (root: Page | Locator, name: string | RegExp) => root.getByRole("button", { name, exact: true });

export async function tab(page: Page, name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
  const panel = page.getByRole("tabpanel", { name, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

export async function rowAction(panel: Locator, text: string, action: RegExp) {
  const row = panel.getByRole("row").filter({ hasText: text }).first();
  if (panel.page().viewportSize()!.width <= 640) {
    await expect(row).toBeVisible();
    const expand = button(row, "展开详情");
    if (await expand.count()) await expand.tap();
  }
  await button(row, action).click({ timeout: 10000 });
}

export async function choose(dialog: Locator, label: string, option: string) {
  const selector = dialog.locator(".ant-form-item").filter({ has: dialog.page().locator("label").filter({ hasText: label }) })
    .locator(".ant-select-selector").first();
  await selector.click({ timeout: 9000 });
  await dialog.page().locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
    .filter({ hasText: option }).last().click({ timeout: 8000 });
}

export async function capture(dialog: Locator, submit: Locator, path: string) {
  await expect(dialog.getByText(/正在加载字段配置/)).toHaveCount(0);
  await submit.click({ trial: true });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(dialog).toHaveCSS("opacity", "1");
  await expect.poll(() => dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const scope = await dialog.evaluate(node => {
    if (node.closest(".payroll-modal")) return "工资";
    if (node.closest(".calibration-correction-modal")) return "更正余额";
    if (node.querySelector(".calibration-preview")) return "差异转校准";
    return node.querySelector("form")?.getAttribute("data-form-scope");
  });
  if (scope && ["FUNDTRANSFER", "STUDIOEXP", "FUNDDEPOSIT", "FUNDRELEASE", "FUNDLOSS",
    "FUNDRECON", "FUNDCLEAR", "工资", "更正余额", "差异转校准"].includes(scope)) {
    if (dialog.page().viewportSize()!.width <= 640) {
      await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
      await expect(dialog.locator(".h5-form-card-toggle[aria-expanded=true]").first()).toBeVisible();
      await expect(dialog.locator(".h5-form-submit")).toHaveCount(1);
      await expect.poll(() => submit.evaluate(button => {
        const modal = button.closest(".ant-modal")!;
        const body = modal.querySelector(".ant-modal-body")!;
        const last = modal.querySelector(".calibration-preview")
          ?? [...modal.querySelectorAll<HTMLElement>(".ant-form-item-row")].filter(row => row.offsetHeight).at(-1);
        const rect = modal.getBoundingClientRect();
        // 上传后内容可能恰好填满视口，无滚动条时也允许贴顶，但末尾不得留大块空白。
        const fitsExactly = Math.abs(rect.top) <= 1 && body.scrollHeight === body.clientHeight
          && Math.abs(body.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom) <= 32;
        return Boolean(last && modal.closest(".h5-sheet-adaptive")
          && Math.abs(rect.bottom - innerHeight) <= 1
          && (body.scrollHeight > body.clientHeight + 1 ? Math.abs(rect.top) <= 1 : rect.top > 1 || fitsExactly)
          && body.scrollWidth <= body.clientWidth + 1
          && Math.abs(button.getBoundingClientRect().top - last.getBoundingClientRect().bottom - 12) <= 1);
      }), { message: scope + " 贴底显示，主按钮跟随最后一行" }).toBe(true);
    } else {
      await expect(dialog.locator(".ant-modal-footer")).toBeVisible();
      await expect(dialog.locator(".h5-form-submit")).toHaveCount(0);
    }
  }
  await dialog.page().screenshot({ path, animations: "disabled" });
}

export async function submit(dialog: Locator, label: RegExp, endpoint: string | RegExp, status: number, path: string) {
  const target = button(dialog, label);
  await capture(dialog, target, path);
  const pending = dialog.page().waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() !== "GET" && (typeof endpoint === "string"
      ? url.pathname === "/api" + endpoint : endpoint.test(url.pathname));
  });
  await target.click();
  const response = await pending;
  // WebKit 不提供 204 响应体，仅在状态异常且有内容时读取诊断信息。
  const actual = response.status();
  expect(actual, actual !== status && actual !== 204 ? await response.text() : undefined).toBe(status);
  await expect(dialog).toBeHidden();
  return status === 204 ? null : response.json();
}

export function checks(request: APIRequestContext, info: TestInfo) {
  const evidence: unknown[] = [];
  function save(value: unknown) {
    evidence.push(value);
    writeFileSync(info.outputPath("checks.json"), JSON.stringify(evidence, null, 2));
  }
  async function get(path: string) {
    const response = await request.get(base + path, { headers: admin, maxRetries: 1 });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  }
  async function create(path: string, data: object) {
    const response = await request.post(base + path, { data, headers: { ...admin, "Idempotency-Key": crypto.randomUUID() } });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  }
  async function audit(id: number | string, ...actions: string[]) {
    const { items } = await get("/audit-logs?entity_id=" + id);
    for (const action of actions) {
      expect(items.filter((row: { action: string }) => row.action === action), action).toHaveLength(1);
    }
    save({ id, actions });
  }
  async function balance(pool: number, stage: string, expected?: number) {
    const row = (await get("/pools/balances")).items.find((item: { pool_id: number }) => item.pool_id === pool);
    expect(row.available).toBe(row.cash_balance);
    const cents = Math.round(Number(row.cash_balance) * 100);
    if (expected !== undefined) expect(cents, stage).toBe(expected);
    save({ stage, pool, balance: row.cash_balance, held: row.deposit_held });
    return cents;
  }
  return { get, create, audit, balance, save };
}
