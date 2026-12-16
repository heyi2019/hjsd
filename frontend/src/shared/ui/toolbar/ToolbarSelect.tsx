import type { SelectProps } from "antd";
import { forwardRef, type ElementRef } from "react";
import type { AppSelectProps } from "../Select";
import { Select } from "../Select";
import { toolbarLabelWidth } from "./toolbarSelectionWidth";

function optionLabels(options: NonNullable<SelectProps["options"]>): string[] {
  return options.flatMap((option) => Array.isArray(option.options)
    ? optionLabels(option.options)
    : typeof option.label === "string" ? [option.label] : []);
}

export const ToolbarSelect = forwardRef<ElementRef<typeof Select>, AppSelectProps>(function ToolbarSelect({ options, placeholder, className, style, ...props }, ref) {
  const labels = [placeholder, ...optionLabels(options ?? [])]
    .filter((label): label is string => typeof label === "string");
  const width = Math.min(200, Math.max(96, ...labels.map((label) =>
    40 + toolbarLabelWidth(label),
  )));
  return <Select {...props} ref={ref} options={options} placeholder={placeholder} className={["ui-toolbar-select", width > 140 && "ui-toolbar-select--long", className].filter(Boolean).join(" ")} style={{ ...style, width }} />;
});
