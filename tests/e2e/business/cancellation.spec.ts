import { expect, test, type Locator, type Page } from "@playwright/test";
import business from "../../fixtures/shared/ui/business.json";
import { uiResponse } from "../support/ui-data";
import { installUiMock } from "../support/ui-mock";

test.beforeEach(installUiMock);

const ledger = business.orders.items;
const sold = { ...ledger.find(item => item.id === 13)!, ...business["orders/13"] };
const buy = { ...ledger.find(item => item.id === 11)!, events: business["orders/11/execution-detail"].orders[0].events };
const contract = { ...business.installments.items.find(item => item.id === 5)!, paid_amount: "50.00" };
const rows = [
  buy, sold, { ...business["orders/14"], installment_cancel_target: contract },
  { ...sold, id: 81, order_no: "HS0081", account_id: null, account_status: null },
  { ...sold, id: 82, order_no: "DG0082", order_type: "DG", status: "ACTIVE", account_id: null, account_status: null, events: [] },
];

async function verify(page: Page, mobile: boolean) {
  page.setDefaultTimeout(12000);
  const writes: { path: string; data: Record<string, unknown> }[] = [];
  const click = (item: Locator) => mobile ? item.tap() : item.click();
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(5);
    const send = (json: unknown) => route.fulfill({ json });
    if (request.method() === "POST") {
      if (path === "attachments/ocr") return send({ amounts: [], text: "" });
      if (!/^(orders\/\d+\/(events|inventory-offsale|cancel)|installments\/5\/(order-cancel|cancel))$/.test(path)) return route.fallback();
      const data = request.postDataJSON();
      writes.push({ path, data });
      return send({ ok: true, event: { amount: data.amount }, installment: contract, refund_amount: data.refund_amount, account_status: "WAITING" });
    }
    if (path === "orders") return send({ ...business.orders, items: rows, total: rows.length });
    const row = rows.find(item => path === "orders/" + item.id);
    if (row) return send(row);
    if (/^orders\/8[12]\/execution-detail$/.test(path)) return send(business["orders/13/execution-detail"]);
    if (path === "installments") return send({ ...business.installments, items: [contract], total: 1 });
    if (path === "installments/5/followups") return send([]);
    if (path === "order-form-fields") {
      const fields = uiResponse(path, url.searchParams) as { field_key: string }[];
      if (!fields.some(field => field.field_key === "proof_images")) return send([...fields, {
        id: 90001, order_type_code: url.searchParams.get("order_type_code"), field_key: "proof_images",
        label: "退款凭证", section: "EXTRA", field_type: "TEXT", is_active: true, required: false, is_custom: false,
      }]);
    }
    return route.fallback();
  });

  async function open(section: string, number: string, action: string) {
    const inventory = section === "inventory";
    const account = page.getByRole("button", { name: new RegExp(number) }).first();
    if (mobile) {
      const menu = page.getByRole("button", { name: "操作", exact: true }).first();
      if (section === "ledger") {
        const row = rows.find(item => item.order_no === number)!;
        await page.goto("/#/business/ledger/" + row.id);
        await expect(page.locator(".orders-ledger-h5-detail")).toBeVisible();
      } else {
        await account.tap({ position: { x: 14, y: 14 } });
      }
      await menu.tap();
    } else {
      const row = page.locator("tr").filter({ hasText: number }).first();
      if (inventory) return row.getByRole("button", { name: "取消", exact: true }).click();
      await row.getByRole("button", { name: "更多", exact: true }).click();
    }
    await click(page.getByText(action, { exact: true }).filter({ visible: true }).first());
  }

  const scenarios = [
    ["inventory", "HS0009", "取消", "orders/11/inventory-offsale"],
    ["ledger", "HS0009", "取消入库", "orders/11/inventory-offsale"],
    ["ledger", "HS0010", "取消售出", "orders/13/events"],
    ["ledger", "HS0081", "登记退款", "orders/81/events"],
    ["ledger", "HS0011", "终止分期", "installments/5/order-cancel"],
    ["ledger", "DG0082", "查看取消选项", "orders/82/cancel"],
    ["collections", contract.inst_no, "终止分期并退款", "installments/5/cancel"],
  ];
  for (const [section, number, action, path] of scenarios) {
    await test.step(action, async () => {
      if (!mobile || section !== "ledger") await page.goto("/#/business/" + section);
      await open(section, number, action);
      const reason = page.locator("textarea:visible").first();
      await reason.fill("专项验证");
      const amount = page.locator('input[id$="amount"]:visible').first();
      const submit = () => click(page.locator("button:visible").filter({ hasText: /确认/ }).last());
      const before = writes.length;
      if (action !== "查看取消选项") {
        await amount.focus();
        await amount.fill("99999");
        await submit();
        await expect(page.getByText(/不能超过/).first()).toBeVisible();
        expect(writes).toHaveLength(before);
        await amount.focus();
        await amount.fill("8.50");
        await expect(amount).toHaveValue("8.50");
        await amount.blur();
        const pool = page.locator('input[id$="pool_id"]:visible').first();
        await click(pool.locator('xpath=ancestor::div[contains(@class,"ant-select-selector")][1]'));
        await click(page.locator(".ant-select-item-option-content:visible").first());
        await page.locator(".fund-proof:visible input[type=file]").first().setInputFiles({
          name: "proof.png", mimeType: "image/png",
          buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
        });
        await expect(page.locator(".fund-proof-preview img:visible")).toBeVisible();
      }
      await submit();
      await expect.poll(() => writes.length).toBe(before + 1);
      expect(writes[before].path).toBe(path);
      const { data } = writes[before];
      expect(data.reason).toBe("专项验证");
      if (action !== "查看取消选项") {
        expect(Number(data.amount ?? data.refund_amount)).toBe(8.5);
        expect(data.proof_images).toHaveLength(1);
        expect(data.pool_id ?? data.refund_pool_id).toBeTruthy();
      }
      await expect(reason).toBeHidden();
    });
  }
}

test("PC 取消退款各入口与资金凭证", { tag: "@mock-ui" }, async ({ page }) => {
  await verify(page, false);
});

test.describe("手机", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("H5 取消退款各入口与资金凭证", { tag: "@mock-ui" }, async ({ page }) => {
    await verify(page, true);
  });
});
