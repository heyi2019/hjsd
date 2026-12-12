import { connectionFailed } from "@/shared/reload/recoveryPolicy";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectionNotice } from "@/app/ConnectionNotice";
import * as client from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";
import { optionSetsApi } from "@/shared/api/options.api";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";

vi.mock("@/shared/ui/appFeedback", () => ({ appMessage: { open: vi.fn(), destroy: vi.fn() } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function PeriodStatus() {
  const { ready } = useBusinessPeriod();
  return <span>{ready ? "已就绪" : "未就绪"}</span>;
}

it("断网只提示一次，恢复后重读当期配置并保留表单草稿", async () => {
  const probe = vi.spyOn(client, "getBackendVersion").mockRejectedValueOnce(new Error("offline")).mockResolvedValue("1.4.5");
  const load = vi.spyOn(optionSetsApi, "get").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  render(<><ConnectionNotice /><BusinessPeriodProvider><PeriodStatus /><input /></BusinessPeriodProvider></>);
  const draft = screen.getByRole("textbox") as HTMLInputElement;
  draft.value = "未提交内容";
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  expect(appMessage.open).toHaveBeenCalledTimes(1);
  expect(screen.getByText("未就绪")).toBeInTheDocument();
  // 已确认断网时，其他页面陆续失败不能绕过退避时间。
  await act(async () => {
    window.dispatchEvent(new Event(connectionFailed));
    await vi.advanceTimersByTimeAsync(2999);
  });
  expect(probe).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(2001); });
  expect(probe).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.getByText("已就绪")).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("未提交内容");
  expect(appMessage.open).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
});

it("后台暂停探测，回到前台合并重连，过期响应不能误报恢复", async () => {
  let finish!: (version: string) => void;
  const probe = vi.spyOn(client, "getBackendVersion").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const view = render(<ConnectionNotice />);
  window.dispatchEvent(new Event("offline"));
  await vi.advanceTimersByTimeAsync(30000);
  expect(probe).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  expect(probe).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("offline"));
  finish("1.4.5");
  await vi.advanceTimersByTimeAsync(1);
  expect(appMessage.open).toHaveBeenCalledTimes(1);
  view.unmount();
  await vi.advanceTimersByTimeAsync(60000);
  expect(probe).toHaveBeenCalledOnce();
});

it("主动取消不触发重连，并发接口超时仅探测一次，健康服务不报断网", async () => {
  const { default: axios } = await import("axios");
  const probe = vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.5");
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(<ConnectionNotice />);
  const request = (error: Error) => client.api.get("/test", {
    bypassCache: true, adapter: async () => { throw error; },
  } as never);
  await expect(request(new axios.CanceledError("cancel"))).rejects.toThrow("cancel");
  expect(probe).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  const results = await Promise.allSettled([
    request(new axios.AxiosError("timeout", "ECONNABORTED")),
    request(new axios.AxiosError("offline", "ERR_NETWORK")),
  ]);
  expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
  expect(probe).toHaveBeenCalledOnce();
  expect(appMessage.open).not.toHaveBeenCalled();
});

it("后台接口失败但未收到断网事件，回到前台合并探测并静默通知补读", async () => {
  const probe = vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.6");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const restored = vi.fn();
  window.addEventListener("erp:connection-restored", restored);
  const view = render(<ConnectionNotice />);
  try {
    window.dispatchEvent(new Event("erp:connection-failed"));
    window.dispatchEvent(new Event("erp:connection-failed"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(probe).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    expect(probe).toHaveBeenCalledOnce();
    expect(restored).toHaveBeenCalledOnce();
    expect(appMessage.open).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(probe).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    window.removeEventListener("erp:connection-restored", restored);
  }
});

it("探测中再次断网并恢复时，旧探测结束后立即合并补查一次", async () => {
  let finishOld!: (version: string) => void;
  const probe = vi.spyOn(client, "getBackendVersion")
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockResolvedValue("1.4.6");
  const view = render(<ConnectionNotice />);
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("focus"));
  expect(probe).toHaveBeenCalledOnce();
  await act(async () => { finishOld("1.4.5"); });
  expect(probe).toHaveBeenCalledTimes(2);
  expect(appMessage.open).toHaveBeenCalledTimes(2);
  expect(appMessage.open).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
  await vi.advanceTimersByTimeAsync(60000);
  expect(probe).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("前台网络闪断但健康检查通过时只补读失败资料一次，持续失败不循环", async () => {
  vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.6");
  const read = vi.fn(async (): Promise<string[]> => {
    window.dispatchEvent(new Event("erp:connection-failed"));
    throw Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
  });
  const view = render(<ConnectionNotice />);
  const { result, unmount } = renderHook(() => useReferenceList("employees", read));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.error).not.toBeNull();
  expect(appMessage.open).not.toHaveBeenCalled();
  read.mockResolvedValueOnce([]);
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  expect(read).toHaveBeenCalledTimes(3);
  expect(result.current.error).toBeNull();
  unmount();
  view.unmount();
});

it("当期配置闪断后静默补读，聚焦和重连同时发生只发一次请求", async () => {
  vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.6");
  const load = vi.spyOn(optionSetsApi, "get").mockImplementationOnce(async () => {
    window.dispatchEvent(new Event("erp:connection-failed"));
    throw Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
  }).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  render(<><ConnectionNotice /><BusinessPeriodProvider><PeriodStatus /></BusinessPeriodProvider></>);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.getByText("已就绪")).toBeInTheDocument();
  expect(appMessage.open).not.toHaveBeenCalled();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("erp:connection-restored"));
  });
  expect(load).toHaveBeenCalledTimes(3);
});

