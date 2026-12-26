// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useFinancePagination } from "@/finance/shared/useFinancePagination";

describe("资金分页", () => {
  it("资金分页卸载后旧回调不再发起请求", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { result, unmount } = renderHook(() => useFinancePagination<{ id: number }>(fetchPage));
    await act(async () => { await result.current.load(); });
    const { load, setPage } = result.current;
    unmount();
    await act(async () => { await load(); setPage(2, 10); });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it.each([
    { items: null, total: 1 },
    { items: [], total: -1 },
    { items: [], total: 1.5 },
  ])("资金分页数据不完整时提示错误并可重试", async (invalid) => {
    const fetchPage = vi.fn().mockResolvedValueOnce(invalid).mockResolvedValueOnce({ items: [{ id: 1 }], total: 1 });
    const { result } = renderHook(() => useFinancePagination<{ id: number }>(fetchPage));
    await act(async () => { await result.current.load(); });
    expect(result.current.ready).toBe(false);
    expect(result.current.error?.message).toBe("资金分页数据不完整，请重新加载");
    await act(async () => { await result.current.load(); });
    expect(result.current.ready).toBe(true);
    expect(result.current.items).toEqual([{ id: 1 }]);
    expect(result.current.error).toBeNull();
  });

  it("资金分页末页回退时也校验响应", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: 11 }], total: 11 })
      .mockResolvedValueOnce({ items: [], total: 10 })
      .mockResolvedValueOnce({ items: null, total: 10 });
    const { result } = renderHook(() => useFinancePagination<{ id: number }>(fetchPage));
    act(() => result.current.setPage(2, 10));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => { await result.current.load(); });
    expect(result.current.ready).toBe(false);
    expect(result.current.error?.message).toBe("资金分页数据不完整，请重新加载");
  });

  it("资金记录在末页回退期间继续减少时回到有效页", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: 21 }], total: 30 })
      .mockResolvedValueOnce({ items: [], total: 20 })
      .mockResolvedValueOnce({ items: [], total: 10 })
      .mockResolvedValueOnce({ items: [{ id: 1 }], total: 10 });
    const { result } = renderHook(() => useFinancePagination<{ id: number }>(fetchPage));
    act(() => result.current.setPage(3, 10));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => { await result.current.load(); });
    expect(result.current.paging).toMatchObject({ page: 1, total: 10 });
    expect(result.current.items).toEqual([{ id: 1 }]);
    expect(result.current.ready).toBe(true);
  });
});
