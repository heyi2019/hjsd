import { useListFilterFocus } from "./ListFilterFocus";
import { SearchOutlined } from "@ant-design/icons";
import { Input, type InputRef } from "antd";
import { forwardRef, type ComponentProps } from "react";

type SearchInputProps = ComponentProps<typeof Input.Search> & {
  "aria-label": string;
  searchButtonLabel?: string;
};

/** 独立提交按钮。清空已触发 onChange，避免再提交一次旧草稿。 */
export function SearchInput({ searchButtonLabel, enterButton, allowClear = true, className, onSearch, ...props }: SearchInputProps) {
  const targets = useListFilterFocus();
  return <Input.Search enterKeyHint="search" ref={targets?.search} {...props} className={className ? `ui-filter-search ${className}` : "ui-filter-search"}
    allowClear={allowClear} onSearch={(value, event, info) => {
      if (info?.source !== "clear") onSearch?.(value, event, info);
    }}
    enterButton={enterButton ?? <span aria-label={searchButtonLabel ?? props["aria-label"]}><SearchOutlined /></span>} />;
}

/** 即时过滤或多个输入框共用一次提交，查询时机由页面控制。 */
export const SearchField = forwardRef<InputRef, ComponentProps<typeof Input> & { "aria-label": string }>(
  function SearchField({ className, ...props }, ref) {
    return <Input ref={ref} enterKeyHint="search" allowClear prefix={<SearchOutlined aria-hidden />} {...props}
      className={className ? `ui-search-field ${className}` : "ui-search-field"} />;
  },
);
