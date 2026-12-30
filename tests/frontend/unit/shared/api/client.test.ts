// @vitest-environment jsdom
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import axios, { type AxiosAdapter } from "axios";
import { depositsApi } from "@/shared/api/deposits.api";
import { rebatesApi } from "@/shared/api/rebates.api";
import { transfersApi } from "@/shared/api/transfers.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { payrollApi } from "@/shared/api/payroll.api";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import {
  api,
  ACCESS_TOKEN_KEY,
  DEV_USER_KEY,
  checkBackendHealth,
  getBackendVersion,
  changePassword,
  currentDevUser,
  errorMessage,
  normalizeError,
  logout,
  setDevUser,
} from "@/shared/api/client";

it("读取后端版本时绕过缓存", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValueOnce({ data: { app_version: "1.3.2" } } as never);
  try {
    await expect(getBackendVersion()).resolves.toBe("1.3.2");
    expect(get).toHaveBeenCalledWith("/health", expect.objectContaining({ bypassCache: true }));
    get.mockResolvedValueOnce({ data: {} } as never);
    await expect(getBackendVersion()).rejects.toThrow("无法确认系统版本");
    get.mockResolvedValueOnce({ data: { status: "ok" } } as never);
    await checkBackendHealth();
    expect(get).toHaveBeenCalledWith("/health", expect.objectContaining({ timeout: 3_000 }));
  } finally {
    get.mockRestore();
  }
});

it("工作室收支只读汇总保留筛选并跳过额外的 Cookie 读取", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} } as never);
  const params = { category: "房租", limit: 25, offset: 0, sort_desc: true };
  try {
    await studioExpensesApi.summary(params);
    expect(get).toHaveBeenCalledWith("/cashflows/studio-summary", { params, withXSRFToken: false });
  } finally {
    get.mockRestore();
  }
});

it("工资期次、工资清单和项目均实时读取并保留取消信号", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} } as never);
  const { signal } = new AbortController();
  try {
    await payrollApi.period(undefined, true, signal);
    await payrollApi.month("2026-11-01", true, signal);
    await payrollApi.projects(signal);
    const options = { signal, bypassCache: true, withXSRFToken: false };
    expect(get).toHaveBeenCalledWith("/payroll/period", { ...options, params: { on: undefined, previous: true } });
    expect(get).toHaveBeenCalledWith("/payroll/periods/2026-11-01", { ...options, params: { summary_only: true } });
    expect(get).toHaveBeenCalledWith("/payroll/projects", options);
  } finally {
    get.mockRestore();
  }
});

it("订单资金明细直接发起只读请求且每次实时读取含汇总的指定范围", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: { items: [] } } as never);
  try {
    for (const scope of ["all", "manual"] as const) {
      await orderCashflowsApi.listDetails(42, scope);
      expect(get).toHaveBeenLastCalledWith("/orders/42/cashflow-details", {
        params: { scope, include_summary: true }, bypassCache: true, withXSRFToken: false,
      });
    }
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    get.mockRestore();
  }
});

it("订单详情拒绝缺失上架状态的响应，并接受空上架列表", async () => {
  const get = vi.spyOn(api, "get");
  try {
    get.mockResolvedValueOnce({ data: { orders: [{ order_id: 1 }] } } as never);
    await expect(ordersApi.executionDetail(1)).rejects.toThrow("上架状态不可用，请重新加载");
    get.mockResolvedValueOnce({ data: { orders: [{ order_id: 1, active_consignments: [{ platform: "千寻" }] }] } } as never);
    await expect(ordersApi.executionDetail(1)).rejects.toThrow("上架状态不可用，请重新加载");
    for (const record of [{ event_id: 801, listed_at: "2026-11-30T10:00:00" }, { event_id: 801, platform: "千寻" }]) {
      get.mockResolvedValueOnce({ data: { orders: [{ order_id: 1, active_consignments: [record] }] } } as never);
      await expect(ordersApi.executionDetail(1)).rejects.toThrow("上架状态不可用，请重新加载");
    }
    const valid = { orders: [{ order_id: 1, active_consignments: [] }] };
    get.mockResolvedValueOnce({ data: valid } as never);
    await expect(ordersApi.executionDetail(1)).resolves.toEqual(valid);
    const listed = { orders: [{ order_id: 1, active_consignments: [{ event_id: 801, platform: "千寻", listed_at: "2026-11-30T10:00:00" }] }] };
    get.mockResolvedValueOnce({ data: listed } as never);
    await expect(ordersApi.executionDetail(1)).resolves.toEqual(listed);
  } finally {
    get.mockRestore();
  }
});

