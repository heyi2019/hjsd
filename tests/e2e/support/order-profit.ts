import { expect, type Locator } from "@playwright/test";

/** 这组订单没有确认人员分润，利润与净利润同额，按实际表头分别核对。 */
export async function expectUnallocatedProfit(
  row: Locator, amounts: { income: string; cost: string; profit: string; rebate?: string },
) {
  const expected = {
    收入: amounts.income,
    订单支出: amounts.cost,
    "其中：返点": amounts.rebate ?? "0.00",
    订单利润: amounts.profit,
    人员分润: "0.00",
    每单净利润: amounts.profit,
  };
  await expectProfitColumns(row, expected);
}

export async function expectProfitColumns(row: Locator, columns: Record<string, string>) {
  await expect(row).toBeVisible();
  const table = row.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-table ")][1]');
  for (const [name, value] of Object.entries(columns)) {
    const header = table.getByRole("columnheader", { name, exact: true });
    await expect(header).toBeVisible();
    const index = await header.evaluate((cell: HTMLTableCellElement) => cell.cellIndex);
    const cell = row.locator(":scope > td").nth(index);
    await expect(cell, name).toBeVisible();
    await expect(cell, name).toHaveText(value);
  }
}
