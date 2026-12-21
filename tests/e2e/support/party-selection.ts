import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

/** 为资金流程准备档案，并通过实际选择器关联；档案新建交互由专项测试覆盖。 */
export async function selectParty(page: Page, request: APIRequestContext, dialog: Locator, kind: "customer" | "counterparty", name: string) {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const resource = kind === "customer" ? "customers" : "counterparties";
  const search = await request.get(`${base}/${resource}/options`, { headers, maxRetries: 1, params: { keyword: name, exact: "true" } });
  expect(search.status()).toBe(200);
  let row = (await search.json()).find((item: { display_name: string }) => item.display_name === name);
  if (!row) {
    const response = await request.post(`${base}/${resource}`, { headers, data: { display_name: name, source: "E2E", ...(kind === "counterparty" ? { type: "PEER" } : {}) } });
    expect(response.status(), await response.text()).toBe(201);
    const result = await response.json();
    row = kind === "customer" ? result.customer : result;
  }
  const number = kind === "customer" ? row.customer_no : row.counterparty_no;
  const field = kind === "customer" ? "customer_id" : "counterparty_id";
  const control = dialog.locator(`input[role="combobox"][id$="${field}"]`);
  await control.click();
  await control.fill(number);
  const details = page.waitForResponse((response) => response.url().endsWith(`/${resource}/${row.id}`) && response.request().method() === "GET");
  const listId = await control.getAttribute("aria-controls");
  expect(listId).toBeTruthy();
  await page.locator(`[role="listbox"][id=${JSON.stringify(listId)}]`).getByRole("option").filter({ hasText: number }).click();
  expect((await details).status()).toBe(200);
  if (kind === "customer") await expect(dialog.locator(":is(.customer-section, .dg-customer-section)").getByRole("status")).toHaveCount(0);
}
