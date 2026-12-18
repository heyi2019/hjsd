import type { MobileLayout } from "@/shared/api/types/forms";
import "../H5ActionCard.css";
import "./H5Modal.css";
import "./H5CreateForm.css";
import "./H5FormCards.css";

/** true 保留普通底部弹窗的顶部间距，adaptive 随内容增高至整个可视区域。 */
export type H5SheetMode = boolean | "adaptive";

/** 后台保存的端别模板优先于页面默认值。 */
export function h5Modal(layout: MobileLayout | undefined, sheet: H5SheetMode, card: boolean, footer: boolean) {
  const mode = layout?.mode ?? (sheet ? "sheet" : "full");
  return ["h5-modal-" + mode, mode === "sheet" && sheet === "adaptive" && "h5-sheet-adaptive",
    card && "h5-action-card", footer && "h5-action-footer",
    layout?.columns && "h5-modal-columns-" + layout.columns];
}
