/// <reference types="vitest/jsdom" />
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { renderApp } from "@fixtures/shared/render";
import { weiboProductsApi } from "@/shared/api/weiboProducts.api";
import { weiboWorkbenchApi, type WeiboState } from "@/shared/api/weiboWorkbench.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { WeiboPublisherPage } from "@/workbench/weibo_publisher/WeiboPublisherPage";
import { collectionPlan } from "@/workbench/weibo_publisher/CollectionSettings";

it("ERP 采集设置保留折后价范围与每日多个时刻，拒绝倒置范围", () => {
  const form = {minCost:"20.01",maxCost:"100",system:"aq",within:"all",from:"",until:"",pages:"2",
    mode:"tiers",markup:"10",fixed:"",tiers:"0 10\n100 5",enabled:true,times:"15:00、09:00、09:00"};
  expect(collectionPlan(form)).toMatchObject({times:["09:00","15:00"],pages:2,
    pricing:{tiers:[{min:"0",rate:"10"},{min:"100",rate:"5"}]},filters:{minCost:"20.01",maxCost:"100"}});
  expect(()=>collectionPlan({...form,minCost:"101"})).toThrow("区间");
  expect(()=>collectionPlan({...form,times:"25:00"})).toThrow("时刻");
});

const state: WeiboState = {
  revision: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  jobs: [
    { id: "1", goods: "001", code: "YYW001", status: "ready", batch: "b", price: "110.00", payload: { count: 2 } },
    { id: "2", goods: "002", code: "YYW002", status: "sent", batch: "b", price: "120.00", payload: { count: 1 } },
  ],
  archives: [], captures: [], assets: [],
  settings: { interval: "60", daily: "10", topics: "", nextCode: "YYW001",
    markup: null, collectionPlan: null, collectionReport: "" },
};

beforeEach(() => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [] });
  vi.spyOn(listColumnsApi, "all").mockResolvedValue([]);
  vi.spyOn(weiboWorkbenchApi, "openWebsite").mockResolvedValue(undefined);
  vi.spyOn(weiboWorkbenchApi, "loginView").mockResolvedValue({ waiting: true });
  vi.spyOn(weiboWorkbenchApi, "load").mockResolvedValue(state);
  vi.spyOn(weiboWorkbenchApi, "save").mockResolvedValue(state);
  vi.spyOn(weiboWorkbenchApi, "submit").mockResolvedValue({ id: 7, action: "collect", status: "QUEUED",
    payload: {}, progress: null, result: null, error: "", attempt: 0 });
  vi.spyOn(weiboWorkbenchApi, "commands").mockResolvedValue([]);
  onTestFinished(() => { vi.restoreAllMocks(); });
  const url = location.href;
  onTestFinished(() => jsdom.reconfigure({ url }));
  jsdom.reconfigure({ url: "http://127.0.0.1:5188/#/workbench/weibo" });
});

function visit(user = "admin") {
  return renderApp(<MemoryRouter initialEntries={["/workbench/weibo"]}><Routes>
    <Route path="/workbench/weibo" element={<WeiboPublisherPage />} />
    <Route path="/workbench" element={<p>工作台首页</p>} />
  </Routes></MemoryRouter>, { user });
}

it("无权限的直链返回工作台，不加载工作台状态", async () => {
  visit("viewer");
  expect(await screen.findByText("工作台首页")).toBeVisible();
  expect(weiboWorkbenchApi.load).not.toHaveBeenCalled();
});

it("手机直接打开铺货链接时管理员也只看到工作台", async () => {
  const media = window.matchMedia("(max-width: 640px)");
  const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)"),
  }));
  onTestFinished(() => spy.mockRestore());
  visit();
  expect(await screen.findByText("工作台首页")).toBeVisible();
});

it("采集工作台展示完整采集条件与三个动作按钮，并按参数下发命令", async () => {
  visit();
  expect(await screen.findByText("采集条件与定价")).toBeVisible();
  expect(screen.getByText("目标超话")).toBeVisible();
  expect(screen.getByRole("button", { name: "只采集" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "采集并入队" }));
  await waitFor(() => expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("collect",
    expect.objectContaining({ pages: 1, batch: true, existing: false })));
  expect(await screen.findByText(/已提交任务/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "已采集入队" }));
  await waitFor(() => expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("collect",
    expect.objectContaining({ batch: true, existing: true })));
});

