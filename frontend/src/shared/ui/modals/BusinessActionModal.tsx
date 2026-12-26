import { useH5AdaptiveSheet } from "@h5/shared/hooks/useH5AdaptiveSheet";
import { focusFirstModalField } from "./focusFirstModalField";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { H5CreateContext, H5FormCardsContext } from "./BusinessRegistrationForm";
import { h5Modal, type H5SheetMode } from "@h5/shared/ui/modals/H5Modal";
import { DesktopMaximize, desktopFooter, desktopModal, type DesktopPresentation, type DesktopWidth } from "./desktop/DesktopModal";
import { DeviceLayoutContext } from "../../forms/configurable-field/deviceLayout";
import { orderFormFieldsApi } from "../../api/orders-api/order-form-fields";
import { useScopedReference } from "../../reload/useScopedReference";
import { FormOutlined } from "@ant-design/icons";
import { Modal, type ModalProps } from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { ResizableModal } from "../AdaptiveFormGrid/ResizableModal";
import { OverlayTitle } from "./OverlayTitle";
import { hasOpenPopup, topOverlay } from "./overlayStack";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./BusinessActionModal.css";

/**
 * 把弹窗自身的 onCancel 下发给内部子组件（CompactActions 渲染「取消」用）。
 * 否则每个紧凑弹窗都得把 onCancel 手动透传一遍——既冗余又易漏。
 */
const compactWidths: Record<string, number> = {
  CUSTOMER: 760, LEAD: 820, LEADCONVERT: 600, INSTSETTLE: 900,
  INSTDELIVER: 820, INSTCANCEL: 820, STUDIOEXP: 820, FUNDRECON: 820,
  FUNDRELEASE: 600, FUNDCLEAR: 520,
};

export const ModalCancelContext = createContext<(() => void) | undefined>(undefined);
export const H5ActionFooterContext = createContext(false);

export type BusinessActionModalProps = ModalProps & {
  size?: "full" | "compact";
  layoutScope?: string;
  desktopMinWidth?: DesktopWidth;
  h5Sheet?: H5SheetMode;
  fieldCount?: number;
  h5FooterAction?: ReactNode;
  h5Card?: boolean;
  /** 新建样式也供独立管理登记与明细表单的组合弹窗使用。 */
  h5Create?: boolean;
  /** 分区卡片包含新建样式、折叠按钮和独立的明细区。 */
  h5FormCards?: boolean;
  /** 仅桌面登记弹窗使用，保留业务自定义按钮和 antd 默认按钮的行为。 */
  desktopPresentation?: DesktopPresentation;
};

/**
 * 业务操作弹窗统一外壳。
 *
 * 建单、库存、资金、返点和分期操作都使用同一套弹窗壳，避免某个入口
 * 只复用了表单间距，却漏掉拖拽、缩放、滚动和窄屏适配。
 */
