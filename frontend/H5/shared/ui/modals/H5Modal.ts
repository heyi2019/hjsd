import type { MobileLayout } from "@/shared/api/types/forms";
import "../H5ActionCard.css";
import "./H5Modal.css";
import "./H5CreateForm.css";
import "./H5FormCards.css";

export const h5SheetClasses = ["h5-modal-sheet", "h5-sheet-adaptive"];

/** 历史布局的 mode 不再决定位置，列数和板块配置仍然生效。 */
export function h5Modal(layout: MobileLayout | undefined, card: boolean, footer: boolean) {
  return [...h5SheetClasses,
    card && "h5-action-card", footer && "h5-action-footer",
    layout?.columns && "h5-modal-columns-" + layout.columns];
}
