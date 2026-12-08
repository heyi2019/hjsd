// @vitest-environment jsdom
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import axios, { type AxiosAdapter } from "axios";
import { cashflowsApi } from "@/shared/api/cashflows.api";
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

describe("normalizeError：只认 v1 统一错误结构", () => {
  it("统一结构 { code, message }", () => {
    const err = axiosError({ responseData: { code: "VALIDATION_ERROR", message: "金额不能为负" } });
    expect(normalizeError(err)).toEqual({ message: "金额不能为负", code: "VALIDATION_ERROR" });
  });

  it("不再兼容旧 detail 结构，统一结构优先", () => {
    const err = axiosError({
      responseData: { code: "X", message: "业务体", detail: { message: "框架体", code: "Y" } },
    });
    expect(normalizeError(err)).toEqual({ message: "业务体", code: "X" });
  });

  it("无响应体（后端不可达/CORS/超时）不抛错，给出可读文案", () => {
    const err = axiosError({ hasResponse: false, message: "Network Error" });
    const out = normalizeError(err);
    expect(typeof out.message).toBe("string");
    expect(out.message.length).toBeGreaterThan(0);
  });

  it("后端返回未结构化 500 时提示接口异常而不是误报连接失败", () => {
    const err = axiosError({ status: 500, responseData: "Internal Server Error" });
    expect(normalizeError(err)).toEqual({
      message: "后端接口返回异常，请查看后端日志。",
      code: "BACKEND_ERROR",
    });
  });

  it("健康检查返回 503 时提示后端或数据库未就绪", () => {
    const err = axiosError({ status: 503, responseData: { status: "error", database_status: "unavailable" } });
    expect(normalizeError(err).message).toContain("后端");
  });

  it("客户访问保护不可用时保留后端可执行的 503 提示", () => {
    const err = axiosError({ status: 503, responseData: { code: "RATE_LIMIT_STORE_UNAVAILABLE", message: "客户访问保护暂不可用，请稍后重试" } });
    expect(normalizeError(err)).toEqual({ code: "RATE_LIMIT_STORE_UNAVAILABLE", message: "客户访问保护暂不可用，请稍后重试" });
  });

  it("结构化 5xx 的英文原文不上屏，统一降级为中文兜底", () => {
    const err = axiosError({ status: 500, responseData: { code: "INTERNAL", message: "boom" } });
    expect(normalizeError(err)).toEqual({
      message: "后端接口返回异常，请查看后端日志。",
      code: "BACKEND_ERROR",
    });
  });

  it("4xx 业务中文文案原样透出，不被 5xx 兜底误伤", () => {
    const err = axiosError({ status: 422, responseData: { code: "BUSINESS_ERROR", message: "业务校验未通过" } });
    expect(normalizeError(err)).toEqual({ message: "业务校验未通过", code: "BUSINESS_ERROR" });
  });

  it("非 axios 错误也能安全转文案（不抛错即为达标）", () => {
    expect(normalizeError("boom")).toEqual({ message: "boom" });
    expect(normalizeError(new Error("炸了")).message).toBe("炸了");
    expect(errorMessage(new Error("炸了"))).toBe("炸了");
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

describe("errorMessage：展示层统一文案", () => {
  it("带 code 时只展示用户可执行的中文 message", () => {
    const err = axiosError({ responseData: { code: "POOL_ROUTE_MISSING", message: "未配置唯一的默认资金账户" } });
    expect(errorMessage(err)).toBe("未配置唯一的默认资金账户");
  });

  it("无 code 时只给 message", () => {
    const err = axiosError({ responseData: { message: "校验失败" } });
    expect(errorMessage(err)).toBe("校验失败");
  });
});

describe("checkBackendHealth：启动前置检查", () => {
  it("请求统一健康接口", async () => {
    const request = vi.spyOn(api, "get").mockResolvedValue({ data: { status: "ok" } } as never);
    await checkBackendHealth();
    expect(request).toHaveBeenCalledWith("/health", expect.objectContaining({ timeout: 3_000 }));
    request.mockRestore();
  });
});

describe("changePassword：会话操作超时边界", () => {
  it("改密后更新当前会话令牌，并保留另一个已登录会话", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "old-token");
    const request = vi.spyOn(api, "post").mockResolvedValueOnce({ data: { access_token: "updated-token" } } as never);
    await changePassword("old-pass", "new-pass-123");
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
  it("改密要求传入当前密码字符串，不保留旧的空值兼容", () => {
    expectTypeOf(changePassword).parameter(0).toEqualTypeOf<string>();
  });

  it("缺少当前密码时立即拒绝且不发送请求", async () => {
    const request = vi.spyOn(api, "post").mockResolvedValue({ data: undefined } as never);
    await expect(changePassword("" as never, "new-pass-123")).rejects.toThrow("当前密码不能为空");
    expect(request).not.toHaveBeenCalled();
    request.mockRestore();
  });

  it("改密请求使用 5 秒超时，避免错误旧密码长时间卡在 loading", async () => {
    const request = vi.spyOn(api, "post").mockResolvedValue({ data: undefined } as never);
    await changePassword("old-pass", "new-pass-123");
    expect(request).toHaveBeenCalledWith(
      "/auth/change-password",
      { old_password: "old-pass", new_password: "new-pass-123" },
      { timeout: 5_000 },
    );
    request.mockRestore();
  });
});

describe("dev user：X-Dev-User 角色切换", () => {
  beforeEach(() => {
    localStorage.removeItem(DEV_USER_KEY);
  });

  it("未设置时默认 admin", () => {
    expect(currentDevUser()).toBe("admin");
  });

  it("setDevUser 写入 localStorage 且可读回", () => {
    setDevUser("finance");
    expect(localStorage.getItem(DEV_USER_KEY)).toBe("finance");
    expect(currentDevUser()).toBe("finance");
  });
});

describe("API 客户端：仅走本地后端", () => {
  it("不再暴露云端模式开关", async () => {
    const clientModule = await import("@/shared/api/client");
    expect("CLOUD_MODE" in clientModule).toBe(false);
  });
});
