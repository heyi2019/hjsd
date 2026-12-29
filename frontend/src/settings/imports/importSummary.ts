import { formatHundredths, hundredths } from "@/shared/lib/money";
import { money } from "@/shared/lib/format";
import type { ImportPreview } from "@/shared/api/orderImport.api";

type Entry = { amount: string; direction?: string; kind?: string };

export function amountSummary(rows: Entry[], payroll = false) {
  let plus = 0n, minus = 0n;
  for (const row of rows) {
    const cents = hundredths(row.amount);
    const type = payroll ? row.kind : row.direction ?? row.kind;
    if (cents === null || !type) return "金额或方向不完整，暂不汇总";
    if (payroll ? type === "BONUS" : ["IN", "收入"].includes(type)) plus += cents;
    else if (payroll ? type === "DEDUCTION" : ["OUT", "支出"].includes(type)) minus += cents;
    else return "金额或方向不完整，暂不汇总";
  }
  const display = (value: bigint) => money(formatHundredths(value));
  return `${payroll ? "奖金" : "收入"} ${display(plus)} · ${payroll ? "扣款" : "支出"} ${display(minus)} · 净额 ${display(plus - minus)}`;
}

export function orderSummary(preview: ImportPreview) {
  const counts = { create: 0, update: 0, inventory: 0, skip: 0, error: 0 };
  for (const row of preview.rows) counts[row.errors.length ? "error" : row.action]++;
  return `新建 ${counts.create} · 更新 ${counts.update} · 补库存 ${counts.inventory} · 跳过 ${counts.skip} · 错误 ${counts.error} 行 · 明细错误 ${preview.detail_errors.length} 条`;
}
