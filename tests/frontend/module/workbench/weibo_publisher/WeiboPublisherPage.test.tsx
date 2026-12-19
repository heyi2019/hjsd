/// <reference types="vitest/jsdom" />
import { fireEvent, screen, waitFor } from "@testing-library/react";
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
  vi.spyOn(weiboWorkbenchApi, "load").mockResolvedValue(state);
  vi.spyOn(weiboWorkbenchApi, "save").mockResolvedValue(state);
  vi.spyOn(weiboWorkbenchApi, "submit").mockResolvedValue({ id: 7, action: "collect", status: "QUEUED",
    payload: {}, progress: null, result: null, error: "", attempt: 0 });
  vi.spyOn(weiboWorkbenchApi, "worker").mockResolvedValue({ status: "RUNNING", pid: 1, runner: "runner.mjs" });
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
  expect(await screen.findByText(/已下发任务/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "已采集入队" }));
  await waitFor(() => expect(weiboWorkbenchApi.submit).toHaveBeenCalledWith("collect",
    expect.objectContaining({ batch: false, existing: true })));
});

it("登录在 ERP 内完成：点击登录打开弹窗，含氪金联盟短信与微博扫码两个页签", async () => {
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "登录（氪金联盟 / 微博）" }));
  expect(await screen.findByText("第三方平台登录")).toBeVisible();
  expect(await screen.findByRole("tab", { name: "氪金联盟" })).toBeVisible();
  expect(await screen.findByRole("tab", { name: "微博" })).toBeVisible();
  expect(await screen.findByText(/登录在 ERP 内完成，由本机执行器代填/)).toBeVisible();
  expect(weiboWorkbenchApi.submit).not.toHaveBeenCalledWith("openLogin", expect.anything());
});

it("获取验证码后显示 60 秒倒计时并禁用重发按钮", async () => {
  vi.spyOn(weiboWorkbenchApi, "commands").mockImplementation(async () => [
    { id: 7, action: "sendSms", status: "SUCCEEDED", payload: {}, progress: null,
      result: { sent: true }, error: "", attempt: 1 },
  ]);
  visit();
  fireEvent.click(await screen.findByRole("button", { name: "登录（氪金联盟 / 微博）" }));
  const phone = await screen.findByPlaceholderText("11 位手机号");
  fireEvent.change(phone, { target: { value: "13800138000" } });
  fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
  const resend = await screen.findByRole("button", { name: /秒后重发/ });
  expect(resend).toBeDisabled();
  expect(resend.textContent).toMatch(/60 秒后重发/);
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

it("采集页展示执行器在线状态与任务失败原因", async () => {
  vi.mocked(weiboWorkbenchApi.worker).mockResolvedValue({ status: "RUNNING", pid: 42, runner: "runner.mjs" });
  vi.mocked(weiboWorkbenchApi.commands).mockResolvedValue([{
    id: 9, action: "collect", status: "FAILED", payload: {}, progress: null,
    result: null, error: "请先登录氪金联盟", attempt: 1,
  }]);
  visit();
  expect(await screen.findByText("执行器在线")).toBeVisible();
  expect(await screen.findByText("请先登录氪金联盟")).toBeVisible();
  expect(screen.getByText("执行失败")).toBeVisible();
});
