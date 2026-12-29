import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { CompactActions } from "@/shared/ui/CompactActions";
import { Select } from "@/shared/ui/Select";
import { H5DrawerHeader } from "@h5/shared/ui/H5Navigation";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { h5Modal } from "@h5/shared/ui/modals/H5Modal";
import { useH5ModalSwipe } from "@h5/shared/hooks/useH5ModalSwipe";
import { DatePicker } from "antd";

// 本文件局部覆盖 rc-motion：尊重传入的 visible（open=false 时弹层真正卸载），
// 使 antd Select 下拉「打开/关闭」在 jsdom 中可被观测（否则落到全局 motion-stub 的
// 强制 visible:true，弹层永远残留，无法判定「下拉是否已关」）。
// 打开的 Modal/下拉仍按 open=true 渲染内容，不影响其余用例。
vi.mock("rc-motion", async () => {
  const React = await import("react");
  const CSSMotion = React.forwardRef<unknown, any>(function CSSMotion(
    { children, visible, ...rest },
    ref,
  ) {
    const isVisible = visible !== undefined ? Boolean(visible) : true;
    if (!isVisible) return null;
    const content =
      typeof children === "function"
        ? children({ ...rest, visible: true }, ref)
        : children;
    if (React.isValidElement(content) && ref) {
      return React.cloneElement(content as React.ReactElement<any>, { ref });
    }
    return (content ?? null) as React.ReactNode;
  });
  const CSSMotionList = React.forwardRef<unknown, any>(function CSSMotionList(props, _ref) {
    const { keys = [], children, className, style } = props;
    const parsed = (Array.isArray(keys) ? keys : []).map((k: any) =>
      k && typeof k === "object" ? k : { key: k },
    );
    const items = parsed.map((item: any, index: number) => {
      const nodeRef = React.createRef<unknown>();
      const rendered =
        typeof children === "function"
          ? children({ ...item, index }, nodeRef)
          : children;
      return (
        <React.Fragment key={item?.key ?? index}>
          {rendered ?? null}
        </React.Fragment>
      );
    });
    return <div className={className} style={style}>{items}</div>;
  });
  const Provider = ({ children }: { children?: React.ReactNode }) => children ?? null;
  return { CSSMotion, CSSMotionList, Provider, default: CSSMotion };
});

