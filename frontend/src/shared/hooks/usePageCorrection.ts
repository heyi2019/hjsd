import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useEffect } from "react";

/** 服务端分页以本次响应的总数为准。补取有效页期间不展示筛选空态。 */
export function usePageCorrection(
  page: number,
  pageSize: number,
  total: number | undefined,
  onCorrect: (page: number) => void,
  { includeMobile = false } = {},
) {
  const mobile = useH5Viewport();
  const last = (mobile && !includeMobile) || total === undefined ? page : Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (page > last) onCorrect(last);
  }, [last, page, onCorrect]);
  return page > last;
}
