import type { MobileLayout } from "@/shared/api/types/forms";
import "../H5ActionCard.css";
import "./H5Modal.css";
import "./H5CreateForm.css";
import "./H5FormCards.css";

/** H5 不读取桌面宽度与列数。简短操作从底部打开，完整登记表保持全屏。 */
export function h5Modal(layout: MobileLayout | undefined, compact: boolean, card: boolean, footer: boolean) {
  const mode = layout?.mode ?? (compact ? "sheet" : "full");
  return ["h5-modal-" + mode, card && "h5-action-card", footer && "h5-action-footer",
    layout?.columns && "h5-modal-columns-" + layout.columns];
}
