import type { SelectProps } from "antd";
import { forwardRef, type ElementRef } from "react";
import type { AppSelectProps } from "../Select";
import { Select } from "../Select";

function optionLabels(options: NonNullable<SelectProps["options"]>): string[] {
  return options.flatMap((option) => Array.isArray(option.options)
    ? optionLabels(option.options)
    : typeof option.label === "string" ? [option.label] : []);
}

export const ToolbarSelect = forwardRef<ElementRef<typeof Select>, AppSelectProps>(function ToolbarSelect({ options, placeholder, ...props }, ref) {
  const labels = [placeholder, ...optionLabels(options ?? [])]
    .filter((label): label is string => typeof label === "string");
  return <Select {...props} ref={ref} options={options} placeholder={placeholder} toolbarLabels={labels} />;
});
