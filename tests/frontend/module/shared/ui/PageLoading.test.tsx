import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageLoading, PageLoadingProvider } from "@/shared/ui/PageLoading";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

it("快速打开不闪烁，提前卸载会清除显示与超时计时器", () => {
  const timers = vi.getTimerCount();
  const view = render(<PageLoading />);
  advance(149);
  expect(screen.queryByRole("status")).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(timers);
});

it("读取权限、打开外壳和进入页面连续计时，超时停转并提供手动重新加载", () => {
  const stage = (key: string) => <PageLoadingProvider>
    <PageLoading key={key} area={key === "page" ? "page" : "screen"} message={key} />
  </PageLoadingProvider>;
  const view = render(stage("permissions"));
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
  expect(screen.queryByText("局部加载")).toBeNull();
  view.rerender(<PageLoadingProvider>{null}</PageLoadingProvider>);
  await act(async () => { await Promise.resolve(); });
  view.rerender(<PageLoadingProvider><PageLoading area="page" /></PageLoadingProvider>);
  expect(screen.queryByRole("status")).toBeNull();
  advance(150);
  expect(screen.getByRole("status")).toHaveTextContent("正在打开…");
  view.unmount();
});
