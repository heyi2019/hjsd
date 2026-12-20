import { useRef, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";

/** 行操作和展开区都能发起编辑。等实际编辑区挂载后再定位，退出时回到对应入口。 */
export function useOrderEditorFocus<Args extends unknown[]>(
  mobile: boolean, rowKey: string | null, busy: boolean, open: (...args: Args) => Promise<void>,
) {
  const editorRegion = useRef<HTMLDivElement>(null);
  const [fromDetail, setFromDetail] = useState(false);
  const key = rowKey && fromDetail ? `detail-${rowKey}` : rowKey;
  const { triggerId } = useInlineEditorFocus(mobile, key, busy, editorRegion);

  return {
    editorRegion,
    triggerId,
    detailTriggerId: (id: string) => triggerId(`detail-${id}`),
    openFromRow: (...args: Args) => {
      setFromDetail(false);
      return open(...args);
    },
    openFromDetail: (...args: Args) => {
      setFromDetail(true);
      return open(...args);
    },
  };
}
