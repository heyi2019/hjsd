import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePullToRefresh } from "@h5/shared/hooks/usePullToRefresh";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";

/** jsdom 无真实 TouchEvent，构造带 touches/changedTouches 的普通事件。 */
function dispatchTouch(type: "touchstart" | "touchmove" | "touchend", clientY: number, target: EventTarget, clientX = 0) {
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

function renderRefresh(options: Parameters<typeof usePullToRefresh>[0]) {
  let result: ReturnType<typeof usePullToRefresh>;
  function TestList(props: Parameters<typeof usePullToRefresh>[0]) {
    result = usePullToRefresh(props);
    return createElement("div", { ref: result.containerRef });
  }
  const mounted = render(createElement(TestList, options));
  const target = mounted.container.firstElementChild!;
  const touch = (type: Parameters<typeof dispatchTouch>[0], y: number) => dispatchTouch(type, y, target);
  return {
    get result() { return result; },
    rerender: (disabled: boolean) => mounted.rerender(createElement(TestList, { ...options, disabled })),
    touch,
    dispatch: (event: Event) => target.dispatchEvent(event),
    pull(startY = 100) {
      touch("touchstart", startY);
      touch("touchmove", startY + 150);
      touch("touchend", startY + 150);
    },
  };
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
    const list = renderRefresh({ onRefresh });
    await act(async () => {
      list.pull(0);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("短距离下拉后松手收起提示，再次拉到阈值刷新", async () => {
    const onRefresh = vi.fn();
    const list = renderRefresh({ onRefresh });
    await act(async () => {
      list.touch("touchstart", 100);
      list.touch("touchmove", 150); // dy=50 → 阻尼 25 < 阈值
      list.touch("touchend", 150);
    });
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => { list.pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("列表滚动时浏览内容，回顶后下拉刷新", async () => {
    const onRefresh = vi.fn();
    document.body.scrollTop = 300;
    try {
      const list = renderRefresh({ onRefresh });
      const move = new Event("touchmove", { bubbles: true, cancelable: true });
      Object.defineProperty(move, "touches", { value: [{ clientY: 250, identifier: 1 }] });
      await act(async () => {
        list.touch("touchstart", 100);
        list.dispatch(move);
        list.touch("touchend", 250);
      });
      expect(move.defaultPrevented).toBe(false);
      expect(onRefresh).not.toHaveBeenCalled();
      document.body.scrollTop = 0;
      await act(async () => { list.pull(); });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      document.body.scrollTop = 0;
    }
  });

  it("列表加载期间保留浏览手势，加载完成后下拉刷新", async () => {
    const onRefresh = vi.fn();
    const list = renderRefresh({ onRefresh, disabled: true });
    await act(async () => {
      list.pull();
    });
    expect(onRefresh).not.toHaveBeenCalled();
    list.rerender(false);
    await act(async () => { list.pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("onRefresh 返回 Promise 时 refreshing 持续到结束", async () => {
    let resolve!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const list = renderRefresh({ onRefresh });
    await act(async () => {
      list.pull();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(list.result.refreshing).toBe(true);

    await act(async () => {
      resolve();
    });
    expect(list.result.refreshing).toBe(false);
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
    const list = renderRefresh({ onRefresh });
    act(() => { list.touch("touchstart", 100); list.touch("touchmove", 250); flush(); });
    expect(list.result.pullDistance).toBe(75);
    await act(async () => { list.touch("touchend", 250); });
    list.rerender(true);
    await act(async () => { resolve(); });
    act(flush);
    expect(list.result.pullDistance).toBe(0);
    list.rerender(false);
    act(() => { list.touch("touchstart", 100); list.touch("touchmove", 250); flush(); });
    expect(list.result.pullDistance).toBe(75);
  });

  it("下拉途中切换加载状态后恢复列表刷新", async () => {
    const onRefresh = vi.fn();
    const list = renderRefresh({ onRefresh });
    act(() => { list.touch("touchstart", 100); list.touch("touchmove", 250); });
    expect(list.result.pullDistance).toBe(75);
    list.rerender(true);
    expect(list.result.pullDistance).toBe(0);
    list.rerender(false);
    await act(async () => { list.pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("列表刷新结束后再次下拉更新内容", async () => {
    const onRefresh = vi.fn().mockImplementationOnce(() => { throw new Error("刷新失败"); }).mockResolvedValue("更新完成");
    const list = renderRefresh({ onRefresh });
    await act(async () => { list.pull(); });
    expect(list.result.refreshing).toBe(false);
    expect(list.result.pullDistance).toBe(0);
    await act(async () => { list.pull(); });
    expect(onRefresh).toHaveBeenCalledTimes(2);
    expect(list.result.refreshing).toBe(false);
  });
});