it("两个官网入口直接启动本机窗口，ERP 不再代收手机号和短信", async () => {
  visit();
  for (const [name, platform] of [["氪金联盟", "merchant"], ["微博", "weibo"]]) {
    const button = await screen.findByRole("button", { name: name + "用 Chrome 打开官网" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(weiboWorkbenchApi.openWebsite).toHaveBeenLastCalledWith(platform, expect.anything());
  }
  expect(weiboWorkbenchApi.loginView).not.toHaveBeenCalled();
  expect(screen.queryByText("已登录")).toBeNull();
  expect(screen.queryByText("关闭登录窗口")).toBeNull();
  expect(screen.queryByPlaceholderText("11 位手机号")).toBeNull();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("等待官网登录时防重，关闭后忽略旧窗口回写", async () => {
  let resolve!: (v: { loggedIn: boolean }) => void;
  vi.mocked(weiboWorkbenchApi.loginView).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  visit();
  const button = await screen.findByRole("button", { name: "微博云端登录" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(weiboWorkbenchApi.loginView).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "关闭登录窗口" }));
  resolve({ loggedIn: true });
  await waitFor(() => expect(button).toBeEnabled());
  expect(within(screen.getByRole("region", { name: "微博" })).queryByText("已登录")).toBeNull();
});

it("发布队列和记录提供台账导出，取消公开发布不提交任务", async () => {
  visit();
  fireEvent.click(await screen.findByRole("tab", { name: "发布队列" }));
  expect(await screen.findByRole("button", { name: "导出台账" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  const dialog = await screen.findByRole("dialog", { name: "确认公开发布微博？" });
  expect(within(dialog).getByText(/待发布及暂停共 1 条，间隔至少 60 秒，每日上限 10 条/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "发布记录" }));
  expect(screen.getByRole("button", { name: "导出台账" })).toBeVisible();
});

it("发布队列按状态过滤任务，发布频率走 state API 保存", async () => {
  visit();
  fireEvent.click(await screen.findByRole("tab", { name: "发布队列" }));
  expect(await screen.findByText("YYW001")).toBeVisible();
  expect(screen.queryByText("YYW002")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "发布设置" }));
  fireEvent.change(await screen.findByLabelText("发布间隔（秒）"), { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "保存发布频率" }));
  await waitFor(() => expect(weiboWorkbenchApi.save).toHaveBeenCalledWith(
    expect.objectContaining({ settings: expect.objectContaining({ interval: "90" }) })));
});

it("采集页展示最近任务与任务失败原因", async () => {
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValue([{
    id: 9, action: "collect", status: "FAILED", payload: {}, progress: null,
    result: null, error: "请先登录氪金联盟", attempt: 1,
  }]);
  visit();
  expect(await screen.findByText("最近任务")).toBeVisible();
  expect(await screen.findByText("请先登录氪金联盟")).toBeVisible();
  expect(screen.getByText("执行失败")).toBeVisible();
});


it("氪金联盟认证完成后释放窗口并允许个人微博登录", async () => {
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValueOnce({ loggedIn: true });
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟云端登录" }));
  expect(await within(screen.getByRole("region", { name: "氪金联盟" })).findByText("已登录")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "微博云端登录" }));
  expect(weiboWorkbenchApi.loginView).toHaveBeenLastCalledWith(expect.objectContaining({ platform: "weibo" }),
    "open", undefined, expect.anything());
});

it("云端弹窗被阻止时不创建无人操作的登录会话", async () => {
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  vi.spyOn(window, "open").mockReturnValue(null);
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟云端登录" }));
  expect(await screen.findByText(/浏览器阻止了登录窗口/)).toBeVisible();
  expect(weiboWorkbenchApi.loginView).not.toHaveBeenCalled();
});

it("云端独立窗口显示官网并在确认登录后自动关闭", async () => {
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValueOnce({ image: "data:image/jpeg;base64,AA==" })
    .mockResolvedValue({ loggedIn: true });
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟云端登录" }));
  await waitFor(() => expect(popup.document.querySelector("img")?.alt).toBe("氪金联盟官网"));
  expect(popup.document.querySelector("input")).toBeNull();
  await waitFor(() => expect(popup.close).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(await within(screen.getByRole("region", { name: "氪金联盟" })).findByText("已登录")).toBeVisible();
  const calls = vi.mocked(weiboWorkbenchApi.loginView).mock.calls;
  expect(calls[0][0]).toEqual(calls[1][0]);
  expect(calls.map(c => c[1])).toEqual(["open", "check"]);
});

it("云端弹窗切换至本页时沿用同一官网会话", async () => {
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValue({ image: "data:image/jpeg;base64,AA==" });
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟云端登录" }));
  await waitFor(() => expect(popup.document.querySelector("img")).not.toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "在本页继续验证" }));
  expect(screen.getByRole("img", { name: "氪金联盟官网" })).toBeVisible();
  expect(popup.close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "关闭登录窗口" }));
  const calls = vi.mocked(weiboWorkbenchApi.loginView).mock.calls;
  expect(calls.filter(c => c[1] === "open")).toHaveLength(1);
  expect(calls[calls.length - 1]?.[1]).toBe("close");
  expect(calls[calls.length - 1]?.[0]).toEqual(calls[0][0]);
});

it("第三方状态按平台独立检查，不打开登录窗口或提交任务", async () => {
  const popup = vi.spyOn(window, "open").mockReturnValue(null);
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValueOnce({ loggedIn: true }).mockResolvedValueOnce({ loggedIn: false });
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "检查氪金联盟登录状态" }));
  expect(await screen.findByText("已登录")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "检查微博登录状态" }));
  expect(await screen.findByText("未登录")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "氪金联盟" })).getByText("已登录")).toBeVisible();
  expect(vi.mocked(weiboWorkbenchApi.loginView).mock.calls.map(([t, m]) => [t.platform, m]))
    .toEqual([["merchant", "status"], ["weibo", "status"]]);
  expect(popup).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});
