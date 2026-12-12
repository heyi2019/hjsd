import { act, render, screen } from "@testing-library/react";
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
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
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
