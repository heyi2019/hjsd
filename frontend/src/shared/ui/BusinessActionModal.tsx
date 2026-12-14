import "@h5/shared/ui/H5ActionCard.css";
import { FormOutlined, InfoCircleOutlined } from "@ant-design/icons";
import { Modal, type ModalProps } from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { ResizableModal } from "./AdaptiveFormGrid/ResizableModal";
import { OverlayTitle } from "./OverlayTitle";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./BusinessActionModal.css";

/** Esc 时若这些浮层处于展开态，应先让它们自己处理（关浮层），不关闭弹窗。 */
const NESTED_OVERLAY_SELECTOR =
  ".ant-select-open, .ant-picker-open, .ant-cascader-open, .ant-dropdown:not(.ant-dropdown-hidden), .ant-popover:not(.ant-popover-hidden)";

/** 焦点归还：最近聚焦的「稳定」元素（不在临时浮层内）。
 *  下拉菜单项触发弹窗时，打开瞬间焦点停在菜单项，但菜单卸载后该节点消失，
 *  rc-dialog 的 focusTriggerAfterClose 因此失效、焦点落 body。
 *  此追踪器记录链路上的触发按钮（如「新建订单」），供弹窗关闭后补还。 */
let lastStableFocusedElement: HTMLElement | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    // 弹层/下拉内的焦点是临时的，不作为归还目标。
    if (el.closest(".ant-dropdown, .ant-select-dropdown, .ant-picker-dropdown, .ant-popover, .ant-modal")) return;
    lastStableFocusedElement = el;
  }, true);
}

/**
 * 把弹窗自身的 onCancel 下发给内部子组件（CompactActions 渲染「取消」用）。
 * 否则每个紧凑弹窗都得把 onCancel 手动透传一遍——既冗余又易漏。
 */
export const ModalCancelContext = createContext<(() => void) | undefined>(undefined);
export const H5ActionFooterContext = createContext(false);

export type BusinessActionModalProps = ModalProps & {
  size?: BusinessModalSize;
  fieldCount?: number;
  h5FooterAction?: ReactNode;
  h5Card?: boolean;
  /** 仅桌面登记弹窗使用，保留业务自定义按钮和 antd 默认按钮的行为。 */
  desktopPresentation?: { icon: ReactNode; hint?: string; addCancel?: boolean };
};

/**
 * 弹窗宽度优先按 fieldCount 取标准档位，无法统计字段数时再使用 size 默认值：
 *  - 1~5：520px；6~10：720px；11~15：900px；16~19：1080px；20+：1200px。
 *  - full（默认）：建单/售出/返点等完整表单。默认 1200 宽，PC 端操作靠右排列。
 *  - compact：只有 1~3 个字段的操作弹窗（重置密码、关闭工单、锁定账期 …）。
 *    520 宽，页脚按钮恢复语义宽度与标准控件高度——字段少的弹窗用满宽大按钮
 *    会出现「两个又长又高的按钮」，与表单体量严重不匹配。
 */
export type BusinessModalSize = "full" | "compact";
export type BusinessFieldLayout = "1x5" | "2x5" | "3x5" | "4x5" | "build-order";

function getBusinessFieldLayout(fieldCount?: number): BusinessFieldLayout | undefined {
  if (fieldCount === undefined || !Number.isFinite(fieldCount)) return undefined;
  if (fieldCount >= 20) return "build-order";
  if (fieldCount <= 5) return "1x5";
  if (fieldCount <= 10) return "2x5";
  if (fieldCount <= 15) return "3x5";
  return "4x5";
}

function getBusinessModalWidth(fieldCount?: number): number {
  if (fieldCount === undefined || !Number.isFinite(fieldCount)) return 1200;
  if (fieldCount <= 5) return 520;
  if (fieldCount <= 10) return 720;
  if (fieldCount <= 15) return 900;
  if (fieldCount < 20) return 1080;
  return 1200;
}

