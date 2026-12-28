import { settingsEntryRead } from "@/shared/state/settingsEntryRead";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsResource } from "@/shared/state/useSettingsResource";

describe("useSettingsResource", () => {
  it("加载失败后可以通过 reload 重试", async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error("settings unavailable"))
      .mockResolvedValueOnce(["recovered"]);

    const { result } = renderHook(() => useSettingsResource(load));

    await waitFor(() => expect(result.current.error?.message).toBe("settings unavailable"));
    expect(result.current.data).toBeNull();

    await act(async () => { await result.current.reload(); });

    await waitFor(() => expect(result.current.data).toEqual(["recovered"]));
    expect(result.current.error).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("网络恢复只补读首次失败的设置，已加载的编辑内容不自动覆盖", async () => {
    const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    const load = vi.fn().mockRejectedValueOnce(offline).mockResolvedValueOnce(["原配置"]).mockRejectedValueOnce(offline);
    const { result } = renderHook(() => useSettingsResource(load));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
    expect(result.current.data).toEqual(["原配置"]);
    await act(async () => { await result.current.reload(); });
    await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(result.current.data).toEqual(["原配置"]);
  });

  it("错误回调变化不重新加载，失败时使用最新提示处理", async () => {
    let reject!: (cause: Error) => void;
    const pending = new Promise<string[]>((_resolve, fail) => { reject = fail; });
    const load = vi.fn().mockReturnValue(pending);
    const first = vi.fn();
    const latest = vi.fn();
    const { result, rerender } = renderHook(({ onError }) => useSettingsResource(load, { onError }), {
      initialProps: { onError: first },
    });
    rerender({ onError: latest });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("读取失败")); });
    expect(result.current.error?.message).toBe("读取失败");
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith(expect.objectContaining({ message: "读取失败" }));
  });

  it("切换加载目标后立即隐藏旧数据，失败不会恢复旧目标", async () => {
    let rejectNext!: (error: Error) => void;
    const next = new Promise<string[]>((_resolve, reject) => { rejectNext = reject; });
    const first = vi.fn().mockResolvedValue(["旧配置"]);
    const second = vi.fn().mockReturnValue(next);
    const { result, rerender } = renderHook(({ load }) => useSettingsResource(load), { initialProps: { load: first } });
    await waitFor(() => expect(result.current.data).toEqual(["旧配置"]));
    rerender({ load: second });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => { rejectNext(new Error("新配置读取失败")); });
    expect(result.current.error?.message).toBe("新配置读取失败");
    expect(result.current.data).toBeNull();
  });

  it("旧目标请求失败不能覆盖新目标或触发旧错误提示", async () => {
    let rejectOld!: (error: Error) => void;
    const old = new Promise<string[]>((_resolve, reject) => { rejectOld = reject; });
    const first = vi.fn().mockReturnValue(old);
    const second = vi.fn().mockResolvedValue(["新配置"]);
    const onError = vi.fn();
    const { result, rerender } = renderHook(({ load }) => useSettingsResource(load, { onError }), { initialProps: { load: first } });
    rerender({ load: second });
    await waitFor(() => expect(result.current.data).toEqual(["新配置"]));
    await act(async () => { rejectOld(new Error("旧请求失败")); });
    expect(result.current.data).toEqual(["新配置"]);
    expect(result.current.error).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("同一目标刷新失败时保留已加载的数据并报告错误", async () => {
    const load = vi.fn().mockResolvedValueOnce(["已有配置"]).mockRejectedValueOnce(new Error("刷新失败"));
    const { result } = renderHook(() => useSettingsResource(load));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data).toEqual(["已有配置"]));
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.reload(); });
    expect(result.current.data).toEqual(["已有配置"]);
    expect(result.current.error?.message).toBe("刷新失败");
  });

  it("旧目标持有的 reload 不能打断新目标的加载", async () => {
    let finish!: (value: string[]) => void;
    const pending = new Promise<string[]>((resolve) => { finish = resolve; });
    const first = vi.fn().mockResolvedValue(["旧配置"]);
    const second = vi.fn().mockReturnValue(pending);
    const { result, rerender, unmount } = renderHook(({ load }) => useSettingsResource(load), { initialProps: { load: first } });
    await waitFor(() => expect(result.current.data).toEqual(["旧配置"]));
    const oldReload = result.current.reload;
    rerender({ load: second });
    await act(async () => { await oldReload(); });
    expect(first).toHaveBeenCalledTimes(1);
    await act(async () => { finish(["新配置"]); await pending; });
    expect(result.current.data).toEqual(["新配置"]);
    expect(result.current.loading).toBe(false);
    const reload = result.current.reload;
    unmount();
    await act(async () => { await reload(); });
    expect(second).toHaveBeenCalledTimes(1);
  });

});

describe("设置页直达请求", () => {
  beforeEach(() => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "#/settings/appearance");
    return () => window.history.replaceState(null, "", previous);
  });

  it("首屏复用一次外壳读取，手动重载仍读最新配置", async () => {
    const entry = settingsEntryRead<string>("/settings/appearance");
    const load = vi.fn().mockResolvedValue("最新配置");
    entry.offer(Promise.resolve("直达配置"), () => true);
    const read = () => entry.read(load);
    const { result } = renderHook(() => useSettingsResource(read));
    await waitFor(() => expect(result.current.data).toBe("直达配置"));
    expect(load).not.toHaveBeenCalled();
    await act(async () => { await result.current.reload(); });
    expect(result.current.data).toBe("最新配置");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("离开设置、切换会话或外壳请求失败后独立读取", async () => {
    const entry = settingsEntryRead<string>("/settings/appearance");
    const load = vi.fn().mockResolvedValue("新配置");
    entry.offer(Promise.resolve("旧配置"), () => true);
    entry.clear();
    expect(await entry.read(load)).toBe("新配置");
    entry.offer(Promise.resolve("旧配置"), () => false);
    expect(await entry.read(load)).toBe("新配置");
    entry.offer(Promise.reject(new Error("已取消")), () => true);
    expect(await entry.read(load)).toBe("新配置");
    expect(load).toHaveBeenCalledTimes(3);
  });
});
