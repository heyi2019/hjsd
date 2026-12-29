/** 金额展示：后端以字符串传 DECIMAL，前端只展示不做浮点运算。
 * 中国区惯例：涨/收入为正用红色，跌/支出为负用绿色。 */
import { money } from "../lib/format";

export function MoneyText(props: {
  value: string | number | null | undefined;
  /** 收支语义：支出/负数按中国区惯例显示绿色。 */
  tone?: "auto" | "plain" | "income" | "expense";
  strong?: boolean;
  yuan?: boolean;
  emptyText?: string;
}) {
  const blank = props.value == null || String(props.value).trim() === "";
  if (blank && props.emptyText !== undefined) return <>{props.emptyText}</>;
  const text = money(blank ? null : props.value);
  const yuan = props.yuan && !blank;
  const numeric = Number(String(props.value ?? 0));
  let tone: "plain" | "income" | "expense" = "plain";
  if (props.tone === "auto") {
    tone = numeric < 0 ? "expense" : numeric > 0 ? "income" : "plain";
  } else if (props.tone) {
    tone = props.tone;
  }
  return (
    <span
      data-long-amount={text.length + (yuan ? 1 : 0) >= 10 || undefined}
      className={`ui-money ui-money--${tone}${yuan ? " ui-money--yuan" : ""}${props.strong ? " ui-money--strong" : ""}`}
    >
      {yuan ? `¥${text}` : text}
    </span>
  );
}
