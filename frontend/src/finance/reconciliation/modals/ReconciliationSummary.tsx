import type { CalibrationPreview, Reconciliation } from "@/shared/api/types/finance";
import { formatHundredths, hundredths } from "@/shared/lib/money";
import { MoneyText } from "@/shared/ui";
import "../reconciliation.css";

function BalanceRow({ values }: { values: [string, string][] }) {
  return <dl className="reconciliation-summary__values">
    {values.map(([label, amount], index) => <div key={label}>
      <dt>{label}</dt><dd><MoneyText value={amount} tone={index === 2 ? "auto" : "plain"} strong={index === 2} /></dd>
    </div>)}
  </dl>;
}

export function ReconciliationSummary({ row, preview }: { row: Reconciliation; preview?: CalibrationPreview }) {
  const current = preview && hundredths(preview.current_balance);
  const projected = preview && hundredths(preview.projected_balance);
  return <section className="reconciliation-summary" aria-label="对账摘要">
    <strong>{row.account_label || `账户 ${row.pool_id}`} · {row.reconciled_on}</strong>
    <BalanceRow values={[
      [preview ? "登记时系统余额" : "系统余额", row.system_balance],
      [preview ? "登记时实际余额" : "账面余额", preview?.statement_balance ?? row.statement_balance],
      ["登记差异", row.difference],
    ]} />
    {preview && current != null && projected != null && <BalanceRow values={[
      ["当前余额", preview.current_balance], ["校准后余额", preview.projected_balance],
      ["余额变化", formatHundredths(projected - current)],
    ]} />}
    {(row.registration_reason || row.reason) && <div>差异原因：{row.registration_reason || row.reason}</div>}
  </section>;
}