it("当期配置在重连后才返回网络错误时补读一次，不并发重发", async () => {
  let rejectOld!: (error: Error) => void;
  const load = vi.spyOn(optionSetsApi, "get")
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }))
    .mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  render(<BusinessPeriodProvider><PeriodStatus /></BusinessPeriodProvider>);
  window.dispatchEvent(new Event("erp:connection-restored"));
  expect(load).toHaveBeenCalledOnce();
  await act(async () => { rejectOld(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })); });
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.getByText("已就绪")).toBeInTheDocument();
});

it("查询切换条件、卸载或更换凭据后不补读旧数据", () => {
  const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
  const retry = vi.fn();
  const { result, unmount } = renderHook(() => useRecoverableQuery(true));
  const query = result.current;
  query.onFailure(query.start(), offline, retry);
  query.start();
  window.dispatchEvent(new Event("erp:connection-restored"));
  expect(retry).not.toHaveBeenCalled();
  const previous = localStorage.getItem(client.DEV_USER_KEY);
  try {
    const token = query.start();
    query.onFailure(token, offline, retry);
    client.setDevUser("different-test-user");
    expect(query.isCurrent(token)).toBe(false);
    client.setDevUser(previous || "admin");
    expect(query.isCurrent(token)).toBe(false);
    window.dispatchEvent(new Event("erp:connection-restored"));
    expect(retry).not.toHaveBeenCalled();
    query.onFailure(query.start(), offline, retry);
    unmount();
    window.dispatchEvent(new Event("erp:connection-restored"));
    expect(retry).not.toHaveBeenCalled();
  } finally {
    if (previous === null) localStorage.removeItem(client.DEV_USER_KEY);
    else localStorage.setItem(client.DEV_USER_KEY, previous);
  }
});

it("重连早于旧查询报错时补读一次，下一次失败不复用旧重连", async () => {
  vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.6");
  render(<ConnectionNotice />);
  const { result } = renderHook(() => useRecoverableQuery(true));
  const query = result.current;
  const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
  const first = query.start();
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  const retry = vi.fn(() => query.start());
  query.onFailure(first, offline, retry);
  await vi.advanceTimersByTimeAsync(1);
  expect(retry).toHaveBeenCalledOnce();
  query.onFailure(retry.mock.results[0].value, offline, retry);
  await vi.advanceTimersByTimeAsync(1);
  expect(retry).toHaveBeenCalledOnce();
});

it("重连后后台才报错的员工资料回到前台只补读一次，卸载后不再补读", async () => {
  vi.spyOn(client, "getBackendVersion").mockResolvedValue("1.4.6");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  render(<ConnectionNotice />);
  let fail!: (reason: Error) => void;
  const pending = new Promise<string[]>((_, reject) => { fail = reject; });
  const read = vi.fn(async () => ["员工"]).mockReturnValueOnce(pending);
  const closedRead = vi.fn(async () => ["员工"]).mockReturnValueOnce(pending);
  const { result } = renderHook(() => useReferenceList("employees", read));
  const closed = renderHook(() => useReferenceList("employees", closedRead));
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  visibility.mockReturnValue("hidden");
  await act(async () => { fail(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })); });
  expect(read).toHaveBeenCalledOnce();
  closed.unmount();
  visibility.mockReturnValue("visible");
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.items).toEqual(["员工"]);
  expect(closedRead).toHaveBeenCalledOnce();
});
