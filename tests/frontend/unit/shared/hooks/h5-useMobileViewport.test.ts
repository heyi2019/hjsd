import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";

type ChangeListener = (event: { matches: boolean }) => void;

/**
 * 安装可控的 window.matchMedia 桩：返回的 mql 可被测试手动触发 change，
 * 以覆盖「视口跨断点实时切换」这一响应式核心路径。
 */
function installMatchMedia(initial: boolean) {
  let listener: ChangeListener | null = null;
  const mql = {
    matches: initial,
    media: "(max-width: 640px)",
    onchange: null,
    addEventListener: vi.fn((_type: string, cb: ChangeListener) => {
      listener = cb;
    }),
    removeEventListener: vi.fn(() => {
      listener = null;
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  const matchMedia = vi.fn().mockReturnValue(mql);
  window.matchMedia = matchMedia;
  return {
    matchMedia,
    addEventListener: mql.addEventListener,
    removeEventListener: mql.removeEventListener,
    fireChange(matches: boolean) {
      mql.matches = matches;
      listener?.({ matches });
    },
  };
}

describe("useH5Viewport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("matchMedia 命中移动端断点时返回 true", () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useH5Viewport());
    expect(result.current).toBe(true);
  });

  it("matchMedia 未命中时返回 false", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useH5Viewport());
    expect(result.current).toBe(false);
  });

  it("按页面开关启用和停用手机布局判定", () => {
    const media = installMatchMedia(true);
    const { result, rerender } = renderHook(enabled => useH5Viewport(enabled), { initialProps: false });
    expect(result.current).toBe(false);
    expect(media.matchMedia).not.toHaveBeenCalled();
    rerender(true);
    expect(result.current).toBe(true);
    rerender(false);
    expect(result.current).toBe(false);
  });

  it("视口跨断点时通过 change 事件实时同步判定", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useH5Viewport());
    expect(result.current).toBe(false);

    act(() => media.fireChange(true));
    expect(result.current).toBe(true);

    act(() => media.fireChange(false));
    expect(result.current).toBe(false);
  });

  it("多个 H5 消费者共享一次视口订阅，最后卸载时解除监听", () => {
    const media = installMatchMedia(false);
    const first = renderHook(() => useH5Viewport());
    const second = renderHook(() => useH5Viewport());
    expect(media.matchMedia).toHaveBeenCalledTimes(1);
    expect(media.addEventListener).toHaveBeenCalledTimes(1);

    act(() => media.fireChange(true));
    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(true);
    first.unmount();
    expect(media.removeEventListener).not.toHaveBeenCalled();

    act(() => media.fireChange(false));
    expect(second.result.current).toBe(false);
    second.unmount();
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
  });
});