it("资金及出库写入接口通过请求头传递幂等键", async () => {
  const oldAdapter = api.defaults.adapter;
  const captured: Array<{ url?: string; key: unknown }> = [];
  const adapter: AxiosAdapter = async (config) => {
    captured.push({ url: config.url, key: config.headers.get("Idempotency-Key") });
    return { data: {}, status: 201, statusText: "Created", headers: {}, config };
  };
  try {
    api.defaults.adapter = adapter;
    await cashflowsApi.create({ amount: "5.00" }, "cashflow-key");
    await orderCashflowsApi.create(1, { amount: "5.00" }, "order-flow-key");
    await ordersApi.postEvent(1, { event_type: "BUY", occurred_on: "2026-11-25" }, "event-key");
    await ordersApi.inventoryOffsale(1, { reason: "取消", occurred_on: "2026-11-25", unlisted_at: "2026-11-25T12:00" }, "offsale-key");
    expect(captured).toEqual([
      { url: "/cashflows", key: "cashflow-key" },
      { url: "/orders/1/cashflows", key: "order-flow-key" },
      { url: "/orders/1/events", key: "event-key" },
      { url: "/orders/1/inventory-offsale", key: "offsale-key" },
    ]);
  } finally {
    api.defaults.adapter = oldAdapter;
  }
});

it("资金写入缺少草稿键时不发送请求", () => {
  const post = vi.spyOn(api, "post").mockResolvedValue({ data: {} } as never);
  try {
    expect(() => cashflowsApi.create({ amount: "5.00" }, "")).toThrow("缺少操作草稿键");
    expect(post).not.toHaveBeenCalled();
  } finally {
    post.mockRestore();
  }
});

it("文件下载的 JSON 错误能显示服务端提示", async () => {
  const oldAdapter = api.defaults.adapter;
  api.defaults.adapter = async (config) => {
    const data = new Blob([JSON.stringify({ code: "VALIDATION_ERROR", message: "导出内容超过 Excel 单元格长度限制，请使用 CSV 导出" })], { type: "application/json" });
    throw new axios.AxiosError("Request failed with status code 422", "ERR_BAD_REQUEST", config, undefined,
      { data, status: 422, statusText: "Unprocessable Entity", headers: {}, config });
  };
  try {
    await api.get("/download-test", { responseType: "blob" }).then(() => { throw new Error("请求应当失败"); }, (error) => {
      expect(normalizeError(error)).toEqual({ code: "VALIDATION_ERROR", message: "导出内容超过 Excel 单元格长度限制，请使用 CSV 导出" });
    });
  } finally {
    api.defaults.adapter = oldAdapter;
  }
});

/** 组装一个 axios.isAxiosError 认账的错误对象（不必真发请求）。 */
function axiosError(opts: {
  responseData?: unknown;
  status?: number;
  message?: string;
  code?: string;
  hasResponse?: boolean;
}): unknown {
  const err: Record<string, unknown> = {
    isAxiosError: true,
    name: "AxiosError",
    message: opts.message ?? "Request failed",
  };
  if (opts.hasResponse !== false) {
    err.response = { status: opts.status ?? 400, data: opts.responseData };
  }
  if (opts.code) err.code = opts.code;
  return err;
}

