// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

// 在 jsdom 下用受控的 axios mock 验证 GET 缓存层三行为：
//  1) 并发去重：同一 GET 并发只发一次网络请求，调用方都拿到同一份数据；
//  2) 命中新鲜缓存：TTL 内再次 GET 前台瞬时返回缓存值（不阻塞网络）；
//  3) 写失效：POST 成功后清空 GET 缓存，下一次 GET 重新走网络拿到新值。
// 注意：client.ts 同时调用 axios.create 两次（api、transport），需按创建顺序区分实例。
vi.mock("axios", async (importOriginal) => {
  const original = await importOriginal<typeof import("axios")>();
  const { AxiosHeaders } = original;
  const instances: any[] = [];
  let callCount = 0;
  let wechatAccessRevoked = false;
  const transportRequest = async (config: any) => {
    callCount += 1;
    if (wechatAccessRevoked && String(config.url).startsWith("/wechat/")) throw new Error("微信权限已撤销");
    return {
      data: `NET-${callCount}`,
      status: 200,
      headers: {},
      config: { ...config, method: String(config.method || "get").toUpperCase() },
    };
  };
  const create = vi.fn((cfg: any) => {
    const reqHandlers: any[] = [];
    const resHandlers: any[] = [];
    const inst: any = {
      defaults: { baseURL: cfg?.baseURL, adapter: transportRequest },
      interceptors: {
        request: { use: (fn: any) => reqHandlers.push(fn) },
        response: { use: (fn: any) => resHandlers.push(fn) },
      },
      request: vi.fn(async (config: any) => {
        let cfg = { ...config, headers: new AxiosHeaders(config.headers) };
        for (const h of reqHandlers.slice().reverse()) cfg = (await h(cfg)) ?? cfg;
        let response: any;
        if (typeof cfg.adapter === "function") {
          response = await cfg.adapter(cfg);
        } else {
          response = await transportRequest(cfg);
        }
        let resp = response;
        for (const h of resHandlers) resp = (await h(resp)) ?? resp;
        return resp;
      }),
    };
    inst.get = (url: string, config: any = {}) => inst.request({ ...config, method: "get", url });
    instances.push(inst);
    return inst;
  });
  const apiDefault = {
    ...original.default,
    create,
    AxiosHeaders,
    __instances: instances,
    __getCallCount: () => callCount,
    __revokeWechatAccess: () => { wechatAccessRevoked = true; },
    __resetCalls: () => {
      callCount = 0;
      wechatAccessRevoked = false;
    },
  };
  return { ...original, default: apiDefault, create, __getCallCount: apiDefault.__getCallCount, __resetCalls: apiDefault.__resetCalls };
});

import axios from "axios";
import { loadTeamScope, resetTeamScope } from "@/shared/api/teamSelection";
import { createReferenceRecovery } from "@/shared/reload/connectionRecovery";
import { createEntryRead } from "@/shared/state/entryRead";
import { captureReadScope, capturePrefetch, peekFreshGet, ACCESS_TOKEN_KEY, checkBackendHealth, clearApiCache, currentUser, setDevUser } from "@/shared/api/client";
import { stocksApi } from "@/shared/api/stocks.api";
import { customersApi } from "@/shared/api/customers.api";
import { startPageLoadTiming } from "@/shared/lib/pageLoadTiming";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { peekReport, reportsApi } from "@/shared/api/reports.api";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { poolsApi } from "@/shared/api/pools.api";
import { wechatApi } from "@/shared/api/wechat.api";
import "@/shared/state/referenceDataEvents";

function apiInstance() {
  return (axios as any).__instances[0];
}

