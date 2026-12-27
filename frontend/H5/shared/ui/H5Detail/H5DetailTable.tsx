import { DataTable } from "@/shared/ui/lists/DataTable";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@/shared/ui/details/DetailTable.css";
import "./H5DetailTable.css";

type H5DetailTableProps<T> = Pick<Parameters<typeof DataTable<T>>[0],
  "ariaLabel" | "className" | "columns" | "emptyText" | "loadFailed" | "loading" | "rowKey" | "rows" | "scroll"
> & { compact?: boolean };

export function H5DetailTable<T>({ className, compact, ...table }: H5DetailTableProps<T>) {
  const mobile = useH5Viewport();
  return <DataTable {...table}
    className={["ui-detail-table", mobile && "h5-detail-table", mobile && compact && "h5-detail-table--compact", className].filter(Boolean).join(" ")}
    desktopDetail pagination={false} size="small" />;
}
