import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageLoading, PageLoadingProvider } from "@/shared/ui/PageLoading";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

it("默认首帧显示加载反馈，提前卸载清除超时计时器", () => {
  const timers = vi.getTimerCount();
  const view = render(<PageLoading />);
  expect(screen.getByRole("status")).toHaveTextContent("正在打开…");
  view.unmount();
  expect(vi.getTimerCount()).toBe(timers);
});

it("客户入口立即显示提示，外壳和面板交接时连续计时，超时仍可重试", () => {
  const stage = (key: string) => <PageLoadingProvider>
    <PageLoading key={key} area="page" message={key} />
  </PageLoadingProvider>;
  const view = render(stage("客户入口"));
  expect(screen.getByRole("status")).toHaveTextContent("客户入口");
  advance(60);
  view.rerender(stage("客户档案"));
  expect(screen.getByRole("status")).toHaveTextContent("客户档案");
  advance(14940);
  expect(screen.getByRole("button", { name: "重新加载" })).toBeEnabled();
  view.unmount();
});

it("读取权限、打开外壳和进入页面连续计时，超时停转并提供手动重新加载", () => {
  const stage = (key: string) => <PageLoadingProvider>
    <PageLoading key={key} area={key === "page" ? "page" : "screen"} message={key} />
  </PageLoadingProvider>;
  const view = render(stage("permissions"));
  expect(screen.getByRole("status")).toHaveTextContent("permissions");
  advance(100);
  view.rerender(stage("shell"));
  advance(50);
  expect(screen.getByRole("status")).toHaveTextContent("shell");
  view.rerender(stage("page"));
  expect(screen.getByRole("status")).toHaveTextContent("page");
  advance(14850);
  expect(screen.getByRole("button", { name: "重新加载" })).toBeEnabled();
  expect(screen.getByRole("status")).toHaveTextContent("加载超时");
  expect(screen.queryByText("page")).toBeNull();
  view.unmount();
});

it("页面加载结束后下次重新计时，局部面板独立等待", async () => {
  const view = render(<PageLoadingProvider><PageLoading area="screen" /></PageLoadingProvider>);
  advance(200);
  view.rerender(<PageLoadingProvider><PageLoading area="screen" /><PageLoading message="局部加载" /></PageLoadingProvider>);
  expect(screen.getByText("局部加载")).toBeVisible();
  view.rerender(<PageLoadingProvider>{null}</PageLoadingProvider>);
  await act(async () => { await Promise.resolve(); });
  view.rerender(<PageLoadingProvider><PageLoading area="page" /></PageLoadingProvider>);
  expect(screen.getByRole("status")).toHaveTextContent("正在打开…");
  advance(14999);
  expect(screen.getByRole("status")).toHaveTextContent("正在打开…");
  view.unmount();
});