describe("BusinessActionModal", () => {
  it.each([false, true])("普通弹窗标题仅展示一个业务图标并保留可访问名称，手机模式 %s", (mobile) => {
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({ ...window.matchMedia(""), matches: mobile });
    try {
      renderLight(<BusinessActionModal open title="登记退款" desktopPresentation={{ icon: <svg data-icon="rollback" /> }} />);
      const dialog = screen.getByRole("dialog", { name: "登记退款" });
      const icons = dialog.querySelectorAll(".ant-modal-title svg");
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute("data-icon", "rollback");
      expect(icons[0].closest('[aria-hidden="true"]')).not.toBeNull();
    } finally {
      media.mockRestore();
    }
  });

  it("H5 自定义标题保留自带图标，不重复插入桌面图标", () => {
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({ ...window.matchMedia(""), matches: true });
    try {
      renderLight(<BusinessActionModal open h5Card
        title={<span><svg aria-hidden data-icon="custom" />编辑团队</span>}
        desktopPresentation={{ icon: <svg data-icon="team" /> }} />);
      const dialog = screen.getByRole("dialog", { name: "编辑团队" });
      const icons = dialog.querySelectorAll(".ant-modal-title svg");
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute("data-icon", "custom");
    } finally {
      media.mockRestore();
    }
  });

  it("H5 旧全屏与底部配置都按高度定位，保留表单列数", () => {
    for (const mode of ["full", "sheet"] as const) {
      const classes = h5Modal({ device: "h5", mode, columns: 2, sections: {} }, true, false);
      expect(classes).toContain("h5-sheet-adaptive");
      expect(classes).toContain("h5-modal-columns-2");
      expect(classes).not.toContain("h5-modal-full");
    }
  });

  it("H5 普通表单、紧凑表单、功能窗与确认框低于可视高度三分之一居中，达到时贴底", async () => {
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({ ...window.matchMedia(""), matches: true });
    let available = 900;
    let height = 299;
    const viewport = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(available);
    const panel = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    const resize = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) {}
      observe() { resize.add(this.callback); }
      unobserve() {}
      disconnect() { resize.delete(this.callback); }
    });
    try {
      renderLight(<>
        <BusinessActionModal open title="常规表单" />
        <BusinessActionModal open title="重置密码" size="compact" />
        <FeatureModal open presentation="notice" centered title="通知" />
        <FeatureModal open presentation="editor" title="编辑" />
        <FeatureModal open presentation="detail" title="详情" />
        <FeatureModal open presentation="workspace" title="工具" />
        <ConfirmDialog open title="二次确认" onCancel={vi.fn()} onConfirm={vi.fn()} />
      </>);
      const wraps = screen.getAllByRole("dialog").map(dialog => dialog.closest(".ant-modal-wrap"));
      expect(wraps).toHaveLength(7);
      const positions = () => wraps.map(wrap => wrap?.hasAttribute("data-centered"));
      await waitFor(() => expect(positions()).toEqual(Array(7).fill(true)));
      for (const [content, visible, centered] of [[300, 900, false], [301, 900, false],
        [150, 900, true], [150, 420, false], [150, 900, true]] as const) {
        height = content;
        available = visible;
        viewport.mockReturnValue(available);
        resize.forEach(update => update());
        expect(positions()).toEqual(Array(7).fill(centered));
      }
    } finally {
      media.mockRestore();
      viewport.mockRestore();
      panel.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("菜单打开的弹窗每次关闭后都将焦点归还当次入口", async () => {
    const panel = (open: boolean) => <>
      <button>第一行运营</button>
      <button>第二行运营</button>
      <div className="ant-dropdown"><button>寄售上架</button></div>
      <BusinessActionModal open={open} title="登记寄售" focusTriggerAfterClose={false}>
        <input aria-label="平台" />
      </BusinessActionModal>
    </>;
    const view = renderLight(panel(false));
    for (const label of ["第一行运营", "第二行运营"]) {
      const trigger = screen.getByText(label);
      trigger.focus();
      screen.getByText("寄售上架").focus();
      view.rerender(panel(true));
      screen.getByLabelText("平台").focus();
      view.rerender(panel(false));
      await waitFor(() => expect(trigger).toHaveFocus());
    }
  });

  it("手机右滑全屏抽屉通过自定义顶栏返回", () => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({ ...base, matches: true });
    const back = vi.fn();
    function Drawer() {
      useH5ModalSwipe();
      return <div className="ant-drawer">
        <div className="ant-drawer-header"><H5DrawerHeader title="合约详情" parentLabel="分期与回款" onBack={back} /></div>
        <div>合约正文</div>
      </div>;
    }
    try {
      renderLight(<Drawer />);
      const area = screen.getByText("合约正文");
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 40, clientY: 110 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 260, clientY: 110 }] });
      expect(back).toHaveBeenCalledTimes(1);
    } finally {
      media.mockRestore();
    }
  });

  it("手机右滑只关闭最上层弹窗，表格横向滑动不关闭", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const outerCancel = vi.fn();
    const innerCancel = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler />
        <BusinessActionModal open title="外层" onCancel={outerCancel}><div>外层内容</div></BusinessActionModal>
        <BusinessActionModal open title="内层" onCancel={innerCancel}>
          <div data-testid="swipe-area">滑动区域</div>
          <div data-testid="swipe-table" style={{ overflowX: "auto" }}>表格</div>
        </BusinessActionModal>
      </>);
      const swipe = (element: HTMLElement) => {
        fireEvent.touchStart(element, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
        fireEvent.touchEnd(element, { changedTouches: [{ identifier: 1, clientX: 150, clientY: 105 }] });
      };
      const table = screen.getByTestId("swipe-table");
      Object.defineProperty(table, "scrollWidth", { value: 600 });
      Object.defineProperty(table, "clientWidth", { value: 200 });
      swipe(table);
      expect(innerCancel).not.toHaveBeenCalled();
      const area = screen.getByTestId("swipe-area");
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 150, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 30, clientY: 105 }] });
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 150, clientY: 200 }] });
      expect(innerCancel).not.toHaveBeenCalled();
      swipe(screen.getByTestId("swipe-area"));
      expect(innerCancel).toHaveBeenCalledTimes(1);
      expect(outerCancel).not.toHaveBeenCalled();
    } finally {
      matchMedia.mockRestore();
    }
  });

  it("手机弹窗输入内容、调整触摸手势后单指右滑关闭", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const onCancel = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler /><BusinessActionModal open title="触摸边界" onCancel={onCancel}>
        <div data-testid="gesture-area">滑动区域</div><input aria-label="输入内容" />
      </BusinessActionModal></>);
      const area = screen.getByTestId("gesture-area");
      const start = { identifier: 1, clientX: 30, clientY: 100 };
      const end = { identifier: 1, clientX: 160, clientY: 105 };
      const second = { identifier: 2, clientX: 50, clientY: 100 };

      fireEvent.touchStart(area, { touches: [start, second] });
      fireEvent.touchEnd(area, { changedTouches: [end] });
      expect(onCancel).not.toHaveBeenCalled();

      fireEvent.touchStart(area, { touches: [start] });
      fireEvent.touchMove(area, { touches: [start, second] });
      fireEvent.touchEnd(area, { changedTouches: [end] });
      expect(onCancel).not.toHaveBeenCalled();

      fireEvent.touchStart(area, { touches: [start] });
      fireEvent.touchCancel(area, { changedTouches: [start] });
      fireEvent.touchEnd(area, { changedTouches: [end] });
      expect(onCancel).not.toHaveBeenCalled();

      // 先上下浏览表单，手指回到原高度并向右偏移后松开。
      fireEvent.touchStart(area, { touches: [start] });
      fireEvent.touchMove(area, { touches: [{ ...start, clientY: 180 }] });
      expect(fireEvent.touchMove(area, { touches: [end] })).toBe(true);
      fireEvent.touchEnd(area, { changedTouches: [end] });
      expect(onCancel).not.toHaveBeenCalled();

      const input = screen.getByRole("textbox", { name: "输入内容" });
      fireEvent.change(input, { target: { value: "填写内容" } });
      fireEvent.touchStart(input, { touches: [start] });
      fireEvent.touchMove(input, { touches: [end] });
      fireEvent.touchEnd(input, { changedTouches: [end] });
      expect(input).toHaveValue("填写内容");
      expect(onCancel).not.toHaveBeenCalled();

      fireEvent.touchStart(area, { touches: [start] });
      fireEvent.touchMove(area, { touches: [end] });
      fireEvent.touchEnd(area, { changedTouches: [end] });
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      matchMedia.mockRestore();
    }
  });

  it("下拉浮层打开时右滑不会关闭外层弹窗", async () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const user = userEvent.setup();
    const onCancel = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler /><BusinessActionModal open title="选择平台" onCancel={onCancel}>
        <div data-testid="gesture-area">滑动区域</div><Select placeholder="请选择平台" options={[{ value: "a", label: "平台甲" }]} />
      </BusinessActionModal></>);
      const surface = screen.getByTestId("gesture-area");
      fireEvent.touchStart(surface, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      await user.click(screen.getByText("请选择平台").closest(".ant-select-selector")!);
      fireEvent.touchEnd(surface, { changedTouches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      expect(onCancel).not.toHaveBeenCalled();
      expect(await screen.findByText("平台甲")).toBeInTheDocument();
      const area = screen.getByTestId("gesture-area");
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      fireEvent.touchMove(area, { touches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      expect(onCancel).not.toHaveBeenCalled();
      expect(screen.getByText("平台甲")).toBeInTheDocument();
    } finally { matchMedia.mockRestore(); }
  });

  it("提交中禁止关闭的弹窗不会因右滑退出", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const onCancel = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler /><BusinessActionModal open title="提交中" closable={false} confirmLoading onCancel={onCancel}>
        <div data-testid="gesture-area">滑动区域</div>
      </BusinessActionModal></>);
      const area = screen.getByTestId("gesture-area");
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      fireEvent.touchMove(area, { touches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      expect(onCancel).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "提交中" })).toBeInTheDocument();
    } finally { matchMedia.mockRestore(); }
  });

  it("日期选择器打开时右滑不会关闭外层弹窗", async () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const user = userEvent.setup();
    const onCancel = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler /><BusinessActionModal open title="选择日期" onCancel={onCancel}>
        <div data-testid="gesture-area">滑动区域</div><DatePicker placeholder="请选择日期" />
      </BusinessActionModal></>);
      await user.click(screen.getByPlaceholderText("请选择日期"));
      await waitFor(() => expect(document.querySelector(".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)")).toBeInTheDocument());
      const area = screen.getByTestId("gesture-area");
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      fireEvent.touchMove(area, { touches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      expect(onCancel).not.toHaveBeenCalled();
    } finally { matchMedia.mockRestore(); }
  });
  it("复用建单弹窗的完整可拖拽缩放外壳", () => {
    renderLight(
      <BusinessActionModal open title="资金收支" onCancel={() => undefined}>
        <div>内容</div>
      </BusinessActionModal>,
      { user: "admin" },
    );

    expect(document.querySelector(".adaptive-business-modal.business-registration-modal")).toBeTruthy();
    expect(document.querySelector(".resizable-modal__drag-handle")).toHaveTextContent("资金收支");
    expect(screen.getByText("内容")).toBeInTheDocument();
  });

  it("size=compact 追加紧凑表单类，且不再套用建单大弹窗尺寸", () => {
    const view = renderLight(
      <BusinessActionModal open size="compact" title="锁定账期" onCancel={() => undefined}>
        <CompactActions><button type="submit">确认</button></CompactActions>
      </BusinessActionModal>,
      { user: "admin" },
    );

    expect(document.querySelector(".adaptive-business-modal.business-registration-modal.compact-form-modal")).toBeTruthy();
    const modal = document.querySelector<HTMLElement>(".ant-modal");
    expect(modal?.style.width).toBe("520px");
    const cancel = screen.getByText("取消").closest("button");
    expect(cancel).toBeTruthy();
    expect(cancel!.textContent).toBe("取消");
    expect(cancel!.textContent).not.toContain(" ");
    view.rerender(<BusinessActionModal open size="compact" width={720} title="锁定账期" onCancel={() => undefined}>
      <CompactActions><button type="submit">确认</button></CompactActions>
    </BusinessActionModal>);
    expect(document.querySelector<HTMLElement>(".ant-modal")?.style.width).toBe("720px");
  });

  it.each([
    [2, "520px", "business-form-layout-1x5"],
    [7, "720px", "business-form-layout-2x5"],
    [12, "900px", "business-form-layout-3x5"],
    [17, "1080px", "business-form-layout-4x5"],
    [20, "1200px", "business-form-layout-build-order"],
  ])("按字段数量 %s 使用标准宽度 %s", (fieldCount, expectedWidth, fieldLayout) => {
    const view = renderLight(
      <BusinessActionModal open fieldCount={fieldCount} title="字段表单" onCancel={() => undefined}>
        <div>内容</div>
      </BusinessActionModal>,
      { user: "admin" },
    );

    const modal = document.querySelector<HTMLElement>(".ant-modal");
    expect(modal?.style.width).toBe(expectedWidth);
    expect(modal?.style.getPropertyValue("--resizable-modal-width")).toBe(expectedWidth);
    if (fieldLayout) expect(document.querySelector<HTMLElement>(".adaptive-business-modal")).toHaveClass(fieldLayout);
    if (fieldCount === 20) {
      view.rerender(<BusinessActionModal open fieldCount={21} title="建单表单" onCancel={() => undefined}><div>内容</div></BusinessActionModal>);
      expect(document.querySelector<HTMLElement>(".adaptive-business-modal")).toHaveClass("business-form-layout-build-order");
    }
  });

  it("P2-194：打开弹窗时重置 .ant-modal-body 滚动位置（避免承接上一弹窗旧滚动）", async () => {
    const { rerender } = renderLight(
      <BusinessActionModal open title="测试" onCancel={() => undefined}>
        <div style={{ height: 2000 }}>长内容</div>
      </BusinessActionModal>,
      { user: "admin" },
    );
    const body = () => document.querySelector<HTMLElement>(".ant-modal-body");
    // 弹窗已挂载：模拟上一弹窗滚动过，body 残留非零 scrollTop
    expect(body()).not.toBeNull();
    body()!.scrollTop = 150;
    expect(body()!.scrollTop).toBe(150);
    // 关闭再打开（destroyOnClose=false，body DOM 被复用）：open 由 false 切 true 触发
    // 重置副作用，把复用 body 的 scrollTop 归零（P2-194）。
    rerender(
      <BusinessActionModal open={false} title="测试" onCancel={() => undefined}>
        <div style={{ height: 2000 }}>长内容</div>
      </BusinessActionModal>,
    );
    rerender(
      <BusinessActionModal open title="测试" onCancel={() => undefined}>
        <div style={{ height: 2000 }}>长内容</div>
      </BusinessActionModal>,
    );
    await waitFor(() => expect(body()!.scrollTop).toBe(0));
  });

  it("打开第二个弹窗只重置自己的宽度和滚动位置", async () => {
    const { rerender } = renderLight(<>
      <BusinessActionModal open width={900} title="登记返点"><div>登记内容</div></BusinessActionModal>
      <BusinessActionModal open={false} width={520} title="编辑返点"><div>编辑内容</div></BusinessActionModal>
    </>);
    const outer = screen.getByRole("dialog", { name: "登记返点" });
    const outerModal = outer.closest<HTMLElement>(".ant-modal")!;
    const outerBody = outer.querySelector<HTMLElement>(".ant-modal-body")!;
    outerBody.scrollTop = 150;
    rerender(<>
      <BusinessActionModal open width={900} title="登记返点"><div>登记内容</div></BusinessActionModal>
      <BusinessActionModal open width={520} title="编辑返点"><div>编辑内容</div></BusinessActionModal>
    </>);
    const innerModal = screen.getByText("编辑内容").closest<HTMLElement>(".ant-modal")!;
    await waitFor(() => expect(innerModal.style.getPropertyValue("--resizable-modal-width")).toBe("520px"));
    expect(outerModal.style.getPropertyValue("--resizable-modal-width")).toBe("900px");
    expect(outerBody.scrollTop).toBe(150);
  });

  it("P2-262：内嵌下拉打开时按 Esc 先关下拉、不触发 onCancel（不误弹放弃确认）", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderLight(
      <BusinessActionModal open title="测试" onCancel={onCancel}>
        <Select
          options={[
            { value: "a", label: "选项A" },
            { value: "b", label: "选项B" },
          ]}
          placeholder="请选择"
        />
      </BusinessActionModal>,
      { user: "admin" },
    );

    // 打开下拉
    await user.click(screen.getByText("请选择").closest(".ant-select-selector")!);
    expect(await screen.findByText("选项A")).toBeInTheDocument();
    expect(document.querySelector(".ant-select-open")).not.toBeNull();

    // 下拉打开态按 Esc：应关闭下拉，但不触发弹窗 onCancel
    const selectInput = document.querySelector<HTMLElement>(".ant-select-selection-search-input")!;
    fireEvent.keyDown(selectInput, { key: "Escape", keyCode: 27, which: 27 });
    await waitFor(() => expect(document.querySelector(".ant-select-open")).toBeNull());
    expect(onCancel).not.toHaveBeenCalled();

    // 图片预览挂在弹窗外，Esc 只应交给预览层。
    const preview = document.createElement("div");
    preview.className = "ant-image-preview-wrap";
    document.body.appendChild(preview);
    try {
      fireEvent.keyDown(document, { key: "Escape", keyCode: 27 });
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      preview.remove();
    }

    // 下拉已关、无浮层时再按 Esc：应触发弹窗 onCancel
    const selectInputAfter = document.querySelector<HTMLElement>(".ant-select-selection-search-input")!;
    fireEvent.keyDown(selectInputAfter, { key: "Escape", keyCode: 27, which: 27 });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
