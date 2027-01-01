/// <reference types="vitest/jsdom" />
import { useOfficialLogin } from "@/workbench/weibo_publisher/login/useOfficialLogin";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { renderApp } from "@fixtures/shared/render";
import { weiboProductsApi } from "@/shared/api/weiboProducts.api";
import { weiboWorkbenchApi, type WeiboState } from "@/shared/api/weiboWorkbench.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { WeiboPublisherPage } from "@/workbench/weibo_publisher/WeiboPublisherPage";
import { collectionPlan } from "@/workbench/weibo_publisher/collection/collectionPlan";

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
  vi.stubGlobal("WebSocket", undefined);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [] });
  vi.spyOn(listColumnsApi, "all").mockResolvedValue([]);
  vi.spyOn(weiboWorkbenchApi, "openWebsite").mockResolvedValue(undefined);
  vi.spyOn(weiboWorkbenchApi, "assistantStatus").mockResolvedValue(false);
  vi.spyOn(weiboWorkbenchApi, "loginView").mockResolvedValue({ waiting: true });
  vi.spyOn(weiboWorkbenchApi, "load").mockResolvedValue(state);
  vi.spyOn(weiboWorkbenchApi, "reviews").mockResolvedValue({revision:state.revision, items:[]});
  vi.spyOn(weiboWorkbenchApi, "saveReviews").mockResolvedValue({version:"11111111-1111-1111-1111-111111111111"});
  vi.spyOn(weiboWorkbenchApi, "saveSettings").mockResolvedValue(state);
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
  expect(weiboWorkbenchApi.assistantStatus).not.toHaveBeenCalled();
});

it("手机直接打开铺货链接时管理员也只看到工作台", async () => {
  const media = window.matchMedia("(max-width: 640px)");
  const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)"),
  }));
  onTestFinished(() => spy.mockRestore());
  visit();
  expect(await screen.findByRole("button", { name: "返回工作台" })).toBeVisible();
  expect(screen.getByText(/请在电脑上启动微博助手/)).toBeVisible();
  expect(weiboWorkbenchApi.assistantStatus).not.toHaveBeenCalled();
});

it("采集工作台只采集商品，批量入队须走审核入口", async () => {
  visit();
  expect(await screen.findByText("采集条件与定价")).toBeVisible();
  expect(screen.getByText("目标超话")).toBeVisible();
  expect(screen.getByRole("button", { name: "只采集" })).toBeVisible();
  expect(screen.queryByRole("button", {name:"采集并入队"})).toBeNull();
  expect(screen.queryByRole("button", {name:"已采集入队"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"只采集"}));
  await waitFor(() => expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("collect",
    expect.objectContaining({pages:1, batch:false, existing:false})));
  expect(await screen.findByText(/已提交任务/)).toBeVisible();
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
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  visit();
  const button = await screen.findByRole("button", { name: "微博助手登录" });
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
  await waitFor(() => expect(weiboWorkbenchApi.saveSettings).toHaveBeenCalledWith(
    { revision: state.revision, settings: expect.objectContaining({ interval: "90" }) }));
});




it("云端弹窗被阻止时不创建无人操作的登录会话", async () => {
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  vi.spyOn(window, "open").mockReturnValue(null);
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟助手登录" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟助手登录" }));
  await waitFor(() => expect(popup.document.querySelector("img")?.alt).toBe("氪金联盟官网"));
  expect(popup.document.querySelector("input")).toBeNull();
  await waitFor(() => expect(popup.close).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(await within(screen.getByRole("region", { name: "氪金联盟" })).findByText("已登录")).toBeVisible();
  const calls = vi.mocked(weiboWorkbenchApi.loginView).mock.calls;
  expect(calls[0][0]).toEqual(calls[1][0]);
  expect(calls.map(c => c[1])).toEqual(["open", "check"]);
  fireEvent.click(screen.getByRole("button", { name: "微博助手登录" }));
  expect(weiboWorkbenchApi.loginView).toHaveBeenLastCalledWith(expect.objectContaining({ platform: "weibo" }),
    "open", undefined, expect.anything());
});