it("写入超时只发送一次，提示核对原记录并区分草稿幂等保护", async () => {
  const adapter = vi.fn<AxiosAdapter>(async config => {
    throw new axios.AxiosError("timeout", "ECONNABORTED", config);
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const err = await api.post("/transfers", {}, { adapter, headers: { "Idempotency-Key": "draft" } }).catch(e => e);
    expect(adapter).toHaveBeenCalledOnce();
    expect(normalizeError(err)).toMatchObject({ code: "WRITE_RESULT_UNKNOWN", message: expect.stringContaining("原表单") });
    const ordinary = await api.delete("/orders/1", { adapter }).catch(e => e);
    expect(normalizeError(ordinary).message).toContain("请勿重复提交");
    expect(normalizeError(ordinary).message).not.toContain("原表单");
    const login = await api.post("/auth/login", {}, { adapter }).catch(e => e);
    expect(normalizeError(login).code).not.toBe("WRITE_RESULT_UNKNOWN");
  } finally {
    log.mockRestore();
    await api.get("/health", { bypassCache: true, adapter: async () => ({ data: {}, status: 200, headers: {}, config: {} }) } as never);
  }
});

it("网关超时需核对写入结果，明确的业务拒绝仍展示原原因", () => {
  const config = { method: "post", url: "/orders" };
  const gateway = { ...axiosError({ status: 504 }) as object, config };
  expect(normalizeError(gateway).code).toBe("WRITE_RESULT_UNKNOWN");
  const invalid = { ...axiosError({ status: 422, responseData: { message: "金额不能为负" } }) as object, config };
  expect(normalizeError(invalid).message).toBe("金额不能为负");
});

describe("normalizeError：只认 v1 统一错误结构", () => {
  it("接口未返回业务提示时不会显示英文请求错误", () => {
    const err = axiosError({ status: 422, message: "Request failed with status code 422" });
    expect(errorMessage(err)).toBe("提交内容有误，请检查后重试。");
  });

  it("统一结构 { code, message }", () => {
    const err = axiosError({ responseData: { code: "VALIDATION_ERROR", message: "金额不能为负" } });
    expect(normalizeError(err)).toEqual({ message: "金额不能为负", code: "VALIDATION_ERROR" });
    for (const [status, code, message, expectedCode, expectedMessage] of [
      [500, "INTERNAL", "boom", "BACKEND_ERROR", "服务暂时出错，请稍后重试。"],
      [422, "BUSINESS_ERROR", "业务校验未通过", "BUSINESS_ERROR", "业务校验未通过"],
    ] as const) {
      expect(normalizeError(axiosError({ status, responseData: { code, message } }))).toEqual({ message: expectedMessage, code: expectedCode });
    }
    {
      const err = axiosError({
        responseData: { code: "X", message: "业务体", detail: { message: "框架体", code: "Y" } },
      });
      expect(normalizeError(err)).toEqual({ message: "业务体", code: "X" });
    }
    {
      const err = axiosError({ status: 503, responseData: { status: "error", database_status: "unavailable" } });
      expect(normalizeError(err).message).toBe("服务暂时不可用，请稍后重试。");
    }
    {
      const err = axiosError({ status: 500, responseData: "Internal Server Error" });
      expect(normalizeError(err)).toEqual({
        message: "服务暂时出错，请稍后重试。",
        code: "BACKEND_ERROR",
      });
    }
    {
      const err = axiosError({ status: 503, responseData: { code: "RATE_LIMIT_STORE_UNAVAILABLE", message: "客户访问保护暂不可用，请稍后重试" } });
      expect(normalizeError(err)).toEqual({ code: "RATE_LIMIT_STORE_UNAVAILABLE", message: "客户访问保护暂不可用，请稍后重试" });
    }
    {
      const err = axiosError({ hasResponse: false, message: "Network Error" });
      const out = normalizeError(err);
      expect(typeof out.message).toBe("string");
      expect(out.message).toBe("网络连接失败，请检查网络后重试。");
    }
    {
      expect(normalizeError("boom")).toEqual({ message: "boom" });
      expect(normalizeError(new Error("炸了")).message).toBe("炸了");
      expect(errorMessage(new Error("炸了"))).toBe("炸了");
    }
    {
      const err = axiosError({ responseData: { code: "VALIDATION_ERROR", message: "请选择资金账户" } });
      expect(errorMessage(err)).toBe("请选择资金账户");
    }
    {
      const err = axiosError({ responseData: { message: "校验失败" } });
      expect(errorMessage(err)).toBe("校验失败");
    }
  });

});

it("旧退出请求完成后不会清除新登录令牌", async () => {
  localStorage.setItem(ACCESS_TOKEN_KEY, "old-token");
  let finish!: () => void;
  const request = vi.spyOn(api, "post").mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ data: { ok: true } } as never); }));
  const pending = logout();
  expect(request).toHaveBeenCalledWith("/auth/logout", undefined, { headers: { Authorization: "Bearer old-token" } });
  expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
  localStorage.setItem(ACCESS_TOKEN_KEY, "new-token");
  finish();
  await pending;
  expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("new-token");
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  request.mockRestore();
});

