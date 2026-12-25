import { expect, test, type Page } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";

test.beforeEach(installUiMock);

async function checkFollowup(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  const { customer, lead } = uiContacts;
  const open = { ...lead, budget: "0.00" };
  const closed = { ...lead, id: 12, lead_no: "XQ0112", status: "CLOSED" };
  await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const items = params.get("status") === "OPEN" ? [open] : [open, closed];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.route(/\/api\/customers\/options(?:\?|$)/, route => route.fulfill({ json: [
    { id: 15, customer_no: "CUS0015", display_name: "同名客户", contact_hint: "尾号1234" },
  ] }));
  await page.goto("/#/customers");
  await page.getByRole("tab", { name: "客户需求池" }).click();
  await page.getByRole("button", { name: /^待跟进\s*1$/ }).click();
  await expect(page.getByText(closed.lead_no, { exact: true })).toBeHidden();
  if (width === 390) {
    const card = page.getByRole("button", { name: new RegExp(open.lead_no) });
    await expect(card).toContainText(open.target);
    await expect(card).toContainText("¥0.00");
    await expect(card).not.toContainText("订单利润");
  }
  await page.getByRole("button", { name: "清除待跟进筛选" }).click();
  await expect(page.getByText(closed.lead_no, { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "客户档案" }).click();
  if (width === 390) {
    await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    await page.getByRole("button", { name: "操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "合并" }).click();
  } else {
    await page.getByRole("button", { name: "更多客户操作" }).click();
    await page.getByRole("button", { name: "合并", exact: true }).click();
  }
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").click();
  await page.getByText(/尾号1234/).click();
  await expect(dialog.getByText(`将 ${customer.customer_no} ${customer.display_name} 并入 CUS0015 同名客户，保留 CUS0015 同名客户。`)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认合并" })).toBeVisible();
}

test("桌面客户需求筛选与合并方向核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => checkFollowup(page, 1440));
test("手机客户需求筛选与合并方向核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => checkFollowup(page, 390));
