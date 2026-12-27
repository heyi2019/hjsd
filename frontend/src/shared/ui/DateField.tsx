import { DatePicker, type DatePickerProps } from "antd";
import { useState } from "react";
import { H5DatePickerSheet } from "@h5/shared/ui/H5DatePickerSheet";
import dayjs, { type Dayjs } from "dayjs";
import "dayjs/locale/zh-cn";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";

/** ERP 业务表单统一使用的日期控件。默认只选日期（YYYY-MM-DD）；
 *  调用方传入 format / showTime 时可升级为分钟级选择。 */
export const dateValueProps = (value: unknown) => ({
  value: value ? dayjs(String(value)) : null,
});

export const dateValueFromEvent = (value: Dayjs | null) => value?.format("YYYY-MM-DD") ?? undefined;

/** 沿用原生日期输入的字符串约定，清空返回空串，本地时间不做时区转换。 */
export function StringDateField({ value, onChange, withTime = false, ...props }: {
  id?: string;
  disabled?: boolean;
  value?: string | null;
  onChange?: (value: string) => void;
  withTime?: boolean;
}) {
  return <DateField {...props} value={value ? dayjs(value) : null}
    showTime={withTime && { format: "HH:mm" }} needConfirm={withTime}
    format={withTime ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD"}
    onChange={date => onChange?.(date?.format(withTime ? "YYYY-MM-DD[T]HH:mm" : "YYYY-MM-DD") ?? "")} />;
}

export function DateField(props: DatePickerProps) {
  const { format = "YYYY-MM-DD", className, classNames, onCalendarChange, onChange, needConfirm, ...rest } = props;
  const immediateTime = Boolean(rest.showTime && !rest.multiple && needConfirm !== true);
  const mobile = useH5Viewport();
  const [open, setOpen] = useState(false);
  const controlClass = ["ui-control-full", className].filter(Boolean).join(" ");
  if (mobile && !rest.multiple) return <>
    <DatePicker {...rest} format={format} className={controlClass} classNames={classNames}
      inputReadOnly open={false} onOpenChange={next => { if (next) setOpen(true); }} onChange={onChange} />
    {open && !rest.disabled && <H5DatePickerSheet value={rest.value} disabledDate={rest.disabledDate}
      withTime={!!rest.showTime} onClose={() => setOpen(false)} onPick={date => {
        setOpen(false);
        onChange?.(date, date.format(typeof format === "string" ? format : "YYYY-MM-DD"));
      }} />}
  </>;
  return <DatePicker {...rest} format={format} className={controlClass} classNames={classNames}
    needConfirm={immediateTime ? false : needConfirm}
    onChange={onChange}
    onCalendarChange={(value, text, info) => {
      onCalendarChange?.(value, text, info);
      if (immediateTime && dayjs.isDayjs(value)) onChange?.(value, text);
    }}
  />;
}
