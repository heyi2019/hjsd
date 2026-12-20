import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { api, currentDevUser, setDevUser } from "@/shared/api/client";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { weiboProductsApi, type WeiboProduct } from "@/shared/api/weiboProducts.api";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { SharedProducts } from "@/workbench/weibo_publisher/SharedProducts";
import { suggestedPrice } from "@/workbench/weibo_publisher/ProductEditor";

it("共享商品按折后成本预览固定、比例和分段售价，拒绝倒序档位", () => {
  expect(suggestedPrice("100.55","固定加价","10")).toBe("110.55");
  expect(suggestedPrice("100.55","比例加价","10")).toBe("110.61");
  expect(suggestedPrice("1000","分段加价","0:10,1000:8")).toBe("1080.00");
  expect(suggestedPrice("1000","分段加价","0:10,200:8,100:7")).toBeNull();
  expect(suggestedPrice("","固定加价","10")).toBeNull();
});

const now = Date.UTC(2026, 11, 18, 9, 31);
const priceUpdatedAt = Date.UTC(2026, 11, 17, 20, 7, 35);
const changed: WeiboProduct = {
  goods: "998877665544332211",
  capture: { syncedAt: now, priceUpdatedAt, game: "王者荣耀", original: "800.00", cost: "620.00", shelfStatus: "在售" },
  product: { updatedAt: now, code: "YYW002", floorPrice: "756.00", privatePrice: "927.50", price: "999.00" },
  priceAlert: { id: "change-12", at: now, changes: [
    { label: "折后提货价", before: "530.00", after: "620.00", delta: "+90.00" },
    { label: "展示价", before: "940.00", after: "910.00", delta: "-30.00" },
  ] },
};
const other: WeiboProduct = {
  goods: "702",
  product: { code: "YYW003", floorPrice: "356.00", floorPriceAuto: true, updatedAt: now },
  capture: { syncedAt: now, original: "370.00", shelfStatus: "已下架", syncIssue: "暂时无法核验" },
};

beforeEach(() => {
  vi.spyOn(listColumnsApi, "all").mockResolvedValue([]);
  onTestFinished(() => { vi.restoreAllMocks(); });
});

it("共享接口直读当前账号，单批同步及标记已读仅发送约定字段", async () => {
  const requests: unknown[] = [];
  const synced = { ...other, capture: { ...other.capture!, cost: "260.00", priceUpdatedAt } };
  const raw = { ...synced, priceAlert: changed.priceAlert,
    capture: { ...synced.capture, title: "商户原始标题" }, product: { ...other.product!, copy: "本机文案" } };
  const previous = api.defaults.adapter;
  onTestFinished(() => { api.defaults.adapter = previous; });
  api.defaults.adapter = async config => {
    requests.push([config.method, config.url, config.data && JSON.parse(config.data)]);
    const data = config.url?.endsWith("/read") ? { ...changed, priceAlert: null }
      : { items: [{ ...changed, capture: { ...changed.capture, title: "商户原始标题" } }] };
    return { status: 200, statusText: "OK", headers: {}, config, data };
  };
  const signal = new AbortController().signal;
  await weiboProductsApi.list(signal);
  expect(await weiboProductsApi.list(signal)).toEqual({ items: [changed] });
  expect(await weiboProductsApi.sync([raw], signal)).toEqual({ items: [changed] });
  expect((await weiboProductsApi.read(changed.goods, "change-12", signal)).priceAlert).toBeNull();
  expect(requests).toEqual([
    ["get", "/workbench/weibo/products", undefined],
    ["get", "/workbench/weibo/products", undefined],
    ["post", "/workbench/weibo/products/sync", { items: [synced] }],
    ["post", "/workbench/weibo/products/998877665544332211/read", { alertId: "change-12" }],
  ]);
});

