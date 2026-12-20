import { Typography } from "antd";
import { DesktopOrderDetailContext } from "./DesktopOrderDetail";
import { useContext, useId } from "react";
import { MoneyInput } from "../../../shared/ui";
import { editedMoneyError } from "./editing/amount-validation";

export function OrderDetailMoneyInput({ label, value, onChange, className, positive }: {
  label: string;
  positive?: boolean;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const expanded = useContext(DesktopOrderDetailContext);
  const errorId = useId();
  const error = editedMoneyError(value, positive);
  const invalid = Boolean(error);
  return <div>
    <MoneyInput prefix={expanded ? "¥" : undefined} suffix={expanded ? false : undefined} className={className} htmlSize={value.length || 1} aria-label={label} aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
      value={value} status={invalid ? "error" : undefined} onChange={(event) => {
        const next = event.target.value;
        if (/^\d*(\.\d{0,2})?$/.test(next)) onChange(next);
      }} />
    {invalid && <Typography.Text id={errorId} type="danger">{error}</Typography.Text>}
  </div>;
}