describe("GET 缓存层（并发去重 + SWR + 写失效）", () => {
  beforeEach(() => {
    clearApiCache();
    localStorage.removeItem("hj.dev-user");
    (axios as any).__resetCalls();
  });

  it("资金总览、流水、押金和对账合并在途读取，返回后再读必须重新校验", async () => {
    const transport = (axios as any).__instances[1];
    await listColumnsApi.all("FUND_POOLS");
    expect(transport.request).toHaveBeenLastCalledWith(expect.objectContaining({
      url: "/list-columns", withXSRFToken: false, params: { scope: "FUND_POOLS" },
    }));
    const params = { limit: 10, offset: 0 };
    for (const read of [
      () => poolsApi.overview(), () => cashflowsApi.list(params),
      () => depositsApi.page(params), () => reconciliationsApi.page(params),
    ]) {
      const [first, second] = await Promise.all([read(), read()]);
      expect(first).toBe(second);
      expect(await read()).not.toBe(first);
    }
    expect(transport.request).toHaveBeenCalledWith(expect.objectContaining({
      url: "/finance/overview", withXSRFToken: false, refreshCache: true,
    }));
  });

  it("订单列表新鲜时复用，过期并发读取共享最新响应，写入后禁止恢复旧列表", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      const current = captureReadScope();
      const read = () => ordersApi.listPage({ limit: 10, offset: 0 });
      const initial = await read();
      expect(await read()).toBe(initial);
      clock.mockReturnValue(14000);
      const [first, second] = await Promise.all([read(), read()]);
      expect(first).not.toBe(initial);
      expect(second).toBe(first);
      expect(current()).toBe(true);
      await apiInstance().request({ method: "post", url: "/orders/42/cashflows" });
      expect(current()).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it("分析报表回访在原缓存窗口内只读预览，过期后等待新响应并遵守写入失效", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    const read = () => reportsApi.analysis("game", { offset: 0 });
    const peek = () => peekReport("analysis", { offset: 0, dimension: "game" });
    try {
      const initial = await read();
      clock.mockReturnValue(14000);
      expect(peek()).toBe(initial);
      expect(peekReport("analysis", { offset: 1, dimension: "game" })).toBeUndefined();
      expect(await read()).not.toBe(initial);
      clock.mockReturnValue(47000);
      expect(peek()).toBeUndefined();
      await read();
      await apiInstance().request({ method: "post", url: "/orders/42/cashflows" });
      expect(peek()).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it("H5 提前读取的库存与余额仅在本团队的新鲜期内可用，写入后不能复用", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    const inventory = () => stocksApi.inventoryLedger({ sort_desc: true, limit: 10, offset: 0 });
    const preview = () => peekFreshGet("/finance/overview");
    try {
      const initial = await inventory();
      const overview = await poolsApi.overview();
      expect(peekFreshGet("/finance/overview", undefined, 1000)).toBe(overview);
      clock.mockReturnValue(12999);
      expect(peekFreshGet("/finance/overview", undefined, 1000)).toBeUndefined();
      expect(preview()).toBe(overview);
      expect(await inventory()).toBe(initial);
      clock.mockReturnValue(13000);
      expect(preview()).toBeUndefined();
      const next = await inventory();
      expect(next).not.toBe(initial);
      await poolsApi.overview();
      await apiInstance().request({ method: "post", url: "/orders/42/cashflows" });
      expect(preview()).toBeUndefined();
      expect(await inventory()).not.toBe(next);
      await poolsApi.overview();
      const beforeSwitch = await inventory();
      loadTeamScope({ id: 1, team_choices: [{ id: 12, name: "新团队" }] });
      expect(preview()).toBeUndefined();
      expect(await inventory()).not.toBe(beforeSwitch);
    } finally {
      clock.mockRestore();
      resetTeamScope();
    }
  });

  it("客户导航提前更新即将过期的首页，同一查询只补一次且不改变其他筛选", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    const page = { limit: 10, offset: 0 };
    const warm = () => customersApi.page(page, { minFreshMs: 1000 });
    try {
      const initial = await warm();
      const filtered = await customersApi.page({ ...page, keyword: "HS" });
      clock.mockReturnValue(11999);
      expect(await warm()).toBe(initial);
      clock.mockReturnValue(12500);
      expect(await customersApi.page(page)).toBe(initial);
      const [first, second] = await Promise.all([warm(), warm()]);
      expect(first).not.toBe(initial);
      expect(second).toBe(first);
      expect(await customersApi.page({ ...page, keyword: "HS" })).toBe(filtered);
      clock.mockReturnValue(13000);
      expect(await customersApi.page(page)).toBe(first);
    } finally {
      clock.mockRestore();
    }
  });

  it("台账按下与激活共用列表和统计读取，保留工作室身份并区分不同分页", async () => {
    const transport = (axios as any).__instances[1];
    loadTeamScope({ id: 1, team_choices: [{ id: 12, name: "甲" }] });
    try {
      const params = { limit: 20, offset: 0, sort_desc: false };
      await Promise.all([
        ordersApi.listPage(params), ordersApi.ledgerSummary({}),
        ordersApi.listPage(params, new AbortController().signal), ordersApi.ledgerSummary({}, new AbortController().signal),
      ]);
      expect(transport.request).toHaveBeenCalledTimes(2);
      for (const [config] of transport.request.mock.calls) {
        expect(config.method).toBe("get");
        expect(config.withXSRFToken).toBe(false);
        expect(config.headers.get("X-Team-Id")).toBe("12");
        expect(config.headers.get("X-Dev-User") || config.headers.get("Authorization")).toBeTruthy();
      }
      await ordersApi.listPage({ ...params, offset: 20 });
      expect(transport.request).toHaveBeenCalledTimes(3);
    } finally {
      resetTeamScope();
    }
  });

  it("订单详情和台账行只读请求直接发送且保留工作室与身份头", async () => {
    const transport = (axios as any).__instances[1];
    loadTeamScope({ id: 1, team_choices: [{ id: 12, name: "甲" }] });
    try {
      transport.request.mockResolvedValueOnce({ data: { orders: [] }, status: 200, headers: {} });
      await ordersApi.executionDetail(42, { fresh: true, imagePreviews: true });
      await ordersApi.ledgerRow(42);
      expect(transport.request).toHaveBeenCalledTimes(2);
      const [detail, row] = transport.request.mock.calls;
      expect(detail[0]).toMatchObject({ url: "/orders/42/execution-detail", refreshCache: true,
        params: { image_previews: true, defer_images: true } });
      expect(row[0].url).toBe("/orders/42/ledger-row");
      for (const [config] of [detail, row]) {
        expect(config.method).toBe("get");
        expect(config.headers.get("X-Team-Id")).toBe("12");
        expect(config.headers.get("X-Dev-User") || config.headers.get("Authorization")).toBeTruthy();
        expect(config.withXSRFToken).toBe(false);
      }
    } finally {
      resetTeamScope();
    }
  });

  it("订单预览只复用本团队有效的编号和游戏，写入或过期后失效", async () => {
    const seed = () => capturePrefetch()("/orders/42/execution-detail", { image_previews: true, defer_images: true }, {
      account: { cost_amount: "100", game_account: "private" },
      orders: [{ order_id: 41, order_no: "HS0041" }, { order_id: 42, order_no: "TH0042", game_type_label: "游戏" }],
    });
    const read = () => ordersApi.cachedOrderHeading(42);
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      seed();
      expect(read()).toEqual({ orderId: 42, number: "TH0042", game: "游戏" });
      clock.mockReturnValue(13001);
      expect(read()).toBeNull();
      clearApiCache();
      seed();
      await apiInstance().request({ method: "post", url: "/orders/42/cashflows" });
      expect(read()).toBeNull();
      seed();
      loadTeamScope({ id: 1, team_choices: [{ id: 12, name: "新团队" }] });
      expect(read()).toBeNull();
    } finally {
      clock.mockRestore();
      resetTeamScope();
    }
  });

  it("批量预取只填空缺，写入和切换团队后旧响应不能回填", async () => {
    const client = apiInstance();
    const params = { order_type_code: "HS" };
    const read = () => client.get("/order-form-fields/section-labels", { params }).then((r: any) => r.data);
    const fill = capturePrefetch();
    const url = "/order-form-fields/section-labels";
    fill(url, params, { FINANCE: "已预取" });
    expect(await read()).toEqual({ FINANCE: "已预取" });
    clearApiCache();
    fill(url, params, "旧响应");
    const latest = await read();
    expect(latest).toMatch(/^NET-/);
    const next = capturePrefetch();
    next(url, params, "迟到的预取");
    expect(await read()).toBe(latest);
    try {
      loadTeamScope({ id: 1, team_choices: [{ id: 12, name: "新团队" }] });
      next(url, params, "其他团队");
      expect(await read()).toMatch(/^NET-/);
    } finally {
      resetTeamScope();
    }
  });

  it("同一读取取消一个调用方时保留其他调用方，最后一个取消时中止传输", async () => {
    const transport = (axios as any).__instances[1];
    const first = new AbortController();
    const last = new AbortController();
    let networkSignal!: AbortSignal;
    transport.request.mockImplementationOnce((config: { signal: AbortSignal }) => {
      networkSignal = config.signal;
      return new Promise((_, reject) => networkSignal.addEventListener("abort", () => reject(new axios.CanceledError())));
    });
    const before = transport.request.mock.calls.length;
    const a = apiInstance().get("/shared-read", { signal: first.signal });
    const b = apiInstance().get("/shared-read", { signal: last.signal });
    const aCanceled = expect(a).rejects.toMatchObject({ code: "ERR_CANCELED" });
    const bCanceled = expect(b).rejects.toMatchObject({ code: "ERR_CANCELED" });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(transport.request.mock.calls.length - before).toBe(1);
    first.abort();
    await aCanceled;
    expect(networkSignal.aborted).toBe(false);
    last.abort();
    await bCanceled;
    expect(networkSignal.aborted).toBe(true);
    expect((await apiInstance().get("/shared-read")).data).toBe("NET-1");
  });

  it("只读 POST 保留相关 GET 缓存，业务写入仍使缓存失效", async () => {
    const client = apiInstance();
    const first = await client.get("/cached-before-preview");
    const cached = await client.get("/cached-before-preview");
    expect(cached.data).toBe(first.data);
    expect(cached.data).toMatch(/^NET-\d+$/);
    expect((axios as any).__getCallCount()).toBe(1);
    await client.request({ method: "post", url: "/order-imports/preview", readOnlyPost: true });
    expect((await client.get("/cached-before-preview")).data).toBe(first.data);
    const sync = (data: object) => client.request({
      method: "post", url: "/notifications/sync-reminders",
      adapter: async (config: object) => ({ config, data, status: 200, headers: {} }),
    });
    await sync({ created: 0 });
    expect((await client.get("/cached-before-preview")).data).toBe(first.data);
    for (const change of [{ created: 1 }, { created: 0, updated: 1 }, { created: 0, resolved: 1 }, {}]) {
      const before = await client.get("/cached-before-preview");
      await sync(change);
      expect((await client.get("/cached-before-preview")).data).not.toBe(before.data);
    }
    const beforeWrite = await client.get("/cached-before-preview");
    const written = await client.request({ method: "post", url: "/order-imports/execute" });
    expect(written.status).toBe(200);
    const afterWrite = await client.get("/cached-before-preview");
    expect(afterWrite.data).not.toBe(beforeWrite.data);
    expect(afterWrite.data).toMatch(/^NET-\d+$/);
  });

  it("报表空响应后重新加载直接请求后端", async () => {
    const transport = (axios as any).__instances[1];
    transport.request.mockResolvedValueOnce({ data: null, status: 200, headers: {} });
    expect(await reportsApi.monthlyPnl()).toBeNull();
    expect(await reportsApi.monthlyPnl()).toBe("NET-1");
  });

  it("每次健康检查都请求后端，不能复用上一次成功结果", async () => {
    await checkBackendHealth();
    await checkBackendHealth();
    expect((axios as any).__getCallCount()).toBe(2);
  });

  it("微信会话和分析每次读取最新数据，撤权后不能返回旧缓存", async () => {
    const readList = () => wechatApi.list({ limit: 20, offset: 0 });
    const readAnalyses = () => wechatApi.analyses(123);
    for (const read of [readList, readAnalyses]) {
      const first = await read();
      expect(await read()).not.toEqual(first);
      const [third, fourth] = await Promise.all([read(), read()]);
      expect(third).not.toEqual(fourth);
    }
    expect((axios as any).__getCallCount()).toBe(8);
    (axios as any).__revokeWechatAccess();
    await expect(readList()).rejects.toThrow("微信权限已撤销");
    await expect(readAnalyses()).rejects.toThrow("微信权限已撤销");
  });

  it("页面计时会等待缓存适配器背后的真实请求", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const root = document.createElement("main");
    document.body.append(root);
    const stop = startPageLoadTiming("测试页面", root);
    try {
      let finishNetwork!: (value: unknown) => void;
      const transport = (axios as any).__instances[1];
      transport.request.mockImplementationOnce(() => new Promise((resolve) => { finishNetwork = resolve; }));
      const result = apiInstance().request({ method: "get", url: "/timing-test" });
      await vi.advanceTimersByTimeAsync(500);
      expect(console.info).not.toHaveBeenCalled();
      finishNetwork({ data: "ready", status: 200, headers: {} });
      expect((await result).data).toBe("ready");
      root.textContent = "数据显示完成";
      await vi.advanceTimersByTimeAsync(400);
      expect(console.info).toHaveBeenCalledWith(expect.stringMatching(/页面加载计时.*测试页面/));
    } finally {
      stop();
      root.remove();
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it("每次报表导出都请求后端，不缓存或合并导出动作", async () => {
    const params = { from: "2026-10-01", to: "2026-10-31", mine: true };
    const first = await reportsApi.exportCsv("commission", params);
    const second = await reportsApi.exportCsv("commission", params);
    const [third, fourth] = await Promise.all([
      reportsApi.exportCsv("commission", params),
      reportsApi.exportCsv("commission", params),
    ]);

    expect([first, second, third, fourth]).toEqual(["NET-1", "NET-2", "NET-3", "NET-4"]);
    expect((axios as any).__getCallCount()).toBe(4);
  });

  it("文件下载不缓存也不合并，避免过期文件和 Blob 累积", async () => {
    const api = apiInstance();
    const download = () => api.request({ method: "get", url: "/cashflows/export.csv", responseType: "blob" });
    const first = await download();
    const second = await download();
    const [third, fourth] = await Promise.all([download(), download()]);
    expect([first.data, second.data, third.data, fourth.data]).toEqual(["NET-1", "NET-2", "NET-3", "NET-4"]);
  });

  it("资金余额每次读取等待最新结果，同时合并并发读取", async () => {
    const first = await poolsApi.balances();
    expect(await poolsApi.balances()).not.toBe(first);
    const [third, fourth] = await Promise.all([poolsApi.balances(), poolsApi.balances()]);
    expect(third).toBe(fourth);
    expect((axios as any).__getCallCount()).toBe(3);
  });

  it("人员薪资重复查同一期间也重新校验权限，不回显已缓存的全员工资", async () => {
    const period = { from: "2026-11-16", to: "2026-12-15" };
    const first = await reportsApi.payrollExpenses(period);
    expect(await reportsApi.payrollExpenses(period)).not.toBe(first);
  });

  it("经营报表和通知摘要走缓存，切页不再强制回源", async () => {
    const params = { from: "2026-10-01", to: "2026-10-31" };
    const reports = [
      () => reportsApi.monthlyPnl(params),
      () => reportsApi.commission(params),
      () => reportsApi.businessPnl(params),
      () => reportsApi.dataCenter(params),
      () => reportsApi.orderProfit(params),
    ];
    // 同参连续读取命中缓存（不再每次强制回源），切 Tab 不被网络往返阻塞。
    for (const read of reports) {
      const first = await read();
      expect(await read()).toBe(first);
    }
    const summary = await notificationsApi.profitDetails([1]);
    expect(await notificationsApi.profitDetails([1])).toBe(summary);
    const firstWorkbench = await workbenchApi.summary(params);
    expect(await workbenchApi.summary(params)).toBe(firstWorkbench);
    // 并发读取仍只发一次请求（去重）。
    const [firstConcurrent, secondConcurrent] = await Promise.all([workbenchApi.summary(params), workbenchApi.summary(params)]);
    expect(firstConcurrent).toBe(secondConcurrent);
    expect((axios as any).__getCallCount()).toBe(7);

    // 安全网：任何写操作清空缓存后，再次读取必须拿到新值。
    await apiInstance().request({ method: "post", url: "/reports-write", data: {} });
    expect(await workbenchApi.summary(params)).not.toBe(firstWorkbench);
    // POST 本身计 1 次 transport 请求，随后重新读取再计 1 次。
    expect((axios as any).__getCallCount()).toBe(9);
  });

  it("切换操作用户后不会复用上一用户的缓存", async () => {
    const api = apiInstance();
    setDevUser("admin");
    const first = await api.request({ method: "get", url: "/orders" });
    setDevUser("viewer");
    const second = await api.request({ method: "get", url: "/orders" });
    expect(second.data).not.toBe(first.data);
    expect((axios as any).__getCallCount()).toBe(2);
  });

  it("并发相同 GET 只发一次网络请求（去重）", async () => {
    const api = apiInstance();
    await api.request({ method: "get", url: "/orders" });
    expect((axios as any).__getCallCount()).toBe(1);
    clearApiCache();
    (axios as any).__resetCalls();
    const [a, b] = await Promise.all([
      api.request({ method: "get", url: "/orders" }),
      api.request({ method: "get", url: "/orders" }),
    ]);
    expect(a.data).toBe(b.data);
    expect((axios as any).__getCallCount()).toBe(1);
  });

  it("临时网关错误只重试普通读取，业务拒绝与已取消请求不重发", async () => {
    const transport = (axios as any).__instances[1].request;
    const gateway = Object.assign(new axios.AxiosError("gateway"), { response: { status: 503, data: "down" } });
    const denied = Object.assign(new axios.AxiosError("denied"), { response: { status: 503, data: { code: "RATE_LIMIT_STORE_UNAVAILABLE" } } });
    vi.useFakeTimers();
    try {
      transport.mockClear().mockRejectedValueOnce(gateway);
      const pending = apiInstance().get("/orders");
      await vi.advanceTimersByTimeAsync(2000);
      expect((await pending).data).toBe("NET-1");
      transport.mockRejectedValueOnce(denied);
      await expect(apiInstance().get("/customers")).rejects.toBe(denied);
      const controller = new AbortController();
      transport.mockRejectedValueOnce(gateway);
      const canceled = apiInstance().get("/pools", { signal: controller.signal }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      controller.abort();
      await vi.advanceTimersByTimeAsync(3000);
      expect(axios.isCancel(await canceled)).toBe(true);
      expect(transport).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("开发环境短暂断连时并发读取共享重试，恢复后可直接命中缓存", async () => {
    const transport = (axios as any).__instances[1].request;
    const offline = new axios.AxiosError("Network Error", "ERR_NETWORK");
    transport.mockClear().mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    vi.useFakeTimers();
    try {
      const pair = Promise.all([apiInstance().get("/orders"), apiInstance().get("/orders")]);
      const check = expect(pair).resolves.toMatchObject([{ data: "NET-1" }, { data: "NET-1" }]);
      await vi.advanceTimersByTimeAsync(4000);
      await check;
      expect((await apiInstance().get("/orders")).data).toBe("NET-1");
      expect(transport).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("开发环境持续断连时停止重试，切换身份后不再重发旧请求", async () => {
    const transport = (axios as any).__instances[1].request;
    const offline = new axios.AxiosError("Network Error", "ERR_NETWORK");
    transport.mockClear().mockRejectedValueOnce(offline).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    vi.useFakeTimers();
    try {
      const failed = expect(apiInstance().get("/orders")).rejects.toBe(offline);
      await vi.advanceTimersByTimeAsync(5000);
      await failed;
      expect(transport).toHaveBeenCalledTimes(3);
      const recovery = createReferenceRecovery();
      const reload = vi.fn();
      recovery.wait(offline, reload);
      window.dispatchEvent(new Event("erp:connection-probe-passed"));
      expect(reload).not.toHaveBeenCalled();
      window.dispatchEvent(new Event("erp:connection-restored"));
      expect(reload).toHaveBeenCalledTimes(1);
      recovery.cancel();
      const previousUrl = location.href;
      history.replaceState(null, "", "#/example");
      const entry = createEntryRead<string>("/example");
      entry.offer(Promise.reject(offline), () => true);
      await Promise.resolve();
      const fallback = vi.fn(async () => "duplicate");
      try { await expect(entry.read(fallback)).rejects.toBe(offline); }
      finally { history.replaceState(null, "", previousUrl); }
      expect(fallback).not.toHaveBeenCalled();
      transport.mockRejectedValueOnce(offline);
      const switched = expect(apiInstance().get("/orders")).rejects.toBe(offline);
      await vi.advanceTimersByTimeAsync(1);
      setDevUser("viewer");
      await vi.advanceTimersByTimeAsync(5000);
      await switched;
      expect(transport).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("首屏身份读取不等 Cookie，连续核验也不复用旧权限", async () => {
    const first = await currentUser();
    expect(await currentUser()).not.toBe(first);
    expect(apiInstance().request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "get", url: "/auth/me", bypassCache: true, withXSRFToken: false,
    }));
  });

  it("开发环境首屏超时可恢复，写入、导出、权限错误和取消请求不重试", async () => {
    const api = apiInstance();
    const adapter = vi.fn().mockRejectedValueOnce(new axios.AxiosError("timeout", "ECONNABORTED"))
      .mockResolvedValueOnce({ status: 200, data: "ok" });
    vi.useFakeTimers();
    try {
      const profile = api.get("/auth/me", { bypassCache: true, adapter, timeout: 15000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect((await profile).data).toBe("ok");
      expect(adapter.mock.calls[1][0].timeout).toBe(3000);
    } finally {
      vi.useRealTimers();
    }
    const offline = new axios.AxiosError("offline", "ERR_NETWORK");
    adapter.mockClear().mockRejectedValue(offline);
    await expect(api.request({ method: "post", url: "/orders", adapter })).rejects.toBe(offline);
    await expect(api.get("/export", { responseType: "blob", adapter })).rejects.toBe(offline);
    expect(adapter).toHaveBeenCalledTimes(2);
    const transport = (axios as any).__instances[1].request;
    const denied = Object.assign(new axios.AxiosError("denied"), { response: { status: 403 } });
    const canceled = new axios.CanceledError("cancel");
    transport.mockClear().mockRejectedValueOnce(denied).mockRejectedValueOnce(canceled);
    await expect(api.get("/orders")).rejects.toBe(denied);
    await expect(api.get("/orders")).rejects.toBe(canceled);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("生产环境当期配置断连和首屏检查超时后恢复，切换登录凭证后停止重发", async () => {
    const transport = (axios as any).__instances[1].request;
    const offline = new axios.AxiosError("offline", "ERR_NETWORK");
    const api = apiInstance();
    vi.stubEnv("DEV", false);
    vi.useFakeTimers();
    localStorage.setItem(ACCESS_TOKEN_KEY, "first");
    try {
      transport.mockClear().mockRejectedValueOnce(offline);
      const period = api.get("/option-sets/BUSINESS_PERIOD").catch(() => null);
      await vi.advanceTimersByTimeAsync(2500);
      expect(await period).toMatchObject({ data: "NET-1" });
      expect(transport.mock.calls[1][0].headers.get("Authorization")).toBe("Bearer first");

      const adapter = vi.fn().mockRejectedValueOnce(new axios.AxiosError("timeout", "ETIMEDOUT"))
        .mockResolvedValueOnce({ status: 200, data: "ok" });
      const health = api.get("/health", { bypassCache: true, adapter }).catch(() => null);
      await vi.advanceTimersByTimeAsync(2500);
      expect(await health).toMatchObject({ data: "ok" });

      transport.mockClear().mockRejectedValueOnce(offline);
      const form = api.get("/order-form-fields").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      localStorage.setItem(ACCESS_TOKEN_KEY, "second");
      await vi.advanceTimersByTimeAsync(2500);
      expect(await form).toBe(offline);
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it("生产读取重试恢复后仅上报脱敏诊断，离线期间等待重连", async () => {
    vi.stubEnv("PROD", true);
    vi.stubEnv("DEV", false);
    vi.useFakeTimers();
    const fetchLog = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal("fetch", fetchLog);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const oldHash = location.hash;
    location.hash = "#/business/secret?name=private";
    const transport = (axios as any).__instances[1].request;
    transport.mockRejectedValueOnce(new axios.AxiosError("secret", "ERR_NETWORK"));
    try {
      const pending = apiInstance().get("/order-form-fields?token=secret", { params: { customer: "private" } });
      await vi.advanceTimersByTimeAsync(3000);
      await pending;
      expect(fetchLog).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchLog).toHaveBeenCalledTimes(1);
      const [url, init] = fetchLog.mock.calls[0];
      expect(url).toBe("/_connection-log");
      expect(init).toMatchObject({ method: "POST", credentials: "omit", referrerPolicy: "no-referrer" });
      expect(init.headers["X-ERP-Diagnostic"]).toContain("business GET order-form-fields network 1 recovered");
      expect(JSON.stringify(init)).not.toMatch(/secret|private|Authorization/);
    } finally {
      location.hash = oldHash;
      online.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it("大量不同筛选不会让普通 GET 缓存无限增长", async () => {
    const api = apiInstance();
    const oldest = await api.request({ method: "get", url: "/bounded-cache", params: { page: 0 } });
    for (let page = 1; page <= 256; page += 1) {
      await api.request({ method: "get", url: "/bounded-cache", params: { page } });
    }
    const newest = await api.request({ method: "get", url: "/bounded-cache", params: { page: 256 } });
    expect(newest.data).toBe("NET-257");
    const reloadedOldest = await api.request({ method: "get", url: "/bounded-cache", params: { page: 0 } });
    expect(reloadedOldest.data).not.toBe(oldest.data);
    expect((axios as any).__getCallCount()).toBe(258);
  });

  it("强制刷新后的缓存被淘汰时，较早请求仍不能回填旧数据", async () => {
    const api = apiInstance();
    const transport = (axios as any).__instances[1];
    let finishOld!: (value: unknown) => void;
    transport.request.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    const old = api.request({ method: "get", url: "/evicted-refresh" });
    await Promise.resolve();
    const fresh = await api.request({ method: "get", url: "/evicted-refresh", refreshCache: true });
    for (let page = 0; page < 256; page += 1) {
      await api.request({ method: "get", url: "/evicted-other", params: { page } });
    }
    finishOld({ data: "OLD", status: 200, headers: {}, config: { method: "GET" } });
    await old;
    const afterEviction = await api.request({ method: "get", url: "/evicted-refresh" });
    expect(afterEviction.data).not.toBe("OLD");
    expect(afterEviction.data).not.toBe(fresh.data);
  });

  it("要求最新数据时只刷新目标接口，并合并并发刷新请求", async () => {
    const api = apiInstance();
    const oldEmployees = await api.request({ method: "get", url: "/users/options" });
    const orders = await api.request({ method: "get", url: "/orders" });
    expect(orders.data).not.toBe(oldEmployees.data);
    const [first, second] = await Promise.all([
      api.request({ method: "get", url: "/users/options", refreshCache: true }),
      api.request({ method: "get", url: "/users/options", refreshCache: true }),
    ]);
    expect(first.data).not.toBe(oldEmployees.data);
    expect(second.data).toBe(first.data);
    expect((await api.request({ method: "get", url: "/orders" })).data).toBe(orders.data);
    expect((axios as any).__getCallCount()).toBe(3);
  });

  it("刷新带筛选参数的选项时，不影响同接口的其他筛选缓存", async () => {
    const api = apiInstance();
    const active = { include_inactive: false };
    const all = { include_inactive: true };
    const first = await api.request({ method: "get", url: "/game-types", params: active });
    const other = await api.request({ method: "get", url: "/game-types", params: all });
    const refreshed = await api.request({ method: "get", url: "/game-types", params: active, refreshCache: true });
    expect(refreshed.data).not.toBe(first.data);
    expect((await api.request({ method: "get", url: "/game-types", params: all })).data).toBe(other.data);
    expect((axios as any).__getCallCount()).toBe(3);
  });

  it("强制刷新时，较早的进行中请求不能覆盖新缓存", async () => {
    const api = apiInstance();
    const transport = (axios as any).__instances[1];
    let finishOld!: (value: unknown) => void;
    transport.request.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    const old = api.request({ method: "get", url: "/users/options" });
    await Promise.resolve();
    const fresh = api.request({ method: "get", url: "/users/options", refreshCache: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      expect(transport.request).toHaveBeenCalledTimes(2);
      const newest = await fresh;
      finishOld({ data: "OLD", status: 200, headers: {}, config: { method: "GET" } });
      await old;
      expect((await api.request({ method: "get", url: "/users/options" })).data).toBe(newest.data);
    } finally {
      finishOld({ data: "OLD", status: 200, headers: {}, config: { method: "GET" } });
      await Promise.all([old, fresh]);
    }
  });

  it("其他标签页变更基础资料后，本页清除旧 GET 缓存", async () => {
    const api = apiInstance();
    const first = await api.request({ method: "get", url: "/users/options" });
    window.dispatchEvent(new StorageEvent("storage", {
      key: "hj.reference-data-changed",
      newValue: JSON.stringify({ resource: "employees", id: "another-tab" }),
    }));
    const refreshed = await api.request({ method: "get", url: "/users/options" });
    expect(refreshed.data).not.toBe(first.data);
    expect((axios as any).__getCallCount()).toBe(2);
  });

  it("写入后旧的进行中读取不会重新填充缓存", async () => {
    const api = apiInstance();
    const transport = (axios as any).__instances[1];
    let finish!: (value: unknown) => void;
    transport.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const old = api.request({ method: "get", url: "/orders" });
    await Promise.resolve();
    await api.request({ method: "post", url: "/orders", data: {} });
    const fresh = await api.request({ method: "get", url: "/orders" });
    finish({ data: "OLD", status: 200, headers: {}, config: { method: "GET" } });
    await old;
    const again = await api.request({ method: "get", url: "/orders" });
    expect(again.data).toBe(fresh.data);
  });

  it("多处同时读取过期缓存时只触发一次后台刷新", async () => {
    const api = apiInstance();
    const nowSpy = vi.spyOn(Date, "now");
    let fake = Date.now();
    nowSpy.mockImplementation(() => fake);
    try {
      const first = await api.request({ method: "get", url: "/orders" });
      expect(first.data).toBe("NET-1");
      expect((axios as any).__getCallCount()).toBe(1);
      fake += 10_000;
      const [a, b] = await Promise.all([
        api.request({ method: "get", url: "/orders" }),
        api.request({ method: "get", url: "/orders" }),
      ]);
      expect(a.data).toBe("NET-1");
      expect(b.data).toBe("NET-1");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((axios as any).__getCallCount()).toBe(2);
    } finally { nowSpy.mockRestore(); }
  });

  it("远超 MAX_STALE：不再返回陈旧值，改为等待新鲜响应", async () => {
    const api = apiInstance();
    const nowSpy = vi.spyOn(Date, "now");
    let fake = Date.now();
    nowSpy.mockImplementation(() => fake);
    try {
      const first = await api.request({ method: "get", url: "/orders" });
      expect(first.data).toBe("NET-1");
      fake += 60_000; // 超过 MAX_STALE(30s)
      const fresh = await api.request({ method: "get", url: "/orders" });
      // 必须等待网络拿到新值 NET-2，而非陈旧 NET-1
      expect(fresh.data).toBe("NET-2");
      expect((axios as any).__getCallCount()).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

it("诊断日志区分划转提交和核单，不记录业务编号", async () => {
  const { startConnectionTrace } = await import("@/shared/api/connectionDiagnostics");
  vi.stubEnv("PROD", true);
  vi.useFakeTimers();
  const fetchLog = vi.fn().mockResolvedValue({ status: 204 });
  vi.stubGlobal("fetch", fetchLog);
  try {
    for (const url of ["/transfers", "/transfers/confirmation", "/orders/12345678/cashflows/confirmation"]) {
      startConnectionTrace({ url, method: "post" })?.(new axios.AxiosError("offline", "ERR_NETWORK"), 0, false);
      await vi.advanceTimersByTimeAsync(1500);
    }
    const lines = fetchLog.mock.calls.map(([, init]) => init.headers["X-ERP-Diagnostic"]);
    expect(lines[0]).toContain("POST transfers network");
    expect(lines[1]).toContain("POST transfers-confirmation network");
    expect(lines[2]).toContain("POST order-cashflows-confirmation network");
    expect(lines[2]).not.toContain("/12345678/");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it("同账号切换团队后缓存隔离且读取携带当前团队", async () => {
  const { loadTeamScope, resetTeamScope } = await import("@/shared/api/teamSelection");
  const transport = (axios as any).__instances[1];
  clearApiCache();
  try {
    const read = async (id: number) => {
      loadTeamScope({ id: 7, team_choices: [{ id, name: "工作室" + id }] });
      const response = await apiInstance().get("/customers");
      expect(transport.request.mock.lastCall[0].headers.get("X-Team-Id")).toBe(String(id));
      return response.data;
    };
    const first = await read(1);
    expect(await read(2)).not.toEqual(first);
  } finally {
    resetTeamScope();
    clearApiCache();
  }
});

it("多工作室默认进入首个授权项，仅沿用本账号仍有效的选择", async () => {
  const { loadTeamScope, requestTeamId, resetTeamScope } = await import("@/shared/api/teamSelection");
  const profile = { id: 7, team_choices: [{ id: 3, name: "主工作室" }, { id: 8, name: "测试" }] };
  resetTeamScope();
  try {
    expect(loadTeamScope({ ...profile, team_ids: [8] }).selected?.id).toBe(8);
    expect(loadTeamScope(profile).selected?.id).toBe(3);
    expect(requestTeamId()).toBe(3);
    sessionStorage.setItem("erp.activeTeam", "7/8");
    expect(loadTeamScope(profile).selected?.id).toBe(8);
    expect(loadTeamScope({ ...profile, id: 9 }).selected?.id).toBe(3);
    expect(loadTeamScope({ ...profile, team_choices: profile.team_choices.slice(0, 1) }).selected?.id).toBe(3);
    loadTeamScope({ id: 7, team_choices: [] });
    expect(requestTeamId()).toBeUndefined();
  } finally {
    resetTeamScope();
  }
});
