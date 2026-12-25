import { checkSelectPosition } from "./h5-modal-select";
import { expect, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";

export const api = process.env.ERP_E2E_API_BASE!;
export const admin = { "X-Dev-User": "admin" };

export const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole("button", { name, exact: true }).first();

export function workflow(page: Page, request: APIRequestContext, info: TestInfo) {
  page.setDefaultTimeout(9500);
  const mobile = page.viewportSize()!.width <= 640;
  const tag = (mobile ? "手机" : "电脑") + crypto.randomUUID().slice(0, 5);
  const dialog = page.getByRole("dialog").last();
  const click = (locator: Locator) => mobile ? locator.tap() : locator.click();
  const btn = (name: string | RegExp, root: Page | Locator = page) => click(button(root, name));
  const tab = (name: string | RegExp) => click(page.getByRole("tab", { name }).first());
  const link = (name: string) => click(page.getByRole("link", { name, exact: true }).first());
  const go = async (path: string) => {
    await page.goto("about:blank");
    await page.goto("/#/" + path);
  };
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
    if (mobile) await submit.tap({ trial: true });
    else await submit.click({ trial: true });
    if (await dialog.evaluate(node => Boolean(node.closest(".customer-form-modal:not(.customer-merge-modal)")))) {
      if (mobile) {
        await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
        await expect(dialog.locator(".h5-form-submit")).toHaveCount(1);
        await expect(dialog.locator(".h5-form-card-toggle[aria-expanded=true]").first()).toBeVisible();
        await expect.poll(() => submit.evaluate(btn => {
          const modal = btn.closest(".ant-modal")!;
          const body = modal.querySelector(".ant-modal-body")!;
          const last = [...body.querySelectorAll<HTMLElement>(".ant-form-item-row")].filter(row => row.offsetHeight).at(-1);
          const rect = modal.getBoundingClientRect();
          return Boolean(last && modal.closest(".h5-sheet-adaptive") && Math.abs(rect.bottom - innerHeight) <= 1
            && body.scrollWidth <= body.clientWidth + 1 && rect.top >= -1
            && (body.scrollHeight <= body.clientHeight + 1 || rect.top <= 1)
            && Math.abs(btn.getBoundingClientRect().top - last.getBoundingClientRect().bottom - 12) <= 1);
        }), { message: name + " 自适应贴底，按钮跟随最后一项" }).toBe(true);
      } else await expect(dialog.locator(".ant-modal-footer")).toBeVisible();
    }
    await shot(name);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.request().method() !== "GET" && (typeof path === "string"
        ? new URL(response.url()).pathname === "/api" + path : path.test(response.url()))),
      click(submit),
    ]);
    expect(response.ok(), (await response.text()).slice(0, 300)).toBeTruthy();
    return response.json();
  }
  async function choose(text: string, search = true, index = 0) {
    const select = dialog.getByRole("combobox").nth(index);
    await select.click();
    if (search) await select.fill(text);
    const dropdown = page.locator(".ant-select-dropdown:visible .ant-select-item-option:not(.ant-select-item-option-disabled)");
    if (mobile) await checkSelectPosition(select);
    await click((text ? dropdown.filter({ hasText: text }) : dropdown).first());
    // 等待单选面板收起及焦点恢复，避免下一次输入写入正在关闭的搜索框。
    await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  }
  async function settings(group: string, section?: string) {
    await go("settings");
    if (mobile) await link(group);
    else await tab(group);
    if (!section) return;
    if (!mobile) await btn(section);
    else {
      if (group === "配置中心") await link(section === "列表字段" ? "字段配置" : "业务分类");
      await link(section);
    }
  }
  return { tag, mobile, dialog, click, btn, tab, link, go, call, shot, send, choose, settings };
}