it("价格更新时间独立显示北京时间到秒，已读后保留，未记录时不借用同步或提醒时间", async () => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [
    changed,
    { ...other, capture: { ...other.capture!, priceUpdatedAt, display: "470.00" } },
    { goods: "704", product: { code: "YYW004", updatedAt: now }, capture: { syncedAt: now, cost: "185.00" } },
    { goods: "705", product: { code: "YYW005", updatedAt: now }, capture: { syncedAt: now, cost: "220.00", priceUpdatedAt: 0 } },
  ] });
  vi.spyOn(weiboProductsApi, "read").mockResolvedValue({ ...changed, priceAlert: null });
  renderLight(<SharedProducts />, { user: "admin" });
  await screen.findByText("YYW002");
  const headers = screen.getAllByRole("columnheader");
  const index = headers.indexOf(screen.getByRole("columnheader", { name: "价格变动" })) + 1;
  expect(headers[index]).toHaveTextContent("最新价格");
  expect(headers[index + 1]).toHaveTextContent("价格更新时间");
  const cells = (code: string) => within(screen.getByRole("row", { name: new RegExp(code) })).getAllByRole("cell");
  expect(cells("YYW002")[index]).toHaveTextContent("620.00");
  expect(cells("YYW002")[index + 1]).toHaveTextContent("2026-12-18 04:07:35");
  expect(cells("YYW003")[index]).toHaveTextContent("—");
  expect(cells("YYW003")[index + 1]).toHaveTextContent("—");
  expect(cells("YYW004")[index]).toHaveTextContent("—");
  expect(cells("YYW004")[index + 1]).toHaveTextContent("—");
  expect(cells("YYW005")[index]).toHaveTextContent("—");
  expect(cells("YYW005")[index + 1]).toHaveTextContent("—");
  const cost = headers.indexOf(screen.getByRole("columnheader", { name: "折后提货价" }));
  expect(cells("YYW002")[cost]).toHaveTextContent("620.00");
  expect(cells("YYW004")[cost]).toHaveTextContent("185.00");
  expect(cells("YYW005")[cost]).toHaveTextContent("220.00");
  fireEvent.click(screen.getByRole("button", { name: "标为已读" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull());
  expect(cells("YYW002")[index]).toHaveTextContent("620.00");
  expect(cells("YYW002")[index + 1]).toHaveTextContent("2026-12-18 04:07:35");
});

it("账号切换后按当前登录身份读取共享商品，不沿用上一个账号的已读结果", async () => {
  const previous = api.defaults.adapter;
  const initialUser = currentDevUser();
  const seen = new Set<string>();
  onTestFinished(() => { api.defaults.adapter = previous; setDevUser(initialUser); });
  api.defaults.adapter = async config => {
    const owner = String(config.headers.get("X-Dev-User"));
    const reading = config.url?.endsWith("/read");
    if (reading) seen.add(owner);
    const item = seen.has(owner) ? { ...changed, priceAlert: null } : changed;
    return { status: 200, statusText: "OK", headers: {}, config, data: reading ? item : { items: [item] } };
  };
  setDevUser("first");
  await weiboProductsApi.read(changed.goods, "change-12");
  expect((await weiboProductsApi.list()).items[0].priceAlert).toBeNull();
  setDevUser("second");
  expect((await weiboProductsApi.list()).items[0].priceAlert?.id).toBe("change-12");
});

it("商品管理优先展示手填原价，跟随价取货源原价，可组合筛选状态和变价", async () => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [changed, other] });
  renderLight(<SharedProducts />, { user: "admin" });
  expect(screen.getByRole("heading", { name: "商品管理" })).toBeVisible();
  const row = await screen.findByRole("row", { name: /YYW002/ });
  expect(row).toHaveTextContent("756.00");
  expect(row).not.toHaveTextContent("800.00");
  expect(row).toHaveTextContent("927.50");
  expect(row).toHaveTextContent(/530.00.*→.*620.00.*上涨.*90.00/);
  expect(row).toHaveTextContent(/940.00.*→.*910.00.*下跌.*30.00/);
  expect(row).toHaveTextContent("2026-12-18 17:31");
  const next = screen.getByRole("row", { name: /YYW003/ });
  expect(next).toHaveTextContent("370.00");
  expect(next).not.toHaveTextContent("356.00");
  expect(next).toHaveTextContent("暂时无法核验");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "筛选货源状态" }));
  fireEvent.click(await screen.findByRole("option", { name: "已下架" }));
  expect(screen.queryByText("YYW002")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "仅看变价" }));
  expect(await screen.findByText(/没有符合条件的商品/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
  fireEvent.change(screen.getByRole("textbox", { name: "搜索商品" }), { target: { value: "王者荣耀" } });
  expect(screen.getByText("YYW002")).toBeVisible();
  expect(screen.queryByText("YYW003")).toBeNull();
});

