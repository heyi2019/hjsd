import { Input } from "antd";
import type { InputProps } from "antd";
import { useContext, useState } from "react";
import { H5FormCardsContext } from "../modals/BusinessRegistrationForm";
import { money } from "../../lib/format";
import { isMoneyString } from "../../lib/money";
import "./MoneyInput.css";

/** 通用金额输入框：数字输入、标准宽度和“元”后缀。 */
export function MoneyInput(props: InputProps) {
  const h5Cards = useContext(H5FormCardsContext);
  const [editing, setEditing] = useState(false);
  const { value, onFocus, onBlur } = props;
  return (
    <Input
      {...props}
      {...(h5Cards && {
        value: !editing && isMoneyString(value) ? money(value) : value,
        onFocus: (event: Parameters<NonNullable<InputProps["onFocus"]>>[0]) => {
          setEditing(true);
          onFocus?.(event);
        },
        onBlur: (event: Parameters<NonNullable<InputProps["onBlur"]>>[0]) => {
          setEditing(false);
          onBlur?.(event);
        },
      })}
      className={["money-input", props.className].filter(Boolean).join(" ")}
      autoComplete={props.autoComplete ?? "off"}
      inputMode={props.inputMode ?? "decimal"}
      suffix={props.suffix ?? "元"}
    />
  );
}
