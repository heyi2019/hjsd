import { act, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePullToRefresh } from "@h5/shared/hooks/usePullToRefresh";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";

/** jsdom 无真实 TouchEvent，构造带 touches/changedTouches 的普通事件。 */
function dispatchTouch(type: "touchstart" | "touchmove" | "touchend", clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touch = { clientY, identifier: 1 };
  Object.defineProperty(event, "touches", {
    value: type === "touchend" ? [] : [touch],
  });
  Object.defineProperty(event, "changedTouches", {
    value: type === "touchend" ? [touch] : [],
  });
  document.dispatchEvent(event);
}

function pull(renderResult: { onRefresh: ReturnType<typeof vi.fn> }) {
  dispatchTouch("touchstart", 100);
  dispatchTouch("touchmove", 250); // dy=150 → 阻尼 75 ≥ 阈值 64
  dispatchTouch("touchend", 250);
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
      pull({ onRefresh });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("下拉不足阈值不触发", async () => {
    const onRefresh = vi.fn();
    renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => {
      dispatchTouch("touchstart", 100);
      dispatchTouch("touchmove", 150); // dy=50 → 阻尼 25 < 阈值
      dispatchTouch("touchend", 150);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("body 已滚动时下滑不拦截手势或触发刷新", async () => {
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
    } finally {
      document.body.scrollTop = 0;
    }
  });

  it("disabled 时不监听手势", async () => {
    const onRefresh = vi.fn();
    renderHook(() => usePullToRefresh({ onRefresh, disabled: true }));
    await act(async () => {
      pull({ onRefresh });
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("onRefresh 返回 Promise 时 refreshing 持续到结束", async () => {
    let resolve!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const { result } = renderHook(() => usePullToRefresh({ onRefresh }));
    await act(async () => {
      pull({ onRefresh });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      resolve();
    });
    expect(result.current.refreshing).toBe(false);
  });

  it("显示释放刷新时松手即可刷新", async () => {
    const onRefresh = vi.fn();
    render(createElement(H5PullToRefresh, { onRefresh, children: "列表" }));
    await act(async () => {
      dispatchTouch("touchstart", 100);
      dispatchTouch("touchmove", 200); // 阻尼后 50，提示已显示
    });
    expect(screen.getByText("释放刷新")).toBeInTheDocument();
    await act(async () => { dispatchTouch("touchend", 200); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("加载切换取消动画帧后，提示仍能收起并支持再次刷新", async () => {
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

  it("下拉中被禁用时立即收起提示", () => {
    const { result, rerender } = renderHook(({ disabled }) => usePullToRefresh({ onRefresh: vi.fn(), disabled }), { initialProps: { disabled: false } });
    act(() => { dispatchTouch("touchstart", 100); dispatchTouch("touchmove", 250); });
    expect(result.current.pullDistance).toBe(75);
    rerender({ disabled: true });
    expect(result.current.pullDistance).toBe(0);
  });

  it("刷新回调同步失败时也会恢复状态", async () => {
    const { result } = renderHook(() => usePullToRefresh({ onRefresh: () => { throw new Error("刷新失败"); } }));
    await act(async () => { pull({ onRefresh: vi.fn() }); });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.pullDistance).toBe(0);
  });
});
