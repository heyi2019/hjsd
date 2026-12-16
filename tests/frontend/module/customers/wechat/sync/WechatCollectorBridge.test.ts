import { afterEach, expect, it, vi } from "vitest";
import { collectorBridge } from "@/shared/api/wechatCollector.api";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { verifyCollectorBridge: vi.fn(), issueCollectorGrant: vi.fn() } }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("本机助手不属于当前账号时，不签发授权码", async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ challenge: "a".repeat(43), proof: "proof" }) });
  vi.stubGlobal("fetch", fetcher);
  vi.mocked(wechatApi.verifyCollectorBridge).mockRejectedValue(new Error("账号不匹配"));
  await expect(collectorBridge.connect()).rejects.toThrow("账号不匹配");
  expect(wechatApi.issueCollectorGrant).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("唤起助手只传当前 ERP 地址，不包含账号或令牌", () => {
  let requested = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { requested = this.href; });
  collectorBridge.launch();
  expect(requested).toBe(`yiyouxuan-wechat://open?server=${encodeURIComponent(window.location.origin)}`);
});

it("助手启动后自动继续连接，取消等待时立即停止", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("离线")).mockResolvedValue({ ok: true, json: async () => ({ challenge: "a".repeat(43), proof: "proof" }) });
  vi.stubGlobal("fetch", fetcher);
  const controller = new AbortController();
  const connected = collectorBridge.waitUntilAvailable(controller.signal);
  await vi.advanceTimersByTimeAsync(1100);
  await expect(connected).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "离线" }), { status: 503 }));
  await expect(collectorBridge.command("session", "sync")).rejects.toThrow("ERP 暂时不可用");
  expect(fetcher).toHaveBeenCalledTimes(3);
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "助手授权已过期" }), { status: 401 }));
  await expect(collectorBridge.command("session", "job")).rejects.toThrow("重新授权");
  fetcher.mockRejectedValue(new TypeError("离线"));
  const cancelled = collectorBridge.waitUntilAvailable(controller.signal);
  const assertion = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await assertion;
});