export function BusinessActionModal({
  title,
  size = "full",
  fieldCount,
  desktopMinWidth,
  layoutScope,
  h5Sheet,
  width,
  wrapClassName,
  modalRender,
  h5FooterAction,
  h5Card = false,
  h5Create = false,
  h5FormCards = false,
  desktopPresentation,
  footer,
  ...props
}: BusinessActionModalProps) {
  const { children, onCancel: cancel, maskClosable = false, ...restProps } = props;
  const busy = Boolean(props.confirmLoading || props.cancelButtonProps?.disabled);
  const onCancel = busy ? undefined : cancel;
  const mobile = useH5Viewport();
  const cards = mobile && h5FormCards;
  const create = mobile && (h5Create || cards);
  const mobileTitle = create && typeof title === "string" && desktopPresentation?.icon
    ? <><span className="h5-create-form__icon" aria-hidden>{desktopPresentation.icon}</span>{title}</>
    : title;
  const open = props.open;
  const { data: layouts } = useScopedReference("formSections", open ? layoutScope : undefined,
    orderFormFieldsApi.deviceLayouts, undefined);
  const compactWidth = wrapClassName?.includes("registration-design")
    ? compactWidths[layoutScope ?? ""] ?? (wrapClassName.includes("compact-party-link") ? 600
      : wrapClassName.includes("studio-delete-modal") ? 520 : undefined)
    : undefined;
  const pc = desktopModal(fieldCount, size === "compact", desktopMinWidth, layouts?.pc, width ?? compactWidth);
  const [maximized, setMaximized] = useState(false);
  const expandable = !mobile && (pc.expandable || Boolean(desktopPresentation?.maximize)) && !modalRender;
  useEffect(() => { if (!open || !expandable) setMaximized(false); }, [open, expandable]);
  const styleExistingFooter = useContext(H5ActionFooterContext);
  const hasH5Footer = h5FooterAction != null || ((styleExistingFooter || h5Card || cards) && footer !== null);
  const instanceClass = `business-action-modal--${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const mergedWrapClassName = [
    "adaptive-business-modal", "business-registration-modal", instanceClass, wrapClassName,
    !mobile && compactWidth != null && "compact-registration-design",
    create && "h5-create-form", cards && "h5-form-cards",
    ...(mobile ? h5Modal(layouts?.h5, h5Sheet ?? size === "compact", h5Card || cards, hasH5Footer) : pc.classes),
    expandable && maximized && "pc-modal-expanded",
  ].filter(Boolean).join(" ");
  const resolvedWidth = mobile ? "100%" : pc.width;
  // 端别切换保留同一个 React 子树，避免重挂载字段丢失未提交的状态。
  const renderModal = modalRender ?? ((modal: ReactNode) => (
    <ResizableModal disabled={mobile || maximized}>
      {modal}
      {expandable && <DesktopMaximize expanded={maximized} toggle={() => setMaximized(value => !value)} />}
    </ResizableModal>
  ));

  const restoreFocus = useOverlayFocusReturn(Boolean(open));
  const contentRoot = useRef<HTMLDivElement | null>(null);
  useH5AdaptiveSheet(contentRoot, !!open && mergedWrapClassName.includes("h5-sheet-adaptive"));
  const resetLayout = useCallback((content: HTMLDivElement | null) => {
    const modal = content?.closest<HTMLElement>(".ant-modal");
    if (!modal) return;
    modal.style.removeProperty("position");
    modal.style.removeProperty("left");
    modal.style.removeProperty("top");
    modal.style.removeProperty("margin");
    modal.style.removeProperty("transform");
    modal.style.removeProperty("--resizable-modal-width");
    modal.style.removeProperty("--resizable-modal-height");
    // 建单外壳的宽度规则读取该变量并带有 !important；仅设置 Modal 的 width 属性会被
    // 默认宽度覆盖，因此打开时必须把字段数量计算出的宽度同步给变量。
    if (typeof resolvedWidth === "number") modal.style.setProperty("--resizable-modal-width", `${resolvedWidth}px`);
    else if (typeof resolvedWidth === "string" && resolvedWidth !== "100%") modal.style.setProperty("--resizable-modal-width", resolvedWidth);
    // 新弹窗始终从顶部开始：antd Modal 默认不销毁内容（destroyOnClose=false），
    // 上一弹窗滚动过的 .ant-modal-body 会被复用，导致新弹窗承接旧滚动位置（P2-194）。
    const modalBody = modal.querySelector<HTMLElement>(".ant-modal-body");
    if (modalBody) modalBody.scrollTop = 0;
  }, [resolvedWidth]);
  const setContentRoot = useCallback((node: HTMLDivElement | null) => {
    contentRoot.current = node;
    // Portal 可能在打开后的后续渲染才挂载，挂载时也要初始化本弹窗。
    if (node && open) resetLayout(node);
  }, [open, resetLayout]);
  useEffect(() => {
    if (open) resetLayout(contentRoot.current);
  }, [open, resetLayout]);

  // L262：内嵌浮层（下拉/日期选择器等）打开时，Esc 应先关浮层，而非直接触发弹窗
  // onCancel（否则会误弹「放弃确认」并可能关闭整个表单弹窗）。
  // 做法：关闭 antd Modal 自带的 Esc→onCancel（keyboard=false），改由本组件自己判定——
  // 有浮层打开则放行（让内部组件自己关浮层），无浮层才手动 onCancel。
  //
  // 监听位置：antd 打开弹窗时把焦点放在对话框容器上（不在内容根 div 内），页脚按钮、
  // 关闭按钮同样在内容根之外。若只在内容根监听，用户不点进任何字段直接按 Esc 毫无反应。
  // 因此改为 document 级捕获监听，覆盖「焦点在对话框任意位置」的情况。
  //
  // 只让「最上层弹窗」响应：多层弹窗（如返点弹窗内再开编辑弹窗）时，焦点可能还停在
  // 底层的触发按钮上；若底层照常响应，就会「按 Esc 关掉的是下面那层」。
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 有浮层：交给内部组件自行处理 Esc（关浮层）
      if (hasOpenPopup()) return;
      const mine = document.querySelector<HTMLElement>(`.${instanceClass}`);
      if (!mine) return; // 本弹窗还没挂到 DOM，不该由它响应
      // 不是最上层弹窗：让上层处理，避免「关掉下面那层」
      if (topOverlay() !== mine) return;
      // antd 的 ModalProps 将 onCancel 事件窄化为鼠标事件；这里实际来自键盘。
      // 回调只需要收到一次取消通知，不依赖事件类型。
      onCancelRef.current?.({} as ReactMouseEvent<HTMLButtonElement>);
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open, instanceClass]);

  return (
    // autoInsertSpace 已在 main.tsx 全局 ConfigProvider 统一关闭，此处不再局部重复包裹。
    <ModalCancelContext.Provider value={onCancel as (() => void) | undefined}>
      <Modal
        {...restProps}
        afterClose={() => {
          restProps.afterClose?.();
          restoreFocus();
        }}
        afterOpenChange={restProps.afterOpenChange ?? (mobile ? undefined : (visible) => {
          if (visible) focusFirstModalField(contentRoot.current?.querySelector<HTMLElement>(".business-registration-form") ?? null);
        })}
        keyboard={false}
        maskClosable={!busy && maskClosable}
        closable={busy ? false : props.closable}
        footer={mobile ? h5FooterAction ?? footer : desktopFooter(footer, desktopPresentation)}
        onCancel={onCancel}
        title={mobile || title == null ? mobileTitle : <OverlayTitle icon={desktopPresentation?.icon ?? <FormOutlined />}>
          <span className="resizable-modal__drag-handle">{title}</span>
        </OverlayTitle>}
        width={resolvedWidth}
        wrapClassName={mergedWrapClassName}
        modalRender={renderModal}
      >
        <div ref={setContentRoot} className="business-action-modal__content">
          <DeviceLayoutContext.Provider value={mobile ? layouts?.h5 : layouts?.pc}>
            <H5CreateContext.Provider value={create}>
              <H5FormCardsContext.Provider value={cards}>{children}</H5FormCardsContext.Provider>
            </H5CreateContext.Provider>
          </DeviceLayoutContext.Provider>
        </div>
      </Modal>
    </ModalCancelContext.Provider>
  );
}
