import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useIdlePreload } from "@/shared/hooks/useIdlePreload";

it("省流和低速连接不排队预热，排队后开启省流也不再下载", async ({ onTestFinished }) => {
  const previous = Object.getOwnPropertyDescriptor(navigator, "connection");
  const network = { saveData: true, effectiveType: "4g" };
  Object.defineProperty(navigator, "connection", { configurable: true, value: network });
  const idle = vi.fn((_run: () => void) => 1);
  vi.stubGlobal("requestIdleCallback", idle);
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  onTestFinished(() => {
    vi.unstubAllGlobals();
    if (previous) Object.defineProperty(navigator, "connection", previous);
    else Reflect.deleteProperty(navigator, "connection");
  });
  const load = vi.fn(async () => {});
  const view = renderHook(() => useIdlePreload(true, [load]));
  expect(idle).not.toHaveBeenCalled();
  network.saveData = false;
  network.effectiveType = "2g";
  view.rerender();
  expect(idle).not.toHaveBeenCalled();
  network.effectiveType = "4g";
  view.rerender();
  expect(idle).toHaveBeenCalledTimes(1);
  network.saveData = true;
  idle.mock.calls[0][0]();
  await Promise.resolve();
  expect(load).not.toHaveBeenCalled();
  network.saveData = false;
  view.rerender();
  idle.mock.calls[1][0]();
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  view.unmount();
});