it("凭证失效时结束对应会话，旧请求和错误密码不会退出新会话", async () => {
  vi.stubEnv("DEV", false);
  const expired = vi.fn();
  window.addEventListener("erp:session-expired", expired);
  const failure = (code: string, message: string): AxiosAdapter => async (config) => {
    throw new axios.AxiosError(message, "ERR_BAD_REQUEST", config, undefined, { config, status: 401, statusText: "Unauthorized", headers: {}, data: { code, message } });
  };
  try {
    localStorage.setItem(ACCESS_TOKEN_KEY, "active-token");
    await expect(api.get("/orders", { bypassCache: true, adapter: failure("TOKEN_EXPIRED", "登录已过期，请重新登录") } as never)).rejects.toThrow();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(expired).toHaveBeenCalledTimes(1);
    expired.mockClear();
    localStorage.setItem(ACCESS_TOKEN_KEY, "active-token");
    await expect(api.post("/auth/change-password", {}, { adapter: failure("AUTH_REQUIRED", "原密码错误") })).rejects.toThrow();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("active-token");
    expect(expired).not.toHaveBeenCalled();
    let rejectOld!: (reason: unknown) => void;
    let oldConfig: Parameters<AxiosAdapter>[0];
    const pending = api.get("/orders", { bypassCache: true, adapter: (config: Parameters<AxiosAdapter>[0]) => {
      oldConfig = config;
      return new Promise((_resolve, reject) => { rejectOld = reject; });
    } } as never);
    await vi.waitFor(() => expect(rejectOld).toBeDefined());
    localStorage.setItem(ACCESS_TOKEN_KEY, "new-token");
    rejectOld(new axios.AxiosError("失效", "ERR_BAD_REQUEST", oldConfig!, undefined, { config: oldConfig!, status: 401, statusText: "Unauthorized", headers: {}, data: { code: "SESSION_INVALIDATED", message: "请重新登录" } }));
    await expect(pending).rejects.toThrow();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("new-token");
    expect(expired).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("erp:session-expired", expired);
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    vi.unstubAllEnvs();
  }
});

describe("changePassword：会话操作超时边界", () => {
  it("改密后更新当前会话令牌，并保留另一个已登录会话", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "old-token");
    const request = vi.spyOn(api, "post").mockResolvedValueOnce({ data: { access_token: "updated-token" } } as never);
    await changePassword("old-pass", "new-pass-123");
    expect(request).toHaveBeenCalledWith("/auth/change-password", { old_password: "old-pass", new_password: "new-pass-123" }, { timeout: 5_000 });
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("updated-token");
    let finish!: () => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ data: { access_token: "stale-token" } } as never); }));
    const pending = changePassword("old-pass", "new-pass-123");
    localStorage.setItem(ACCESS_TOKEN_KEY, "new-login");
    finish();
    await pending;
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("new-login");
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    request.mockRestore();
  });

  it("缺少当前密码时立即拒绝且不发送请求", async () => {
    expectTypeOf(changePassword).parameter(0).toEqualTypeOf<string>();
    const request = vi.spyOn(api, "post").mockResolvedValue({ data: undefined } as never);
    await expect(changePassword("" as never, "new-pass-123")).rejects.toThrow("当前密码不能为空");
    expect(request).not.toHaveBeenCalled();
    request.mockRestore();
  });

});

describe("dev user：X-Dev-User 角色切换", () => {
  beforeEach(() => {
    localStorage.removeItem(DEV_USER_KEY);
  });

  it("setDevUser 写入 localStorage 且可读回", () => {
    expect(currentDevUser()).toBe("admin");
    setDevUser("finance");
    expect(localStorage.getItem(DEV_USER_KEY)).toBe("finance");
    expect(currentDevUser()).toBe("finance");
  });
});

it("划转响应丢失只核单，不重发划转，查无结果仍待确认", async () => {
  const data = { amount: "10", source_pool_id: 1, target_pool_id: 2 };
  const error = { ...axiosError({ hasResponse: false, code: "ERR_NETWORK" }) as object, config: { method: "post", url: "/transfers" } };
  const post = vi.spyOn(api, "post").mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ data: { transfer_id: "confirmed" } });
  try {
    await expect(transfersApi.create(data, "draft")).resolves.toEqual({ transfer_id: "confirmed" });
    expect(post.mock.calls.map(call => call[0])).toEqual(["/transfers", "/transfers/confirmation"]);
    expect(post.mock.calls[0][1]).toBe(JSON.stringify(data));
    expect(post.mock.calls[1][1]).toBe(post.mock.calls[0][1]);
    expect(post.mock.calls[1][2]?.headers?.["Idempotency-Key"]).toBe("draft");
    post.mockRejectedValueOnce(error).mockResolvedValueOnce({ data: null });
    await expect(transfersApi.create(data, "draft")).rejects.toBe(error);
    post.mockRejectedValueOnce({ ...error, response: { status: 422 } });
    await expect(transfersApi.create(data, "draft")).rejects.toBeDefined();
    expect(post).toHaveBeenCalledTimes(5);
  } finally {
    post.mockRestore();
  }
});

