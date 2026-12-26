import { createContext, useContext, useState } from "react";

export const BusinessSearch = createContext<{ keyword: string; setKeyword: (keyword: string) => void; exactContract?: boolean } | null>(null);

export function useBusinessSearch(initialKeyword = "") {
  const shared = useContext(BusinessSearch);
  const [keyword, setKeyword] = useState(initialKeyword);
  return { ...(shared ?? { keyword, setKeyword }), shared: shared !== null, exactContract: shared?.exactContract };
}
