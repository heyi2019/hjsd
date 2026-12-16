import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import type { ComponentProps } from "react";

type Props = Omit<ComponentProps<typeof ToolbarSelect>, "placeholder" | "allowClear" | "onChange"> & {
  mobilePlaceholder?: string;
  onStatusChange: (value: string | undefined) => void;
  setPage: (page: number) => void;
};

export function CustomerStatusFilter({ mobilePlaceholder, onStatusChange, setPage, ...props }: Props) {
  return <ToolbarSelect {...props} allowClear placeholder={mobilePlaceholder ?? "全部状态"}
    onChange={value => {
      onStatusChange(value);
      setPage(1);
    }} />;
}
