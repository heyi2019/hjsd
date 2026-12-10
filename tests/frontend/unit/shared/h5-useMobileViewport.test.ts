import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";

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
    fireChange(matches: boolean) {
      mql.matches = matches;
      listener?.({ matches });
    },
  };
}

describe("useMobileViewport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("matchMedia 命中移动端断点时返回 true", () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useMobileViewport());
    expect(result.current).toBe(true);
  });

  it("matchMedia 未命中时返回 false", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useMobileViewport());
    expect(result.current).toBe(false);
  });

  it("enabled=false 时恒返回 false，且不创建 matchMedia 监听", () => {
    const media = installMatchMedia(true);
    const { result } = renderHook(() => useMobileViewport(false));
    expect(result.current).toBe(false);
    expect(media.matchMedia).not.toHaveBeenCalled();
  });

  it("视口跨断点时通过 change 事件实时同步判定", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useMobileViewport());
    expect(result.current).toBe(false);

    act(() => media.fireChange(true));
    expect(result.current).toBe(true);

    act(() => media.fireChange(false));
    expect(result.current).toBe(false);
  });
});