/** 只在焦点仍停在 rc-dialog 的起始占位元素时接管，避免打断已开始的输入。 */
function focusRegistrationField(root: HTMLElement | null) {
  const form = root?.querySelector<HTMLElement>(".business-registration-form");
  if (!form || form.closest(".ant-modal")?.firstElementChild !== document.activeElement) return;

  const fields = form.querySelectorAll<HTMLElement>("input, textarea, select, [contenteditable='true']");
  for (const field of fields) {
    if (field.tabIndex < 0 || field.matches(":disabled, input[type=hidden], input[type=button], input[type=submit]")) continue;
    if (field.closest("[hidden], [inert], [aria-hidden=true], [aria-disabled=true]")) continue;
    // Ant Select 的非搜索模式也通过只读 combobox 接收键盘操作。
    if (field.matches("[readonly]:not([role=combobox])")) continue;
    if (field.checkVisibility && !field.checkVisibility({ visibilityProperty: true })) continue;
    field.focus({ preventScroll: true });
    if (document.activeElement === field) {
      field.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }
  }
}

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
  width,
  wrapClassName,
  modalRender,
  h5FooterAction,
  h5Card = false,
  desktopPresentation,
  footer,
  ...props
}: BusinessActionModalProps) {
  const { children, onCancel, ...restProps } = props;
  const mobile = useH5Viewport();
  const desktop = mobile ? undefined : desktopPresentation;
  const styleExistingFooter = useContext(H5ActionFooterContext);
  let resolvedFooter = mobile && h5FooterAction != null ? h5FooterAction : footer;
  if ((desktop?.hint || desktop?.addCancel) && footer !== null) {
    resolvedFooter = (origin, controls) => (
      <>
        {desktop.hint && <span className="desktop-form-dialog__hint"><InfoCircleOutlined aria-hidden />{desktop.hint}</span>}
        {desktop.addCancel && footer !== undefined && <controls.CancelBtn />}
        {typeof footer === "function" ? footer(origin, controls) : footer ?? origin}
      </>
    );
  }
  const hasH5Footer = mobile && (h5FooterAction != null || ((styleExistingFooter || h5Card) && footer !== null));
  // 每个实例一个稳定标记类，用于在 Esc 处理器里定位「本弹窗自己的 .ant-modal-wrap」。
  // 不能用内容根 ref 反查：antd 的弹窗内容要等入场后才挂载，effect 首次执行时 ref 还是空的，
  // 反查会拿到 undefined，最上层判定整段失效（表现为 Esc 把下面那层也关掉）。
  const instanceClass = `business-action-modal--${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const fieldLayout = getBusinessFieldLayout(fieldCount);
  const titleNode: ReactNode = typeof title === "string"
    ? <span className="resizable-modal__drag-handle">{title}</span>
    : title;
  const mergedWrapClassName = [
    "adaptive-business-modal",
    "business-registration-modal",
    !mobile ? "desktop-business-modal desktop-form-dialog" : null,
    hasH5Footer ? "h5-action-footer" : null,
    mobile && h5Card ? "h5-action-card" : null,
    instanceClass,
    fieldLayout ? `business-form-layout-${fieldLayout}` : null,
    size === "compact" ? "compact-form-modal" : null,
    wrapClassName,
  ]
    .filter(Boolean)
    .join(" ");
  const resolvedWidth = width ?? (
    fieldCount === undefined
      ? size === "compact" ? 520 : 1200
      : getBusinessModalWidth(fieldCount)
  );
  const renderModal = modalRender ?? ((modal: ReactNode) => (
    <ResizableModal>
      {modal}
    </ResizableModal>
  ));

  const open = props.open;
  // 焦点归还兜底：rc-dialog 自带 focusTriggerAfterClose 记录「打开瞬间焦点」，但由下拉菜单项
  // 触发时焦点在菜单项上，菜单卸载后该节点消失 → 归还失败、焦点留 body（实测）。
  // 修法：模块级追踪「最近聚焦的非浮层元素」（菜单链路里是触发按钮，稳定不卸载）；
  // 本组件多为条件渲染（关闭即卸载），故在 unmount cleanup 里归还——此时目标仍在 DOM。
  // 延时一帧让 antd 自身的归还先执行，避免抢焦点。
  useEffect(() => {
    const target = lastStableFocusedElement;
    return () => {
      if (!target?.isConnected) return;
      window.setTimeout(() => {
        const active = document.activeElement;
        // 仅焦点确实丢失（body / 空）时补还；antd 正常归还成功则不抢。
        if (active === document.body || active === null) {
          target.focus({ preventScroll: true });
        }
      }, 0);
    };
  }, []);
  const contentRoot = useRef<HTMLDivElement | null>(null);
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
    modal.style.setProperty("--resizable-modal-width", `${resolvedWidth}px`);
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
      if (document.querySelector(NESTED_OVERLAY_SELECTOR)) return;
      const mine = document.querySelector<HTMLElement>(`.${instanceClass}`);
      if (!mine) return; // 本弹窗还没挂到 DOM，不该由它响应
      // 不是最上层弹窗：让上层处理，避免「关掉下面那层」
      const stacked = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-wrap"))
        .filter((node) => getComputedStyle(node).display !== "none");
      const topmost = stacked[stacked.length - 1];
      if (topmost && topmost !== mine) return;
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
        afterOpenChange={restProps.afterOpenChange ?? (mobile ? undefined : (visible) => {
          if (visible) focusRegistrationField(contentRoot.current);
        })}
        keyboard={false}
        footer={resolvedFooter}
        onCancel={onCancel}
        title={titleNode == null ? titleNode : <OverlayTitle icon={desktop?.icon ?? <FormOutlined />}>{titleNode}</OverlayTitle>}
        width={resolvedWidth}
        wrapClassName={mergedWrapClassName}
        modalRender={renderModal}
      >
        <div ref={setContentRoot} className="business-action-modal__content">
          {children}
        </div>
      </Modal>
    </ModalCancelContext.Provider>
  );
}
