import { useEffect, useRef, useState } from "react";

export type PartyDetailSelection<T> = { id: number; row?: T };

/** 深链只自动打开一次，关闭抽屉后可继续操作当前列表。 */
export function usePartyDetailSelection<T extends { id: number }>(active: boolean, focusId?: number, rows?: readonly T[] | null) {
  const [detailSelection, setDetailSelection] = useState<PartyDetailSelection<T> | null>(null);
  const handledFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!active || focusId == null) {
      if (!active || handledFocus.current !== null) setDetailSelection(null);
      handledFocus.current = null;
      return;
    }
    if (handledFocus.current === focusId) return;
    handledFocus.current = focusId;
    setDetailSelection({ id: focusId, row: rows?.find((item) => item.id === focusId) });
  }, [active, focusId, rows]);

  const openDetail = (row: T) => setDetailSelection({ id: row.id, row });
  const closeDetail = () => setDetailSelection(null);
  return { detailSelection, openDetail, closeDetail };
}