it("按账号标为已读防止连点，保留服务器返回的新变价，失败时允许重试", async () => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [changed] });
  let finish!: (product: WeiboProduct) => void;
  const read = vi.spyOn(weiboProductsApi, "read")
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("变价记录已更新"))
    .mockResolvedValueOnce({ ...changed, priceAlert: null });
  renderLight(<SharedProducts />, { user: "admin" });
  const button = await screen.findByRole("button", { name: "标为已读" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0].slice(0, 2)).toEqual([changed.goods, "change-12"]);
  expect(screen.getByRole("button", { name: "刷新商品" })).toBeDisabled();
  finish({ ...changed, priceAlert: { ...changed.priceAlert!, id: "change-13" } });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await screen.findByText("变价记录已更新")).toBeVisible();
  expect(read.mock.calls[1].slice(0, 2)).toEqual([changed.goods, "change-13"]);
  fireEvent.click(screen.getByRole("button", { name: "标为已读" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull());
  expect(screen.queryByText("变价记录已更新")).toBeNull();
  expect(screen.getByText("YYW002")).toBeVisible();
});

it("加载失败可重试，空列表无样例，刷新并在卸载时取消未完成的读取", async () => {
  const list = vi.spyOn(weiboProductsApi, "list")
    .mockRejectedValueOnce(new Error("共享商品读取失败"))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({ items: [other] })
    .mockImplementationOnce(() => new Promise(() => {}));
  const page = renderLight(<SharedProducts />, { user: "admin" });
  expect(await screen.findByText("共享商品读取失败")).toBeVisible();
  expect(screen.queryByText(/暂无共享商品/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByText(/暂无共享商品/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "刷新商品" }));
  expect(await screen.findByText("YYW003")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "刷新商品" }));
  const signal = list.mock.calls[list.mock.calls.length - 1][0];
  expect(signal?.aborted).toBe(false);
  page.unmount();
  expect(signal?.aborted).toBe(true);
});

it("旧商品缺少有效金额和时间时不以其他价格或零值代替", async () => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [{
    goods: "108", product: { code: "YYW108", floorPriceAuto: true, floorPrice: "300.00", updatedAt: 0 },
    capture: { syncedAt: 0, listedAt: "未知时间", capturedAt: null, cost: "未定", display: "520.00" },
  }] });
  renderLight(<SharedProducts />, { user: "admin" });
  const row = await screen.findByRole("row", { name: /YYW108/ });
  expect(row).toHaveTextContent("未确认");
  expect(row).not.toHaveTextContent(/1970|300.00|未定|未知时间/);
  expect(row.textContent?.match(/520\.00/g)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull();
});

it("商品列表随后台配置隐藏、固定、移动与恢复操作列", async () => {
  vi.spyOn(weiboProductsApi, "list").mockResolvedValue({ items: [changed] });
  renderLight(<SharedProducts />, { user: "admin" });
  const action = () => screen.queryByRole("columnheader", { name: "操作" });
  await screen.findByText("YYW002");
  const config = { code: "WEIBO_PRODUCTS", label: "微博铺货·商品管理" };
  const column = { key: "actions", label: "操作", locked: false, sort_order: 1, is_visible: true };
  act(() => updateListColumnScope({ ...config, columns: [{ ...column, is_visible: false }] }));
  expect(action()).toBeNull();
  expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull();
  act(() => updateListColumnScope({ ...config, columns: [{ ...column, fixed: "left" }] }));
  expect(screen.getAllByRole("columnheader")[0]).toBe(action());
  expect(action()).toHaveClass("ant-table-cell-fix-left");
  act(() => updateListColumnScope({ ...config, columns: [] }));
  expect(action()).not.toHaveClass("ant-table-cell-fix-left");
  expect(screen.getByRole("button", { name: "标为已读" })).toBeVisible();
});