it("划转断网等待期间切换用户不会带着原草稿核单", async () => {
  const error = { ...axiosError({ hasResponse: false, code: "ERR_NETWORK" }) as object, config: { method: "post", url: "/transfers" } };
  const post = vi.spyOn(api, "post").mockRejectedValueOnce(error);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const owner = currentDevUser();
  vi.useFakeTimers();
  try {
    const result = transfersApi.create({ amount: "10" }, "draft").catch(cause => cause);
    await vi.advanceTimersByTimeAsync(100);
    expect(online).toHaveBeenCalled();
    setDevUser("changed-owner");
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    expect(await result).toBe(error);
    expect(post).toHaveBeenCalledOnce();
  } finally {
    setDevUser(owner);
    online.mockRestore();
    post.mockRestore();
    vi.useRealTimers();
  }
});

it("订单、押金、收支和返点断连后仅向对应核单接口查询原草稿", async () => {
  const day = "2026-12-12";
  const cases: [string, () => Promise<unknown>][] = [
    ["/orders", () => ordersApi.create({ order_type: "TH", trade_date: day }, "key")],
    ["/cashflows", () => cashflowsApi.create({ amount: "10" }, "key")],
    ["/orders/5/cashflows", () => orderCashflowsApi.create(5, { amount: "10" }, "key")],
    ["/deposits", () => depositsApi.create({ pool_id: 1, amount: "10", paid_on: day }, "key")],
    ["/deposits/3/returns", () => depositsApi.release(3, { amount: "10", released_on: day }, "key")],
    ["/deposits/3/losses", () => depositsApi.loss(3, { amount: "10", lost_on: day, category: "其他", reason: "损失" }, "key")],
    ["/rebates", () => rebatesApi.create({ source_order_id: 5, pool_id: 1, amount: "10", collected_on: day, rebate_type: "SELL" }, "key")],
  ];
  const post = vi.spyOn(api, "post");
  try {
    for (const [url, submit] of cases) {
      post.mockClear().mockRejectedValueOnce({ isAxiosError: true, code: "ERR_NETWORK", config: { method: "post", url } })
        .mockResolvedValueOnce({ data: { id: 19 } });
      await expect(submit()).resolves.toEqual({ id: 19 });
      expect(post.mock.calls.map(call => call[0])).toEqual([url, url + "/confirmation"]);
      expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
      expect(post.mock.calls[1][2]?.headers?.["Idempotency-Key"]).toBe("key");
    }
  } finally {
    post.mockRestore();
  }
});

it("核单仅使用已发送的请求快照，等待期间修改表单不会改变核对内容", async () => {
  const data = { amount: "10", form_extra: { memo: "原内容" } };
  const sent = JSON.stringify(data);
  const post = vi.spyOn(api, "post").mockRejectedValueOnce({
    isAxiosError: true, code: "ERR_NETWORK", config: { method: "post", url: "/cashflows", data: sent },
  }).mockResolvedValueOnce({ data: { id: 3 } });
  try {
    const pending = cashflowsApi.create(data, "original");
    data.amount = "20";
    data.form_extra.memo = "新内容";
    await pending;
    expect(post.mock.calls[0][1]).toBe(sent);
    expect(post.mock.calls[1][1]).toBe(sent);
  } finally {
    post.mockRestore();
  }
});

