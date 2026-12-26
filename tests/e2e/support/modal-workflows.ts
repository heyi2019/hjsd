import { expect, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";

const api = process.env.ERP_E2E_API_BASE!;
const admin = { "X-Dev-User": "admin" };

const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole("button", { name, exact: true }).first();

export function workflow(page: Page, request: APIRequestContext, info: TestInfo) {
  page.setDefaultTimeout(9500);
  const tag = "电脑" + crypto.randomUUID().slice(0, 5);
  const dialog = page.getByRole("dialog").last();
  const btn = (name: string | RegExp) => button(page, name).click();
  async function settings(group: string) {
    await page.goto("about:blank");
    await page.goto("/#/settings");
    await page.getByRole("tab", { name: group }).first().click();
  }
  async function call(path: string, data?: object, method = data ? "POST" : "GET") {
    const response = await request.fetch(api + path, { headers: { ...admin, "Idempotency-Key": crypto.randomUUID() }, data, method });
    expect(response.ok(), path + " " + (await response.text()).slice(0, 250)).toBeTruthy();
    return response.json();
  }
  async function shot(name: string, target = dialog) {
    await expect(target).toBeVisible();
    await expect(target).toHaveCSS("opacity", "1");
    await expect.poll(() => target.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
  }
  async function send(name: string, label: string | RegExp, path: string | RegExp) {
    const submit = button(dialog, label);
    await expect(dialog).toHaveCSS("opacity", "1");
    await submit.click({ trial: true });
    await shot(name);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.request().method() !== "GET" && (typeof path === "string"
        ? new URL(response.url()).pathname === "/api" + path : path.test(response.url()))),
      submit.click(),
    ]);
    expect(response.ok(), (await response.text()).slice(0, 300)).toBeTruthy();
    return response.json();
  }
  return { tag, dialog, btn, call, send, settings };
}
