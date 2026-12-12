import { act, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePullToRefresh } from "@h5/shared/hooks/usePullToRefresh";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";

/** jsdom 无真实 TouchEvent，构造带 touches/changedTouches 的普通事件。 */
function dispatchTouch(type: "touchstart" | "touchmove" | "touchend", clientY: number, target: EventTarget = document, clientX = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touch = { clientX, clientY, identifier: 1 };
  Object.defineProperty(event, "touches", {
    value: type === "touchend" ? [] : [touch],
  });
  Object.defineProperty(event, "changedTouches", {
    value: type === "touchend" ? [touch] : [],
  });
  target.dispatchEvent(event);
  return event;
}

function pull(startY = 100) {
  dispatchTouch("touchstart", startY);
  dispatchTouch("touchmove", startY + 150); // dy=150 → 阻尼 75 ≥ 阈值 64
  dispatchTouch("touchend", startY + 150);
}

describe("usePullToRefresh", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  it("页面回顶下拉超过阈值时触发 onRefresh", async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => {
      pull(0);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("短距离下拉后松手收起提示，再次拉到阈值刷新", async () => {
    const onRefresh = vi.fn();
    renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => {
      dispatchTouch("touchstart", 100);
      dispatchTouch("touchmove", 150); // dy=50 → 阻尼 25 < 阈值
      dispatchTouch("touchend", 150);
    });
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => { pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("列表滚动时浏览内容，回顶后下拉刷新", async () => {
    const onRefresh = vi.fn();
    document.body.scrollTop = 300;
    try {
      renderHook(() => usePullToRefresh({ onRefresh }));
      const move = new Event("touchmove", { bubbles: true, cancelable: true });
      Object.defineProperty(move, "touches", { value: [{ clientY: 250, identifier: 1 }] });
      await act(async () => {
        dispatchTouch("touchstart", 100);
        document.dispatchEvent(move);
        dispatchTouch("touchend", 250);
      });
      expect(move.defaultPrevented).toBe(false);
      expect(onRefresh).not.toHaveBeenCalled();
      document.body.scrollTop = 0;
      await act(async () => { pull(); });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      document.body.scrollTop = 0;
    }
  });

  it("列表加载期间保留浏览手势，加载完成后下拉刷新", async () => {
    const onRefresh = vi.fn();
    const { rerender } = renderHook((disabled) => usePullToRefresh({ onRefresh, disabled }), { initialProps: true });
    await act(async () => {
      pull();
    });
    expect(onRefresh).not.toHaveBeenCalled();
    rerender(false);
    await act(async () => { pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("onRefresh 返回 Promise 时 refreshing 持续到结束", async () => {
    let resolve!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const { result } = renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => {
      pull();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      resolve();
    });
    expect(result.current.refreshing).toBe(false);
  });

  it("下拉刷新当前列表，另一列表保持原位", async () => {
    const refresh = vi.fn();
    const other = vi.fn();
    render(createElement("div", null,
      createElement(H5PullToRefresh, { onRefresh: refresh, children: createElement("span", null, "订单列表") }),
      createElement(H5PullToRefresh, { onRefresh: other, children: "库存列表" })));
    const list = screen.getByText("订单列表");
    for (const [from, to] of [[10, 335], [335, 10]]) {
      await act(async () => {
        dispatchTouch("touchstart", 150, list, from);
        expect(dispatchTouch("touchmove", 250, list, to).defaultPrevented).toBe(false);
        dispatchTouch("touchend", 250, list, to);
      });
      expect(refresh).not.toHaveBeenCalled();
      expect(screen.queryByText("释放刷新")).toBeNull();
    }
    await act(async () => {
      dispatchTouch("touchstart", 100, list, 100);
      dispatchTouch("touchmove", 220, list, 110);
      // 松手点比最后一帧更靠右，手势最终为横滑。
      dispatchTouch("touchend", 220, list, 300);
    });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => {
      dispatchTouch("touchstart", 100, list, 100);
      dispatchTouch("touchmove", 101, list, 103);
      expect(dispatchTouch("touchmove", 240, list, 120).defaultPrevented).toBe(true);
      dispatchTouch("touchend", 240, list, 120);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("显示释放刷新时松手即可刷新", async () => {
    const onRefresh = vi.fn();
    render(createElement(H5PullToRefresh, { onRefresh, children: "列表" }));
    const list = screen.getByText("列表");
    await act(async () => {
      dispatchTouch("touchstart", 100, list);
      dispatchTouch("touchmove", 200, list); // 阻尼后 50，提示已显示
    });
    expect(screen.getByText("释放刷新")).toBeInTheDocument();
    await act(async () => { dispatchTouch("touchend", 200, list); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("下拉刷新列表并在加载完成后继续刷新", async () => {
    let nextFrame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
    const flush = () => { for (const [id, callback] of frames) { frames.delete(id); callback(0); } };
    let resolve!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>((done) => { resolve = done; }));
    const { result, rerender } = renderHook(({ disabled }) => usePullToRefresh({ onRefresh, disabled }), { initialProps: { disabled: false } });
    act(() => { dispatchTouch("touchstart", 100); dispatchTouch("touchmove", 250); flush(); });
    expect(result.current.pullDistance).toBe(75);
    await act(async () => { dispatchTouch("touchend", 250); });
    rerender({ disabled: true });
    await act(async () => { resolve(); });
    act(flush);
    expect(result.current.pullDistance).toBe(0);
    rerender({ disabled: false });
    act(() => { dispatchTouch("touchstart", 100); dispatchTouch("touchmove", 250); flush(); });
    expect(result.current.pullDistance).toBe(75);
  });

  it("下拉途中切换加载状态后恢复列表刷新", async () => {
    const onRefresh = vi.fn();
    const { result, rerender } = renderHook(({ disabled }) => usePullToRefresh({ onRefresh, disabled }), { initialProps: { disabled: false } });
    act(() => { dispatchTouch("touchstart", 100); dispatchTouch("touchmove", 250); });
    expect(result.current.pullDistance).toBe(75);
    rerender({ disabled: true });
    expect(result.current.pullDistance).toBe(0);
    rerender({ disabled: false });
    await act(async () => { pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("列表刷新结束后再次下拉更新内容", async () => {
    const onRefresh = vi.fn().mockImplementationOnce(() => { throw new Error("刷新失败"); }).mockResolvedValue("更新完成");
    const { result } = renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => { pull(); });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.pullDistance).toBe(0);
    await act(async () => { pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(2);
    expect(result.current.refreshing).toBe(false);
  });
});
