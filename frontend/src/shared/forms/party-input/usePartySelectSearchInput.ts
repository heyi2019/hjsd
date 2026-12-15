import { useCallback, useRef, useState } from "react";

/** 单选下拉关闭时的空值仅清理控件，不替换上一条查询和重试目标。 */
export function usePartySelectSearchInput(runSearch: (keyword: string) => void) {
  const [searchValue, setSearchValue] = useState("");
  const dropdownOpen = useRef(false);
  const resetSearchInput = useCallback(() => setSearchValue(""), []);
  return {
    resetSearchInput,
    selectSearch: {
      searchValue,
      onOpenChange: (open: boolean) => { dropdownOpen.current = open; },
      onSearch: (keyword: string) => {
        if (!keyword && !dropdownOpen.current) return;
        setSearchValue(keyword);
        runSearch(keyword);
      },
      onSelect: resetSearchInput,
    },
  };
}
