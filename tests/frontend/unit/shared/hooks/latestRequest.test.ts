import { describe, expect, it } from "vitest";
import { createKeyedLatestRequest, createLatestRequest } from "@/shared/hooks/useLatestRequest";

describe("异步请求生命周期", () => {
  it("新请求或主动关闭后，旧请求不再能更新界面", () => {
    const request = createLatestRequest();
    const first = request.start();
    const second = request.start();
    expect(request.isCurrent(first)).toBe(false);
    expect(request.isCurrent(second)).toBe(true);
    expect(request.current()).toBe(second);
    request.invalidate();
    expect(request.isCurrent(second)).toBe(false);
  });

  it("不同操作互不干扰", () => {
    const first = createLatestRequest();
    const second = createLatestRequest();
    const firstToken = first.start();
    const secondToken = second.start();
    first.invalidate();
    expect(first.isCurrent(firstToken)).toBe(false);
    expect(second.isCurrent(secondToken)).toBe(true);
  });

  it("按订单区分请求，刷新一单不会取消其他订单的结果", () => {
    const request = createKeyedLatestRequest<number>();
    const first = request.start(1);
    const other = request.start(2);
    const latest = request.start(1);
    expect(request.isCurrent(1, first)).toBe(false);
    expect(request.isCurrent(1, latest)).toBe(true);
    expect(request.isCurrent(2, other)).toBe(true);
    const snapshot = request.snapshot();
    request.invalidate(2);
    expect(snapshot.get(2)).toBe(other);
    expect(request.isCurrent(2, other)).toBe(false);
    expect(request.isCurrent(1, latest)).toBe(true);
  });

  it("仅读取过的对象版本在整体失效后不能继续使用", () => {
    const request = createKeyedLatestRequest<number>();
    const observed = request.current(42);
    const snapshot = request.snapshot();
    request.invalidateAll();
    expect(request.isCurrent(42, observed)).toBe(false);
    expect(snapshot.get(42)).toBe(observed);
    const next = request.start(42);
    expect(request.isCurrent(42, next)).toBe(true);
  });

  it("回收订单版本后重新读同一订单，旧令牌仍然失效", () => {
    const request = createKeyedLatestRequest<number>();
    const old = request.start(7);
    request.forget(7);
    expect(request.snapshot().has(7)).toBe(false);
    expect(request.isCurrent(7, old)).toBe(false);
    const latest = request.current(7);
    expect(request.isCurrent(7, latest)).toBe(true);
    expect(request.isCurrent(7, old)).toBe(false);
  });
});
