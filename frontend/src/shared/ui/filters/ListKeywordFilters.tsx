import { Button, Space } from "antd";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";

/** 使用业务页面已有搜索入口，保持分页、导出与查询条件一致。 */
export function ListKeywordFilters({ scope, value, onChange }: {
  scope: string; value: string; onChange: (value: string) => void;
}) {
  const { view } = useListViewColumns(scope);
  if (!view?.keywords.length) return null;
  return <Space wrap aria-label="快捷筛选">
    {view.keywords.map((word) => <Button key={word} aria-pressed={value === word}
      type={value === word ? "primary" : "default"}
      onClick={() => onChange(value === word ? "" : word)}>{word}</Button>)}
  </Space>;
}
