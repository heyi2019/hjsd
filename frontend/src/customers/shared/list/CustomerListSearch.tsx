import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ComponentProps } from "react";
import { Space, Typography } from "antd";
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { SearchInput } from "@/shared/ui/filters/SearchInput";

type Props = Omit<ComponentProps<typeof SearchInput>, "onChange" | "onSearch"> & {
  setSearchInput: (value: string) => void;
  setKeyword: (value: string) => void;
  setPage: (page: number) => void;
};

export function PendingCustomerSearch({ input, keyword, restore }: {
  input: string;
  keyword: string;
  restore: (value: string) => void;
}) {
  if (input.trim() === keyword.trim()) return null;
  return <Space wrap size="small">
    <Typography.Text type="secondary" role="status">新关键词尚未查询，列表仍按原条件显示。</Typography.Text>
    <ListFilterResetButton compact label="恢复查询词" onReset={() => restore(keyword)} />
  </Space>;
}

/** 输入时保留草稿，提交或清空时才更新查询并回到第一页。 */
export function CustomerListSearch({ setSearchInput, setKeyword, setPage, ...props }: Props) {
  const mobile = useH5Viewport();
  function search(value: string) {
    setKeyword(value);
    setPage(1);
  }
  return <SearchInput {...props} placeholder={mobile ? props["aria-label"] : props.placeholder} onSearch={search}
    onChange={({ target }) => {
      setSearchInput(target.value);
      if (!target.value) search("");
    }} />;
}
