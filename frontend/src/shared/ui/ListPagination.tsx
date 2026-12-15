import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PageSteps, H5Pagination } from "@h5/shared/ui/H5Pagination";
import { Button, Pagination, type PaginationProps } from "antd";
import type { ComponentProps } from "react";
import "./ListPagination.css";

/** 独立列表共用分页，表格的切片和页码仍由 DataTable 管理。 */
export function ListPagination(props: PaginationProps) {
  const mobile = useH5Viewport();
  if (mobile) return <H5Pagination {...props} />;
  return <Pagination {...props} showLessItems className={["ui-list-pagination", props.className].filter(Boolean).join(" ")} />;
}

/** 没有总数时按接口提供的下一页状态翻页。 */
export function ListPageSteps(props: ComponentProps<typeof H5PageSteps>) {
  const mobile = useH5Viewport();
  if (mobile) return <H5PageSteps {...props} />;
  const { current, hasNext, disabled, onChange } = props;
  return <div className="ui-list-pagination ui-list-page-steps">
    <Button size="small" aria-label="上一页" icon={<LeftOutlined />} disabled={disabled || current <= 1} onClick={() => onChange(current - 1)} />
    <span aria-live="polite">第 {current} 页</span>
    <Button size="small" aria-label="下一页" icon={<RightOutlined />} disabled={disabled || !hasNext} onClick={() => onChange(current + 1)} />
  </div>;
}
