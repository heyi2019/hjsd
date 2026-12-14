import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ComponentProps } from "react";
import { SearchInput } from "@/shared/ui/SearchInput";

type Props = Omit<ComponentProps<typeof SearchInput>, "onChange" | "onSearch"> & {
  setSearchInput: (value: string) => void;
  setKeyword: (value: string) => void;
  setPage: (page: number) => void;
};

/** 输入时保留草稿，提交或清空时才更新查询并回到第一页。 */
export function CustomerListSearch({ setSearchInput, setKeyword, setPage, ...props }: Props) {
  const mobile = useH5Viewport();
  function search(value: string) {
    setKeyword(value);
    setPage(1);
  }
  return <SearchInput className="ui-filter-search" {...props} placeholder={mobile ? props["aria-label"] : props.placeholder} onSearch={search}
    onChange={({ target }) => {
      setSearchInput(target.value);
      if (!target.value) search("");
    }} />;
}