it("生产划转响应中断后记录最终核单结果，不把已入账记成失败", async () => {
  vi.stubEnv("PROD", true);
  const fetchLog = vi.fn().mockResolvedValue({ status: 204 });
  vi.stubGlobal("fetch", fetchLog);
  const adapter = api.defaults.adapter;
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  api.defaults.adapter = async config => {
    if (config.url === "/transfers") throw new axios.AxiosError("offline", "ERR_NETWORK", config);
    return { status: 200, statusText: "OK", config, data: { transfer_id: "confirmed" }, headers: {} };
  };
  try {
    await transfersApi.create({ amount: "10" }, "draft");
    await Promise.resolve();
    expect(fetchLog).toHaveBeenCalledTimes(1);
    expect(fetchLog.mock.calls[0][1].headers["X-ERP-Diagnostic"]).toContain("POST transfers network 0 confirmed");
  } finally {
    api.defaults.adapter = adapter;
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});


it("断网关闭后重开同一表单复用键，完成后允许另建，存储不保留业务原文", async () => {
  const keys: unknown[] = [];
  const adapter: AxiosAdapter = async config => {
    keys.push(config.headers.get("Idempotency-Key"));
    if (keys.length === 1) throw new axios.AxiosError("timeout", "ECONNABORTED", config);
    return { data: { id: 2 }, status: 201, statusText: "OK", headers: {}, config };
  };
  const body = { display_name: "仅用于测试的客户资料" };
  await expect(api.post("/customers", body, { adapter })).rejects.toThrow("timeout");
  expect(JSON.stringify(localStorage)).not.toContain(body.display_name);
  await api.post("/customers", body, { adapter });
  await api.post("/customers", body, { adapter });
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

it("服务端明确事务已回滚时只按原键重试一次", async () => {
  const keys: unknown[] = [];
  const adapter: AxiosAdapter = async config => {
    keys.push(config.headers.get("Idempotency-Key"));
    throw new axios.AxiosError("冲突", "ERR_BAD_REQUEST", config, undefined,
      { status: 409, statusText: "", headers: {}, data: { code: "TRANSACTION_ROLLED_BACK" }, config });
  };
  await expect(api.post("/transfers", { amount: "11" }, { adapter, headers: { "Idempotency-Key": "same" } })).rejects.toThrow();
  expect(keys).toEqual(["same", "same"]);
});


it("导入未收到回执后重开同一预检复用请求键，新预检使用新键", async () => {
  const keys: unknown[] = [];
  const adapter: AxiosAdapter = async config => {
    keys.push(config.headers.get("Idempotency-Key"));
    if (keys.length === 1) throw new axios.AxiosError("timeout", "ECONNABORTED", config);
    return { data: { batch_id: 7 }, status: 200, statusText: "OK", headers: {}, config };
  };
  const submit = (key: string, revision: string) => {
    const data = new FormData();
    data.append("file", new File(["订单隐私内容"], "订单隐私文件名.csv"));
    data.append("expected_revision", revision);
    return api.post("/order-imports/execute", data, { adapter, headers: { "Idempotency-Key": key } });
  };
  await expect(submit("original", "first")).rejects.toThrow("timeout");
  expect(JSON.stringify(localStorage)).not.toContain("订单隐私");
  await submit("reopened", "first");
  await submit("new", "second");
  expect(keys).toEqual(["original", "original", "new"]);
});

it("新增订单动作重试沿用原键，普通编辑不自动添加请求键", async () => {
  const original = api.defaults.adapter;
  const keys: unknown[] = [];
  api.defaults.adapter = async config => {
    keys.push(config.headers.get("Idempotency-Key"));
    if (keys.length === 1) throw new axios.AxiosError("timeout", "ECONNABORTED", config);
    return { data: { ok: true }, status: 200, statusText: "OK", headers: {}, config };
  };
  try {
    const form = { profile: {}, expected_profile: {}, events: [] };
    const append = () => ordersApi.updateExecution(8, { ...form, new_events: [
      { operation_type: "IMAGE", occurred_at: "2026-12-01T10:00:00" },
    ] });
    await expect(append()).rejects.toThrow("timeout");
    await append();
    await ordersApi.updateExecution(8, form);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBeUndefined();
  } finally {
    api.defaults.adapter = original;
  }
});

it("微信分析断连后沿用原键，服务端明确记录失败后只允许人工发起新一轮", async () => {
  const keys: unknown[] = [];
  const adapter: AxiosAdapter = async config => {
    keys.push(config.headers.get("Idempotency-Key"));
    if (keys.length === 1) throw new axios.AxiosError("timeout", "ECONNABORTED", config);
    if (keys.length === 2) throw new axios.AxiosError("分析失败", "ERR_BAD_RESPONSE", config, undefined,
      { status: 502, statusText: "", headers: {}, data: {
        code: "WECHAT_ANALYSIS_FAILED", message: "分析失败，请检查模型配置后重试", details: { analysis_id: 3 },
      }, config });
    return { data: { id: 4 }, status: 201, statusText: "OK", headers: {}, config };
  };
  const run = () => api.post("/wechat/conversations/27/analyses", { message_ids: [11] }, { adapter });
  await expect(run()).rejects.toThrow("timeout");
  const failure = await run().catch(normalizeError);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await run();
  expect(keys[2]).not.toBe(keys[0]);
  expect(failure).toMatchObject({ code: "WECHAT_ANALYSIS_FAILED" });
});
