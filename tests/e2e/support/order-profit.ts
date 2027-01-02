import { expect, type Locator } from "@playwright/test";

/** 未配置分润时两列利润相同，按实际表头分别核对，兼容后台调序。 */
export async function expectProfitColumns(row: Locator, columns: Record<string, string>) {
  await expect(row).toBeVisible();
  const table = row.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-table-wrapper ")][1]');
  for (const [name, value] of Object.entries(columns)) {
    const header = table.getByRole("columnheader", { name, exact: true });
    await expect(header).toBeVisible();
    const index = await header.evaluate(cell => (cell as HTMLTableCellElement).cellIndex);
    await expect(row.getByRole("cell").nth(index)).toHaveText(value);
  }
}

export async function expectUnallocatedProfit(row: Locator, profit: string) {
  await expectProfitColumns(row, { 订单利润: profit, 人员分润: "0.00", 每单净利润: profit });
}