it("云端弹窗切换至本页时沿用同一官网会话", async () => {
  vi.stubGlobal("isSecureContext", true);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValue({ image: "data:image/jpeg;base64,AA==" });
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "氪金联盟助手登录" }));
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

it("云端登录连续输入不等待截图，连接断开后不重放已发送按键", async () => {
  const packets: string[] = [];
  let socket!: MockConnection;
  class MockConnection {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    onopen = () => {};
    onmessage = (_event: { data: string }) => {};
    onclose = () => {};
    send = (data: string) => packets.push(data);
    close = vi.fn();
    constructor(readonly url: URL) { socket = this; }
  }
  vi.stubGlobal("WebSocket", MockConnection);
  vi.stubGlobal("isSecureContext", true);
  vi.spyOn(window, "open").mockReturnValue(null);
  vi.mocked(weiboWorkbenchApi.loginView).mockResolvedValue({ image: "data:image/jpeg;base64,AA==" });
  visit();
  fireEvent.click(await screen.findByRole("button", {name: "氪金联盟助手登录"}));
  fireEvent.click(await screen.findByRole("button", {name: "在本页打开氪金联盟官网"}));
  const image = await screen.findByRole("img", { name: "氪金联盟官网" });
  expect(socket.url.href).toBe("ws://127.0.0.1:5188/api/workbench/weibo/commands/login-stream");
  socket.onopen();
  socket.onmessage({data: '{"ready":true}'});
  for (const key of ["1", "2", "Backspace", "3"]) fireEvent.keyDown(image, {key});
  expect(packets.slice(1).map(p => JSON.parse(p).key)).toEqual(["1", "2", "Backspace", "3"]);
  expect(weiboWorkbenchApi.loginView).toHaveBeenCalledTimes(1);
  socket.onclose();
  await waitFor(() => expect(weiboWorkbenchApi.loginView).toHaveBeenCalledTimes(2));
  expect(vi.mocked(weiboWorkbenchApi.loginView).mock.calls[1][2]).toBeUndefined();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("本机 Chrome 单页采集只提交商品资料和游戏截图，取消定时不提交任务", async () => {
  const row = { goods: "12345", cost: "10.30", game: "王者荣耀/苹果QQ", title: "英雄皮肤资料", listedAt: "2026-12-20 12:34" };
  const sendMessage = vi.fn(async (_id: string, action: string | { action: string }) => {
    if (typeof action === "string") return { connected: true, merchant: "panel" };
    if (action.action === "wangzhe-page") return { batch: "batch", items: [{ ...row, extra: "ignored" }] };
    return { images: ["image"], filtered: 2 };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const sync = vi.spyOn(weiboWorkbenchApi, "importChromePage").mockResolvedValue({ count: 1, revision: "next" });
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValue([{
    id: 9, action: "collect", status: "FAILED", payload: {}, progress: null,
    result: null, error: "请先登录氪金联盟", attempt: 1,
  }]);
  visit();
  expect(await screen.findByText("最近任务")).toBeVisible();
  expect(await screen.findByText("请先登录氪金联盟")).toBeVisible();
  expect(screen.getByText("执行失败")).toBeVisible();
  fireEvent.click(await screen.findByText("1 分钟后采集一次"));
  fireEvent.click(screen.getByText("取消本次定时"));
  expect(await screen.findByText("扩展已连接")).toBeVisible();
  expect(screen.getByText("氪金联盟已登录")).toBeVisible();
  expect(sendMessage.mock.calls.every(([, value]) => value === "connection-status")).toBe(true);
  fireEvent.click(screen.getByText("采集第一页"));
  expect(await screen.findByText(/已同步 1 件王者荣耀商品/)).toBeVisible();
  expect(sync).toHaveBeenCalledWith(state.revision, [{ ...row, images: ["image"], filtered: 2 }], expect.any(AbortSignal));
  expect(sendMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ action: "wangzhe-page", page: 1 }));
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("本机 Chrome 检测连接区分离线、登录待确认和官网需登录，不触发采集", async () => {
  const sendMessage = vi.fn().mockRejectedValueOnce(new Error("not installed"))
    .mockResolvedValueOnce({ connected: true, merchant: "unknown" })
    .mockResolvedValue({ connected: true, merchant: "login" });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const sync = vi.spyOn(weiboWorkbenchApi, "importChromePage");
  visit();
  expect(await screen.findByText("扩展未连接")).toBeVisible();
  fireEvent.click(screen.getByText("检测连接"));
  expect(await screen.findByText("氪金联盟登录待确认")).toBeVisible();
  fireEvent.focus(window);
  expect(await screen.findByText("氪金联盟需登录")).toBeVisible();
  expect(sendMessage.mock.calls.every(([, action]) => action === "connection-status")).toBe(true);
  expect(sync).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("Chrome 采集按表单页数翻页，过滤重复编号和缺图商品，逐件使用新版本", async () => {
  const seen: number[] = [];
  const sendMessage = vi.fn(async (_id: string, message: {action?:string; page?:number; goods?:string}) => {
    if (message.action === "wangzhe-page") {
      seen.push(message.page!);
      const ids = message.page === 1 ? ["11111", "22222"] : ["11111", "33333"];
      return { batch: "group", next: true, items: ids.map(goods => ({ goods, cost: "100", game: "王者荣耀", title: "商品描述" })) };
    }
    if (message.action === "wangzhe-photos") return { images: message.goods === "22222" ? [] : ["image"] };
    return { connected: true, merchant: "panel" };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const sync = vi.spyOn(weiboWorkbenchApi, "importChromePage").mockResolvedValue({ count: 1, revision: "next" });
  visit();
  fireEvent.change(await screen.findByLabelText("采集页数"), { target: { value: "2" } });
  fireEvent.click(screen.getByText("按条件采集"));
  expect(await screen.findByText(/已同步 2 件王者荣耀商品、2 张游戏截图/)).toBeVisible();
  expect(screen.getByText(/无可用游戏截图 1 件/)).toBeVisible();
  expect(seen).toEqual([1, 2]);
  expect(sync.mock.calls.map(([revision, rows]) => [revision, rows[0].goods])).toEqual([[state.revision, "11111"], ["next", "33333"]]);
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("单件预览按折后提货价计价并跳过已用编号，不入队不写入", async () => {
  const goods = "7654321";
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({...state,
    captures: [{goods, syncedAt: 1, payload: {cost:"10.05", warehouse:true, discounted:true,
      title: goods + " 贵族10 123英雄【荣耀典藏】：测试", facts:"营地 99112233", camp:"99112233"}}],
    assets:[{storageKey:"shots:" + goods, images:[], deferred:true}]});
  vi.spyOn(weiboWorkbenchApi, "assets").mockResolvedValue([{storageKey:"shots:" + goods, images:["data:image/jpeg;base64,QUJD"]}]);
  visit();
  const preview = await screen.findByText("生成预览");
  expect(weiboWorkbenchApi.assets).not.toHaveBeenCalled();
  fireEvent.click(preview);
  expect(weiboWorkbenchApi.assets).toHaveBeenCalledWith(state.revision, [goods]);
  const copy = await screen.findByPlaceholderText("生成后可编辑") as HTMLTextAreaElement;
  expect(copy.value).toContain("¥11.06 ｜ YYW003");
  expect(copy.value).toContain("123英雄");
  expect(copy.value).not.toMatch(/7654321|99112233|营地/);
  expect(screen.getByAltText("拼图预览")).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText("YYW001"), {target:{value:"YYW005"}});
  expect(copy.value).toBe("");
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("单件预览拒绝内部资料并校验 AI 描述，只提交公开属性", async () => {
  const { assistedCopy, previewFacts, previewPricing } = await import("@/workbench/weibo_publisher/review/listingPreview");
  const { collectionDefaults } = await import("@/workbench/weibo_publisher/collection/collectionPlan");
  const api = await import("@/shared/api/artwork.api");
  const item = {goods:"123456", syncedAt:1, payload:{cost:"120.01",warehouse:true,discounted:true,facts:"商品 123456"}};
  expect(previewFacts(item)).toBe("");
  expect(previewPricing({...collectionDefaults,mode:"fixed",fixed:"3"}).quote(item)).toBe("123.01");
  expect(previewPricing({...collectionDefaults,mode:"tiers",tiers:"0 5\n120 20"}).quote(item)).toBe("144.01");
  expect(previewPricing(collectionDefaults).quote({...item,payload:{cost:"100"}})).toBe("");
  const write = vi.spyOn(api,"artworkWrite").mockResolvedValue(20);
  const read = vi.spyOn(api,"artworkRead").mockResolvedValue({status:"SUCCEEDED", result:{description:"王者荣耀 123英雄"}});
  const run = (facts:string) => assistedCopy(item,"YYW003","132.01",facts,"draft",()=>true);
  await expect(run("123456")).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
  expect(await run("123英雄")).toContain("¥132.01 ｜ YYW003");
  expect(write).toHaveBeenCalledWith("descriptions/text",{text:"123英雄",use_model:true},"draft");
  read.mockResolvedValue({status:"SUCCEEDED",result:{description:"营地 123456"}});
  await expect(run("123英雄")).rejects.toThrow();
});

it("微博商品预览区分皮肤简写与碎片余额，不从碎片推算英雄数", async () => {
  const { previewFacts } = await import("@/workbench/weibo_publisher/review/listingPreview");
  const facts = (head: string) => previewFacts({goods:"7654321", syncedAt:1,
    payload:{game:"王者荣耀/苹果微信",title:head + "【英雄全皮】：影全皮"}});
  const result = facts("苹果WX311皮V8 3典藏7传说 2129英雄碎片 1585皮肤碎片 有社交场景限制");
  expect(result).toContain("311皮肤");
  expect(result).toContain("V8");
  expect(result).toContain("有社交场景限制");
  expect(result).not.toMatch(/2129|1585|\d+英雄/);
  expect(facts("V10，318皮，789英雄碎片")).toContain("318皮肤");
  expect(facts("128英雄 300皮肤 921英雄碎片 116皮肤碎片")).toContain("128英雄 300皮肤");
  expect(facts("789英雄碎片 116皮肤碎片")).toBe("");
});

it("微博图文预览同步编辑和选图，折叠长文并拦截商户编号", async () => {
  const goods = "987654";
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({...state,
    captures: [{goods, syncedAt:1, payload:{cost:"120", warehouse:true, discounted:true,
      facts:"王者荣耀 " + "传说皮肤 ".repeat(40)}}],
    assets:[{storageKey:"shots:" + goods, images:["data:image/jpeg;base64,QUJD"]}]});
  visit();
  fireEvent.click(await screen.findByText("生成预览"));
  const card = within(await screen.findByLabelText("微博图文预览"));
  expect(await card.findByAltText("拼图预览")).toBeTruthy();
  fireEvent.click(card.getByAltText("拼图预览"));
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toBeVisible());
  fireEvent.click(document.querySelector(".ant-image-preview-img")!);
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).not.toBeVisible());
  expect(card.queryByText(/详情请私信/)).toBeNull();
  fireEvent.click(card.getByText("展开全文"));
  expect(card.getByText(/详情请私信/)).toBeTruthy();
  fireEvent.click(card.getByText("收起全文"));
  const editor = screen.getByPlaceholderText("生成后可编辑");
  fireEvent.change(editor, {target:{value:"¥132.00 ｜ YYW003\n安卓微信 130英雄"}});
  expect(card.getByText(/安卓微信 130英雄/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"配图 1"}));
  expect(card.getByText("尚未选择配图")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"配图 1"}));
  fireEvent.change(editor, {target:{value:"¥132.00 ｜ YYW003\n商户编号 987654"}});
  expect(card.queryByText(/987654/)).toBeNull();
  expect(card.getByText(/请移除商户编号/)).toBeTruthy();
  expect((screen.getByText("加入队列").closest("button") as HTMLButtonElement).disabled).toBe(true);
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("批量预览逐件审核，保留编辑并在修改后撤销通过状态，全程不入队", async () => {
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({...state,
    captures:["870001","870002","870003"].map(goods => ({goods, syncedAt:1,
      payload:{cost:"100", warehouse:true, discounted:true, facts:"王者荣耀 128英雄"}})),
    assets:["870001","870002"].map(goods=>({storageKey:"shots:"+goods,images:["data:image/jpeg;base64,QUJD"]}))});
  visit();
  fireEvent.click(await screen.findByText(/批量预览（2）/));
  const panel = within(await screen.findByLabelText("批量审核"));
  const edit = (value:string) => fireEvent.change(panel.getByLabelText("审核文案"), {target:{value}});
  const first = "¥110.00 ｜ YYW003\n王者荣耀 安卓微信";
  edit(first);
  fireEvent.click(panel.getByText("审核通过"));
  expect((panel.getByLabelText("审核文案") as HTMLTextAreaElement).value).toContain("YYW004");
  fireEvent.click(panel.getByText("需修改"));
  expect(panel.getByText("待审核 0 · 已通过 1 · 需修改 1")).toBeTruthy();
  fireEvent.click(panel.getByText("收起审核"));
  fireEvent.click(screen.getByText(/继续审核（2）/));
  fireEvent.click(panel.getByText("上一件"));
  expect((panel.getByLabelText("审核文案") as HTMLTextAreaElement).value).toBe(first);
  edit(first + " 商户编号 870001");
  expect(panel.getByText("待审核 1 · 已通过 0 · 需修改 1")).toBeTruthy();
  const disabled = () => (panel.getByText("审核通过").closest("button") as HTMLButtonElement).disabled;
  expect(disabled()).toBe(true);
  edit(first);
  fireEvent.click(panel.getByLabelText("审核配图 1"));
  expect(disabled()).toBe(true);
  expect(panel.queryByText("加入队列")).toBeNull();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("批量审核恢复账号草稿与位置，保存只传图片下标，版本冲突保留编辑", async () => {
  const version = "22222222-2222-2222-2222-222222222222";
  const text = "¥110.00 ｜ YYW009\n王者荣耀 苹果微信";
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({...state,
    captures:["870001","870002"].map(goods => ({goods, syncedAt:1,
      payload:{cost:"100", warehouse:true, discounted:true, facts:"王者荣耀 128英雄"}})),
    assets:["870001","870002"].map(goods=>({storageKey:"shots:"+goods,images:["data:image/jpeg;base64,QUJD"]}))});
  vi.mocked(weiboWorkbenchApi.reviews).mockResolvedValue({revision:state.revision,items:[
    {version, goods:"870002",code:"YYW009",price:"110.00",text,selected:[],decision:"需修改",current:true},
  ]});
  visit();
  fireEvent.click(await screen.findByText(/批量预览（2）/));
  const panel = within(await screen.findByLabelText("批量审核"));
  const input = panel.getByLabelText("审核文案") as HTMLTextAreaElement;
  expect(input.value).toBe(text);
  expect(panel.getByText("尚未选择配图")).toBeTruthy();
  fireEvent.click(panel.getByLabelText("审核配图 1"));
  fireEvent.click(panel.getByText("保存审核"));
  await panel.findByText(/已保存至当前 ERP 账号/);
  const [revision, items] = vi.mocked(weiboWorkbenchApi.saveReviews).mock.calls[0];
  expect(revision).toBe(state.revision);
  expect(items[1]).toMatchObject({version, text, selected:[0], current:true, decision:"待审核"});
  expect(JSON.stringify(items)).not.toContain("data:image");
  vi.mocked(weiboWorkbenchApi.saveReviews).mockRejectedValueOnce(new Error("其他窗口已更新"));
  fireEvent.change(input,{target:{value:text+" 新内容"}});
  fireEvent.click(panel.getByText("保存审核"));
  await panel.findByText(/其他窗口已更新/);
  expect(input.value).toContain("新内容");
  expect(vi.mocked(weiboWorkbenchApi.saveReviews).mock.calls[1][1][1].version).toBe("11111111-1111-1111-1111-111111111111");
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("自动通过默认关闭，仅在账号开启且货源、文案和截图有效时通过，保留人工决定", async () => {
  const { collectionDefaults } = await import("@/workbench/weibo_publisher/collection/collectionPlan");
  expect(collectionPlan(collectionDefaults).autoApprove).toBe(false);
  const plan = collectionPlan({...collectionDefaults, autoApprove:true});
  const goods = ["800001","800002","800003","800004"];
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({...state,
    settings:{...state.settings,collectionPlan:plan,topics:"https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586"},
    captures:goods.map(goods=>({goods,syncedAt:1,payload:{facts:"王者荣耀 120英雄",cost:"100.00",
      shelfStatus:"在售",count:1,warehouse:true,discounted:true}})),
    assets:goods.map(goods=>({storageKey:"shots:"+goods,images:["data:image/jpeg;base64,QUJD"]}))});
  vi.mocked(weiboWorkbenchApi.reviews).mockResolvedValue({revision:state.revision,items:[{
    goods:"800002",code:"YYW004",version:state.revision,price:"110.00",decision:"需修改",
    text:"¥110.00 ｜ YYW004 王者荣耀",selected:[0],current:true}]});
  vi.mocked(weiboProductsApi.list).mockResolvedValue({items:goods.map((goods,i)=>({goods,capture:{
    cost:i===2?"111.00":"100.00",shelfStatus:i===3?"已下架":"在售",syncedAt:1}}))});
  vi.stubGlobal("Image",class { async decode() {} });
  visit();
  fireEvent.click(await screen.findByText(/批量预览（4）/));
  const panel = within(await screen.findByLabelText("批量审核"));
  expect(panel.getByText(/本次自动通过 1 件/)).toBeTruthy();
  expect(panel.getByText("待审核 2 · 已通过 1 · 需修改 1")).toBeTruthy();
  expect(weiboWorkbenchApi.saveReviews).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  fireEvent.click(panel.getByText("保存审核"));
  await panel.findByText(/已保存至当前 ERP 账号/);
  fireEvent.click(panel.getByText("已通过入队"));
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("确认入队"));
  await waitFor(()=>expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("enqueueReviewed",{
    revision:state.revision,topics:"https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586",
    items:[{goods:"800001",version:"11111111-1111-1111-1111-111111111111"}]}));
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledTimes(1);
});

it("最近任务按当次异常筛选采集结果，提示已移除商品并可恢复全部，全程只读", async () => {
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({ ...state,
    captures: ["870001", "870002"].map(goods => ({ goods, syncedAt: 1, payload: {} })),
  });
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValue([{
    id: 92, action: "collect", status: "SUCCEEDED", payload: {}, progress: null, error: "", attempt: 1,
    result: { message: "待人工核对 3 件", reviewGroups: [
      { label: "价格缺失或变动", goods: ["870002", "870003"] },
      { label: "配图不完整或不可用", goods: ["870004"] },
    ] },
  }]);
  visit();
  fireEvent.click(await screen.findByText(/价格缺失或变动（2）/));
  expect(await screen.findByText(/任务 #92 .*当时 2 件，当前匹配 1 件/)).toBeVisible();
  expect(screen.queryByText("870001")).toBeNull();
  expect(screen.getByText("870002")).toBeVisible();
  expect(screen.queryByText(/批量预览（/)).toBeNull();
  fireEvent.click(screen.getByText(/配图不完整或不可用（1）/));
  expect(await screen.findByText("当前采集列表中没有该任务的匹配商品。")).toBeVisible();
  fireEvent.click(screen.getByText("查看全部"));
  expect(await screen.findByText("870001")).toBeVisible();
  expect(screen.getByText("870002")).toBeVisible();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("复检只提交对应任务与原因，沿用已保存的自动通过开关并显示最新结果", async () => {
  const { collectionDefaults } = await import("@/workbench/weibo_publisher/collection/collectionPlan");
  const plan = collectionPlan({ ...collectionDefaults, autoApprove: true, enabled: false });
  const original = {
    id: 92, action: "collect", status: "SUCCEEDED", payload: {}, progress: null, error: "", attempt: 1,
    result: { message: "待人工核对 1 件", reviewGroups: [{ label: "价格缺失或变动", goods: ["870002"] }] },
  };
  const completed = { ...original, id: 95, action: "recheck", result: { message: "自动通过 1 件，待人工核对 0 件" } };
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({ ...state,
    settings: { ...state.settings, collectionPlan: plan },
    captures: [{ goods: "870002", syncedAt: 1, payload: {} }],
  });
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValueOnce([original]).mockResolvedValue([completed, original]);
  vi.mocked(weiboWorkbenchApi.submit).mockResolvedValue({ ...completed, status: "QUEUED", result: null });
  visit();
  fireEvent.click(await screen.findByText(/价格缺失或变动（1）/));
  const button = await screen.findByRole("button", { name: "重新检测" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(screen.getAllByText("自动通过 1 件，待人工核对 0 件")).toHaveLength(2));
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledTimes(1);
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("recheck", {
    task: 92, label: "价格缺失或变动", revision: state.revision, autoApprove: true,
  });
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.saveReviews).not.toHaveBeenCalled();
});

it("异常商品重采只替换当前分组有新截图的商品，复检限定成功编号及最新版本", async () => {
  const source = { task: 92, label: "价格缺失或变动" };
  const ids = ["870001", "870002", "870003", "870004", "870005"];
  const row = { goods: ids[0], cost: "110.00", game: "王者荣耀", title: "130英雄" };
  const original = {
    id: 92, action: "collect", status: "SUCCEEDED", payload: {}, progress: null, error: "", attempt: 1,
    result: { message: "待人工核对 5 件", reviewGroups: [{ label: source.label, goods: ids }] },
  };
  const done = { ...original, id: 96, action: "recheck", result: { message: "检测合格 1 件" } };
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValueOnce([original]).mockResolvedValue([done, original]);
  vi.mocked(weiboWorkbenchApi.submit).mockResolvedValue({ ...done, status: "QUEUED", result: null });
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({ ...state,
    captures: ids.slice(0, 4).map(goods => ({ goods, syncedAt: 1, payload: {} })),
    jobs: [{ ...state.jobs[0], goods: ids[3] }],
  });
  vi.mocked(weiboWorkbenchApi.reviews).mockResolvedValue({ revision: state.revision, items: [
    { goods: ids[2], code: "YYW008", price: "111.00", decision: "需修改", version: null, selected: [0], text: "", current: false },
  ] });
  const photos: string[] = [];
  const sendMessage = vi.fn(async (_id: string, request: { action?: string; goods: string }) => {
    if (request.action === "wangzhe-page") return { batch: "one", items: [...ids, "999999", ids[0]].map(goods => ({ ...row, goods })) };
    if (request.action === "wangzhe-photos") {
      photos.push(request.goods);
      return request.goods === ids[0] ? { images: ["new"], filtered: 1 } : { error: "photo" };
    }
    return { connected: true, merchant: "panel" };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const sync = vi.spyOn(weiboWorkbenchApi, "importChromePage").mockResolvedValue({ count: 1, revision: "next" });
  visit();
  fireEvent.click(await screen.findByText(/价格缺失或变动（5）/));
  const button = await screen.findByRole("button", { name: "重新采集并复检" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText(/已更新 1 件，未找到或资料不全 0 件，截图失败 1 件。已审核、入队或归档，跳过 2 件。 检测合格/)).toBeVisible();
  expect(photos).toEqual(ids.slice(0, 2));
  expect(sendMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ goods: ids.slice(0, 2), page: 1 }));
  expect(sync).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledWith(state.revision, [{ ...row, images: ["new"], filtered: 1 }], expect.any(AbortSignal), source);
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledTimes(1);
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("recheck", {
    ...source, revision: "next", autoApprove: false, refreshed: [ids[0]],
  });
});

it("旧号库商品按实际存图识别缺图，核对单件后才显示重采入口", async () => {
  const goods = "31460513";
  vi.mocked(weiboWorkbenchApi.load).mockResolvedValue({ ...state,
    captures: [{ goods, syncedAt: 1, payload: { warehouse: true, count: 2 } }],
  });
  const task = { id: 100, action: "recheck", status: "SUCCEEDED", payload: {}, progress: null, error: "", attempt: 1,
    result: { message: "缺少游戏截图 1 件", reviewGroups: [{ label: "配图不完整或不可用", goods: [goods] }] } };
  vi.mocked(weiboWorkbenchApi.submit).mockResolvedValue(task);
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValue([task]);
  visit();
  expect(await screen.findByText("缺少截图")).toBeVisible();
  fireEvent.click(await screen.findByText("核对缺图"));
  expect(await screen.findByText("重新采集并复检")).toBeVisible();
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("recheck", { revision: state.revision, missingGoods: goods });
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledTimes(1);
  expect(weiboWorkbenchApi.saveSettings).not.toHaveBeenCalled();
});

it("线上提示打开微博助手并保留每日采集入口", async () => {
  jsdom.reconfigure({ url: "https://erp.example.test/#/workbench/weibo" });
  visit();
  expect(await screen.findByText(/请在电脑上启动微博助手/)).toBeTruthy();
  expect(screen.getByText("微博助手未连接")).toBeVisible();
  expect(screen.getByRole("button", { name: "微博助手登录" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "每日自动采集" })).toBeTruthy();
  expect(screen.queryByText("本机 Chrome 采集")).toBeNull();
});

it("线上只自动检测助手连接，回到页面刷新状态，不访问第三方或提交任务", async () => {
  jsdom.reconfigure({ url: "https://erp.example.test/#/workbench/weibo" });
  vi.mocked(weiboWorkbenchApi.assistantStatus).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("读取中断"));
  visit();
  expect(await screen.findByText("微博助手已连接")).toBeVisible();
  expect(screen.queryByText(/请在电脑上启动微博助手/)).toBeNull();
  expect(await screen.findByRole("button", { name: "微博助手登录" })).toBeVisible();
  expect(screen.queryByText("未检查")).toBeNull();
  expect(screen.queryByRole("button", { name: /检查.*登录状态/ })).toBeNull();
  expect(screen.queryByRole("link", { name: /打开官网/ })).toBeNull();
  fireEvent.focus(window);
  expect(await screen.findByText("微博助手连接状态未知")).toBeVisible();
  fireEvent.focus(window);
  expect(await screen.findByText("微博助手未连接")).toBeVisible();
  expect(weiboWorkbenchApi.loginView).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.openWebsite).not.toHaveBeenCalled();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalled();
});

it("可单独同步微博助手库存，不会触发新采集或发布", async () => {
  jsdom.reconfigure({ url: "https://erp.example.test/#/workbench/weibo" });
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "同步助手库存" }));
  await waitFor(() => expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("syncInventory", {}));
  expect(weiboWorkbenchApi.submit).toHaveBeenCalledTimes(1);
});

it("登录首个请求未返回时关闭弹窗，半秒内取消且不重放旧登录结果", async () => {
  vi.stubGlobal("isSecureContext", true);
  const popup = { document: document.implementation.createHTMLDocument(), closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  let resolve!: (v: { loggedIn: boolean }) => void;
  const api = vi.mocked(weiboWorkbenchApi.loginView);
  api.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const { result } = renderHook(() => useOfficialLogin());
  vi.useFakeTimers();
  try {
    act(() => result.current.start("weibo"));
    popup.closed = true;
    act(() => vi.advanceTimersByTime(500));
    expect(result.current.active).toBeNull();
    expect(api.mock.calls[0][3]?.aborted).toBe(true);
    expect(api.mock.calls.map(call => call[1])).toEqual(["open", "close"]);
    act(() => result.current.start("weibo", true));
    await act(async () => resolve({ loggedIn: true }));
    expect(result.current.results.weibo).toBeUndefined();
    expect(result.current.active).not.toBeNull();
    act(() => result.current.active?.stop());
  } finally { vi.useRealTimers(); }
});

it("内嵌登录五分钟到期时中止挂起请求并允许重新打开", () => {
  vi.stubGlobal("isSecureContext", true);
  const api = vi.mocked(weiboWorkbenchApi.loginView);
  api.mockReturnValueOnce(new Promise(() => {}));
  const { result } = renderHook(() => useOfficialLogin());
  vi.useFakeTimers();
  try {
    act(() => result.current.start("merchant", true));
    act(() => vi.advanceTimersByTime(300_000));
    expect(result.current.active).toBeNull();
    expect(result.current.error).toContain("已过期");
    expect(api.mock.calls[0][3]?.aborted).toBe(true);
    expect(api.mock.calls.map(call => call[1])).toEqual(["open", "close"]);
    act(() => result.current.start("merchant", true));
    expect(result.current.active).not.toBeNull();
    expect(result.current.error).toBe("");
    act(() => result.current.active?.stop());
  } finally { vi.useRealTimers(); }
});
