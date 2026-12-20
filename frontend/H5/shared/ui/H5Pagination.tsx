import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import { Pagination, type PaginationProps } from "antd";
import "./H5Pagination.css";

type PageButtonProps = {
  direction: "prev" | "next";
  disabled?: boolean;
  busy?: boolean;
  onClick?: () => void;
};

/* Ant 会按首尾页覆盖 disabled，加载状态单独传入，避免刷新时仍能操作。 */
function PageButton({ direction, disabled, busy, onClick }: PageButtonProps) {
  const prev = direction === "prev";
  return <button type="button" className="h5-page-button" aria-label={prev ? "上一页" : "下一页"}
    disabled={disabled || busy} onClick={onClick}>
    {prev ? <LeftOutlined aria-hidden /> : <RightOutlined aria-hidden />}
  </button>;
}

export function paginationTotal(total: number) {
  return `共 ${total} 条`;
}

/** 表格仍由 Ant 处理切片和受控分页。 */
export function h5PaginationOptions(busy = false, props: PaginationProps = {}) {
  return {
    size: "small",
    showLessItems: true,
    showTotal: paginationTotal,
    itemRender: (_, type, original) => type === "prev" || type === "next"
      ? <PageButton direction={type} busy={busy} /> : original,
    ...props,
    // 弹窗滚动区会裁切分页菜单，挂到 body 后沿用 Select 的视口定位。
    showSizeChanger: props.showSizeChanger === true ? {
      getPopupContainer: (trigger) => trigger.closest('[role="dialog"]') ? document.body : trigger.parentElement!,
    } : props.showSizeChanger,
  } satisfies PaginationProps;
}

export function H5Pagination(props: PaginationProps) {
  return <Pagination {...h5PaginationOptions(props.disabled, props)} />;
}

/** 接口未返回总数时只展示页码，是否可继续由业务接口决定。 */
export function H5PageSteps({ current, hasNext, disabled, onChange }: {
  current: number;
  hasNext: boolean;
  disabled: boolean;
  onChange: (page: number) => void;
}) {
  return <div className="h5-page-steps">
    <PageButton direction="prev" disabled={disabled || current <= 1} onClick={() => onChange(current - 1)} />
    <span aria-live="polite">第 {current} 页</span>
    <PageButton direction="next" disabled={disabled || !hasNext} onClick={() => onChange(current + 1)} />
  </div>;
}
