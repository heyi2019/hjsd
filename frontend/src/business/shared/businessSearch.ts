import { createContext, useContext, useRef, useState } from "react";

export const BusinessSearch = createContext<{ keyword: string; setKeyword: (keyword: string) => void; exactContract?: boolean } | null>(null);

// 粘贴账号、单号等长文本时直接查询，逐字输入和删除仍合并为一次。
export function shouldDebounceKeyword(previous: string | undefined, next: string | undefined) {
  return Boolean(next && next !== previous && next.length - (previous?.length ?? 0) < 4);
}

// 筛选条件变化会中止旧请求。粘贴后紧接着按回车时复用本次请求，完成后仍可主动刷新。
export function useSearchSubmission() {
  const pendingSearch = useRef<AbortSignal | undefined>(undefined);
  const [searchRevision, setSearchRevision] = useState(0);
  const submitSearch = () => {
    if (pendingSearch.current && !pendingSearch.current.aborted) return;
    setSearchRevision(value => value + 1);
  };
  return { searchRevision, submitSearch, pendingSearch };
}

export function useBusinessSearch(initialKeyword = "") {
  const shared = useContext(BusinessSearch);
  const [keyword, setKeyword] = useState(initialKeyword);
  return { ...(shared ?? { keyword, setKeyword }), shared: shared !== null, exactContract: shared?.exactContract };
}
