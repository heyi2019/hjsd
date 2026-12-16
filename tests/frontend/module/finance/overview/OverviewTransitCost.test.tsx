import { overviewMetrics } from "@fixtures/shared/api/api-responses";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePoolResources } from "@/finance/overview/usePoolResources";
import { poolsApi } from "@/shared/api/pools.api";

vi.mock("@/shared/api/pools.api", () => ({ poolsApi: { overview: vi.fn() } }));
const summary = { items: [], available: "1100.10", deposit_held: "200.20", ...overviewMetrics("1234.50"), in_transit_cost: "1234.50", total_funds: "2534.80" };

describe("资金总览汇总", () => {
  it("显示服务端统一返回的各项金额", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce(summary);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.overview).toEqual(summary);
    expect(result.current.fundsReady).toBe(true);
  });

  it("读取失败后可重新加载", async () => {
    vi.mocked(poolsApi.overview).mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce(summary);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.fundsError?.message).toContain("读取失败");
    expect(result.current.fundsReady).toBe(false);
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.overview?.total_funds).toBe("2534.80");
    expect(result.current.fundsError).toBeNull();
  });

  it.each(["available", "deposit_held", "in_transit_cost", "installment_occupied", "total_funds"] as const)("汇总缺少 %s 时拒绝显示", async (field) => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ ...summary, [field]: null } as never);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.fundsReady).toBe(false);
    expect(result.current.fundsError?.message).toContain("汇总数据不完整");
  });

  it("账户明细金额缺失时拒绝显示不完整数据", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ ...summary, items: [{ pool_id: 1, pool_code: "A", pool_name: "账户", pool_type: "OPERATING", status: "ACTIVE", is_default: false, note: null, income: "10", expense: "0", transfer_in: "0", transfer_out: "0", cash_balance: "10", available: null, deposit_held: "0" }] } as never);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.fundsReady).toBe(false);
    expect(result.current.fundsError?.message).toContain("汇总数据不完整");
  });

  it("账户状态缺失时拒绝使用异常账户", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ ...summary, items: [{ pool_id: 1, pool_code: "A", pool_name: "账户", pool_type: "OTHER", is_default: false, note: null, income: "10", expense: "0", transfer_in: "0", transfer_out: "0", cash_balance: "10", available: "10", deposit_held: "0" }] } as never);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.fundsReady).toBe(false);
    expect(result.current.fundsError?.message).toContain("汇总数据不完整");
  });
  it("重复账户编号时拒绝使用异常汇总", async () => {
    const item = { pool_id: 1, pool_code: "A", pool_name: "账户", pool_type: "OTHER", status: "ACTIVE", is_default: false, note: null, income: "10", expense: "0", transfer_in: "0", transfer_out: "0", cash_balance: "10", available: "10", deposit_held: "0" };
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ ...summary, items: [item, item] });
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.fundsReady).toBe(false);
    expect(result.current.fundsError?.message).toContain("汇总数据不完整");
  });

  it("过期请求不能覆盖新汇总", async () => {
    let finish!: (value: typeof summary) => void;
    vi.mocked(poolsApi.overview).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ ...summary, total_funds: "3000.00" });
    const { result } = renderHook(() => usePoolResources());
    let old!: Promise<void>;
    act(() => { old = result.current.loadPools(); });
    await act(async () => { await result.current.loadPools(); });
    await act(async () => { finish(summary); await old; });
    expect(result.current.overview?.total_funds).toBe("3000.00");
  });
});
