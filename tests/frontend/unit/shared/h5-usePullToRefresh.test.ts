import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePullToRefresh } from "@h5/shared/hooks/usePullToRefresh";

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
});
