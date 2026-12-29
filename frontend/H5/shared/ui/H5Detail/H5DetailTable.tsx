import { H5ListSkeleton } from "../H5ListSkeleton";
import { fieldsOf, RecordFields } from "../H5TableRecord";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@/shared/ui/details/DetailTable.css";
import "./H5DetailTable.css";

type H5DetailTableProps<T> = Pick<Parameters<typeof DataTable<T>>[0],
  "ariaLabel" | "className" | "columns" | "emptyText" | "loadFailed" | "loading" | "rowKey" | "rows" | "scroll"
> & { compact?: boolean; records?: boolean | "edit" };

export function H5DetailTable<T>({ className, compact, records, ...table }: H5DetailTableProps<T>) {
  const mobile = useH5Viewport();
  if (mobile && records) {
    if (!table.rows.length || table.loadFailed) {
      if (table.loading) return <div className={className} role="status" aria-label="正在加载明细…">
        <H5ListSkeleton rows={1} />
      </div>;
      return <div className={className} role="status">{table.emptyText ?? "暂无记录"}</div>;
    }
    const fields = fieldsOf(table.columns);
    const { rowKey = "id" } = table;
    return <div role="list" aria-label={table.ariaLabel} aria-busy={table.loading}
      className={["h5-detail-records", records === "edit" && "h5-detail-records--edit", className].filter(Boolean).join(" ")}>
      {table.rows.map((row, index) => {
        const key = typeof rowKey === "function" ? rowKey(row) : row[rowKey as keyof T];
        return <div role="listitem" key={String(key ?? index)}>
          <RecordFields fields={fields} row={row} index={index} omitEmpty />
        </div>;
      })}
    </div>;
  }
  return <DataTable {...table}
    className={["ui-detail-table", mobile && "h5-detail-table", mobile && compact && "h5-detail-table--compact", className].filter(Boolean).join(" ")}
    desktopDetail pagination={false} size="small" />;
}
