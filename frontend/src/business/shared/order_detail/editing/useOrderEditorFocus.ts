import { useLayoutEffect, useRef, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";

/** 行操作和展开区都能发起编辑。等实际编辑区挂载后再定位，退出时回到对应入口。 */
export function useOrderEditorFocus<Args extends unknown[]>(
  mobile: boolean, rowKey: string | null, busy: boolean, open: (...args: Args) => Promise<void>,
) {
  const editorRegion = useRef<HTMLDivElement>(null);
  const [fromDetail, setFromDetail] = useState(false);
  const key = rowKey && fromDetail ? `detail-${rowKey}` : rowKey;
  const { triggerId } = useInlineEditorFocus(mobile, key, busy, editorRegion);

  // 首个编辑字段会滚到屏幕中央。仅在焦点回到原入口时恢复列表位置。
  const origin = useRef<{ top: number; id?: string }>();
  useLayoutEffect(() => {
    const saved = origin.current;
    if (!saved) return;
    if (mobile) {
      origin.current = undefined;
    } else if (key !== null) {
      saved.id = triggerId(key);
    } else if (!busy && saved.id) {
      origin.current = undefined;
      if (document.activeElement?.id === saved.id) {
        (document.scrollingElement ?? document.documentElement).scrollTop = saved.top;
      }
    }
  }, [mobile, key, busy, triggerId]);

  const begin = (detail: boolean, args: Args) => {
    if (!mobile && !rowKey) origin.current = { top: (document.scrollingElement ?? document.documentElement).scrollTop };
    setFromDetail(detail);
    return open(...args);
  };

  return {
    editorRegion,
    triggerId,
    detailTriggerId: (id: string) => triggerId(`detail-${id}`),
    openFromRow: (...args: Args) => begin(false, args),
    openFromDetail: (...args: Args) => begin(true, args),
  };
}
