import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { leadsApi } from "@/shared/api/leads.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { gameTypesApi, sequencesApi } from "@/shared/api/misc.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { employeesApi, teamsApi, usersApi } from "@/shared/api/org.api";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { poolsApi } from "@/shared/api/pools.api";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { transfersApi } from "@/shared/api/transfers.api";
import { rebatesApi } from "@/shared/api/rebates.api";
import { auditApi } from "@/shared/api/reports.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { reportsApi } from "@/shared/api/reports.api";
import { workbenchApi } from "@/shared/api/workbench.api";
import { defaultDaySchedule } from "@/shared/lib/daySchedule";
// 设置页直接读取业务字典，导航计时不应等待开发服务。
vi.mock("@/shared/api/client", async (original) => {
  const client = await original<typeof import("@/shared/api/client")>();
  return {
    ...client,
    getBackendVersion: async () => "",
    api: {
      ...client.api,
      get: (path: string, config?: Parameters<typeof client.api.get>[1]) => path === "/business-dictionary"
        ? Promise.resolve({ data: { overrides: {}, revision: "v1" } })
        : client.api.get(path, config),
    },
  };
});
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/workbench.api");
vi.mock("@/shared/api/orderCashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/notifications.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/proofChecks.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");
vi.mock("@/shared/api/transfers.api");
// 导航测试不覆盖后台库存预取；闲时动态导入可能在本文件卸载后才完成。
vi.mock("@/shared/prefetch/businessData", () => ({ prefetchBusinessData: vi.fn() }));
import { renderApp } from "@fixtures/shared/render";
import { dataCenterSummary, overviewMetrics, cashflowPage, customerSummary, workbenchSummary, installmentTotals, inventoryLedgerResponse, orderLedgerSummary, pageResponse, reportResponse } from "@fixtures/shared/api/api-responses";
import { AppShell } from "@/app/AppShell";
import { MemoryRouter } from "react-router-dom";
import dayjs from "dayjs";
import { currentReportPeriod, previousReportPeriod } from "@/shared/lib/reportPeriod";
import { setAntdDateRange } from "@fixtures/shared/ui/antdRange";

let ui: ReturnType<typeof userEvent.setup>;

const __allApi = { workbenchApi, cashflowsApi, orderCashflowsApi, counterpartiesApi, customersApi, leadsApi, depositsApi, installmentsApi, gameTypesApi, notificationsApi, sequencesApi, optionSetsApi, listColumnsApi, orderFormFieldsApi, orderTypesApi, ordersApi, employeesApi, teamsApi, usersApi, profitAllocationApi, poolsApi, reconciliationsApi, transfersApi, rebatesApi, auditApi, reportsApi, stocksApi };

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

/** 把 catalog 里所有 *Api 的方法统一桩掉：默认返回空数组，个别接口在用例里覆盖。
 *  目的：让「导航可达性」测试不依赖后端，只验证页面能挂载、不崩、标题正确。 */
/** vi.mock 会被提升到文件顶部，工厂里用到的变量必须用 vi.hoisted 定义，
 *  否则报 "Cannot access ... before initialization"。 */
const { deepStub, OBJECT_SHAPED } = vi.hoisted(() => {
  /** 深兜底对象：报表/余额类接口返回嵌套结构（total.income 等），
   *  导航测试只关心「页面能否挂载」，不关心数值，故让任意属性访问都返回安全值。 */
  function deepStub(): unknown {
  const target = function () {} as unknown as Record<string | symbol, unknown>;
  return new Proxy(target, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === "toString") return () => "0";
      if (prop === "valueOf") return () => 0;
      if (prop === "length") return 0;
      if (prop === "map" || prop === "filter" || prop === "slice") return () => [];
      if (prop === "reduce") return (_fn: unknown, init: unknown) => init ?? 0;
      if (prop === "forEach") return () => undefined;
      if (prop === "some" || prop === "every") return () => false;
      if (prop === "toFixed") return () => "0.00";
      if (prop === "items" || prop === "rows" || prop === "list" || prop === "data") return [];
      return deepStub();
    },
  });
  }

  /** 返回对象而非数组的接口：其余一律 []（列表类）。 */
  const OBJECT_SHAPED = new Set([
    "workbenchApi",
    "reportsApi",
    "auditApi",
    "profitAllocationApi",
  ]);
  return { deepStub, OBJECT_SHAPED };
});


vi.mock("@/settings/auth/UserCenterPage", () => ({
  UserCenterPage: () => <div>用户中心内容</div>,
}));

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(__allApi)) {
    if (!key.endsWith("Api")) continue;
    const apiObj = (__allApi as Record<string, unknown>)[key] as Record<string, unknown>;
    if (!apiObj || typeof apiObj !== "object") continue;
    for (const method of Object.keys(apiObj)) {
      const fn = (apiObj as Record<string, unknown>)[method];
      if (fn && typeof (fn as { mockResolvedValue?: unknown }).mockResolvedValue === "function") {
        const isObjectShaped = OBJECT_SHAPED.has(key) || method === "balance";
        (fn as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue(
          isObjectShaped ? deepStub() : [],
        );
      }
    }
  }
  // 未预读时同步返回空缺，不能用异步接口的 Promise 充当字段或板块配置。
  vi.mocked(orderFormFieldsApi.peekList).mockReturnValue(undefined);
  vi.mocked(orderFormFieldsApi.peekSectionLabels).mockReturnValue(undefined);
  // 资金流水接口返回分页包裹体（items/total），与 Batch 2 后 FinancePage 的消费方式对齐；
  // 通用兜底只给 []，会导致 response.items 为 undefined 进而 .filter 崩溃。
  vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([]));
  vi.mocked(proofChecksApi.list).mockResolvedValue({ items: [], total: 0 });
  // 订单台账读取接口返回分页/汇总对象，避免从工作台进入“我的当期订单”时被通用空数组桩破坏响应契约。
  vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([]));
  vi.mocked(ordersApi.ledgerSummary).mockResolvedValue(orderLedgerSummary());
  vi.mocked(orderTypesApi.list).mockResolvedValue([]);
  vi.mocked(workbenchApi.summary).mockImplementation(async (period) => workbenchSummary({ period: period === undefined ? currentReportPeriod() : period }));
  vi.mocked(customersApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(customersApi.summary).mockResolvedValue(customerSummary());
  vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(leadsApi.summary).mockResolvedValue({ total_count: 0, open_count: 0 });
  vi.mocked(installmentsApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals());
  vi.mocked(optionSetsApi.get).mockImplementation(async (code) => code === "BUSINESS_PERIOD"
    ? { code, options: [{ value: "start_day", label: "16" }] } as never
    : [] as never);
});

it("快捷建单后台资料逐项预读，写入失效后停止剩余请求", async () => {
  const { clearApiCache } = await import("@/shared/api/client");
  const { prepareShortcutReferences } = await import("@/workbench/quick-access/shortcutReferences");
  let finish!: () => void;
  vi.mocked(orderFormFieldsApi.preloadShortcuts).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const pending = prepareShortcutReferences(new Set(["HS", "studio"]), () => true);
  expect(orderFormFieldsApi.preloadShortcuts).toHaveBeenCalledWith(["HS", "STUDIOEXP"]);
  expect(employeesApi.list).not.toHaveBeenCalled();
  expect(poolsApi.list).not.toHaveBeenCalled();
  clearApiCache();
  finish();
  await pending;
  expect(employeesApi.list).not.toHaveBeenCalled();
  expect(poolsApi.list).not.toHaveBeenCalled();
});

it("工作台仅按可见入口和权限预热列表配置，离开后停止后续请求", async () => {
  const { warmNavigationLists } = await import("@/app/pagePrefetch");
  const visible = ["business", "customers"];
  await warmNavigationLists(visible, code => code === "customer.read", () => true);
  expect(listColumnsApi.all).toHaveBeenCalledTimes(1);
  expect(listColumnsApi.all).toHaveBeenCalledWith("CUSTOMER");
  expect(customersApi.page).not.toHaveBeenCalled();
  await warmNavigationLists(["funds"], () => false, () => true);
  expect(listColumnsApi.all).toHaveBeenCalledTimes(1);
  let current = true;
  vi.mocked(listColumnsApi.all).mockImplementationOnce(async () => {
    current = false;
    return [];
  });
  await warmNavigationLists(visible, () => true, () => current);
  expect(listColumnsApi.all).toHaveBeenCalledTimes(2);
  expect(listColumnsApi.all).toHaveBeenLastCalledWith("INVENTORY");
  await warmNavigationLists(["funds"], code => code === "finance.overview.read", () => true);
  expect(listColumnsApi.all).toHaveBeenLastCalledWith("FUND_POOLS");
  expect(poolsApi.overview).not.toHaveBeenCalled();
  expect(ordersApi.listPage).not.toHaveBeenCalled();
});

it.each([false, true])("工作台就绪前不抢先请求库存，含带筛选、无权限和省流量场景（手机 %s）", async mobile => {
  const { prefetchEntry } = await import("@/app/pagePrefetch");
  const { prefetchBusinessData } = await import("@/shared/prefetch/businessData");
  const connection = Object.getOwnPropertyDescriptor(navigator, "connection");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    prefetchEntry("/workbench", "", () => true, mobile);
    Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "4g" } });
    prefetchEntry("/workbench", "", () => false, mobile);
    prefetchEntry("/workbench", "?tab=custom", () => true, mobile);
    await vi.dynamicImportSettled();
    expect(prefetchBusinessData).not.toHaveBeenCalled();
    prefetchEntry("/workbench", "", key => key === "inventory.read", mobile);
    await vi.dynamicImportSettled();
    expect(prefetchBusinessData).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
    if (connection) Object.defineProperty(navigator, "connection", connection);
    else Reflect.deleteProperty(navigator, "connection");
  }
});

it("H5 导航仅准备可见且有权的首屏，按实际分页排序读取，不串用其他查询", async () => {
  const { prefetchNavigation } = await import("@/app/navigationPreview");
  vi.mocked(listColumnsApi.all).mockImplementation(async scope => [{
    code: scope!, label: "列表", columns: [],
    view: { page_size: 25, sort_desc: false, widths: {}, keywords: [], marks: {} },
  }]);
  await prefetchNavigation(["business", "customers"], code => code !== "inventory.read", () => true);
  expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
  expect(ordersApi.listPage).toHaveBeenCalledExactlyOnceWith({ mine: false, sort_desc: false, limit: 25, offset: 0 });
  expect(customersApi.page).toHaveBeenCalledExactlyOnceWith({ limit: 25, offset: 0, sort_desc: false }, { minFreshMs: 250 });
  expect(poolsApi.overview).not.toHaveBeenCalled();
  expect(leadsApi.page).not.toHaveBeenCalled();
});

it("H5 导航配置尚未返回就切换工作室或离开时，不再读取业务记录", async () => {
  const { prefetchNavigation } = await import("@/app/navigationPreview");
  let active = true;
  vi.mocked(listColumnsApi.all).mockImplementation(async () => { active = false; return []; });
  await prefetchNavigation(["business", "customers"], () => true, () => active);
  expect(listColumnsApi.all).toHaveBeenCalled();
  expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
  expect(customersApi.page).not.toHaveBeenCalled();
  expect(ordersApi.listPage).not.toHaveBeenCalled();

  active = true;
  vi.mocked(listColumnsApi.all).mockResolvedValue([]);
  vi.mocked(stocksApi.inventoryLedger).mockImplementationOnce(async () => {
    active = false;
    return inventoryLedgerResponse([]);
  });
  await prefetchNavigation(["business"], () => true, () => active);
  expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
  expect(ordersApi.listPage).not.toHaveBeenCalled();
});

it("H5 同批导航预取等库存返回再读取资金，切换工作室后取消后续请求", async () => {
  const { prefetchNavigation } = await import("@/app/navigationPreview");
  for (const leave of [true, false]) {
    let current = true;
    let finish!: () => void;
    vi.mocked(stocksApi.inventoryLedger).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve(inventoryLedgerResponse([]));
    }));
    const task = prefetchNavigation(["business", "funds"], () => true, () => current);
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(leave ? 1 : 2));
    expect(poolsApi.overview).not.toHaveBeenCalled();
    current = !leave;
    finish();
    await task;
    expect(poolsApi.overview).toHaveBeenCalledTimes(leave ? 0 : 1);
    expect(ordersApi.listPage).toHaveBeenCalledTimes(leave ? 0 : 1);
  }
});

it("H5 库存首屏之后只补准备订单，不再预读当前库存列表", async () => {
  const { prefetchNavigation } = await import("@/app/navigationPreview");
  await prefetchNavigation(["ledger"], () => true, () => true);
  expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
  expect(ordersApi.listPage).toHaveBeenCalledExactlyOnceWith({ mine: false, sort_desc: true, limit: 10, offset: 0 });
});

it("H5 工作台空闲队列不再重复预热优先入口的列配置", async () => {
  const { prefetchAllPages } = await import("@/app/pagePrefetch");
  const { pageLoaders } = await import("@/app/pageLoaders");
  const previous = window.location.href;
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const funds = vi.spyOn(pageLoaders, "funds").mockResolvedValue({ default: () => <div /> });
  const settings = vi.spyOn(pageLoaders, "settings").mockResolvedValue({ default: () => <div /> });
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  window.history.replaceState(null, "", "#/workbench");
  const cancel = prefetchAllPages(["funds", "settings"], () => true, true);
  try {
    await vi.advanceTimersByTimeAsync(1200);
    await vi.dynamicImportSettled();
    expect(settings).toHaveBeenCalled();
    expect(listColumnsApi.all).toHaveBeenCalledExactlyOnceWith("FUND_POOLS");
  } finally {
    cancel?.();
    window.history.replaceState(null, "", previous);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    hidden.mockRestore();
    funds.mockRestore();
    settings.mockRestore();
  }
});

it("桌面设置入口空闲时预载默认字典模块，手机和隐藏入口不预载", async () => {
  const { prefetchAllPages } = await import("@/app/pagePrefetch");
  const registry = await import("@/settings/panels/panelRegistry");
  const { pageLoaders } = await import("@/app/pageLoaders");
  const settings = vi.spyOn(pageLoaders, "settings").mockResolvedValue({ default: () => <div /> });
  const preload = vi.fn(async () => {});
  const lookup = vi.spyOn(registry, "settingsPanelPreload").mockReturnValue(preload);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  try {
    for (const [visible, mobile] of [[[], false], [["settings"], true], [["settings"], false]] as const) {
      const cancel = prefetchAllPages([...visible], () => true, mobile);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.dynamicImportSettled();
      cancel?.();
      expect(preload).toHaveBeenCalledTimes(visible.length && !mobile ? 1 : 0);
    }
    expect(lookup).toHaveBeenCalledExactlyOnceWith("business-dictionary");
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    hidden.mockRestore();
    settings.mockRestore();
    lookup.mockRestore();
  }
});

it("PC 离开工作台后仅准备未访问的订单和客户，资金仍在打开时读取", async () => {
  const { scheduleNavigationPreviews, prefetchOnIntent } = await import("@/app/pagePrefetch");
  const { prefetchBusinessData } = await import("@/shared/prefetch/businessData");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const prepare = vi.fn();
  vi.useFakeTimers();
  let finish!: () => void;
  vi.mocked(prefetchBusinessData).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  prefetchOnIntent("business", () => true);
  const cancel = scheduleNavigationPreviews(["ledger", "customers", "funds"], () => true, false, false, prepare);
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(ordersApi.listPage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await vi.dynamicImportSettled();
    expect(ordersApi.listPage).not.toHaveBeenCalled();
    expect(customersApi.page).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(1);
    await vi.dynamicImportSettled();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenLastCalledWith(["customers", "funds"]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(ordersApi.listPage).toHaveBeenCalledExactlyOnceWith({ mine: false, sort_desc: true, limit: 10, offset: 0 });
    expect(customersApi.page).toHaveBeenCalledExactlyOnceWith({ limit: 10, offset: 0 }, { minFreshMs: 250 });
    expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
    expect(poolsApi.overview).not.toHaveBeenCalled();
  } finally {
    finish();
    cancel?.();
    vi.useRealTimers();
    hidden.mockRestore();
  }
});

it("工作台后台订单在途时列配置与客户预取最多再等 300ms，提前完成即放行，离开取消", async () => {
  const { scheduleNavigationPreviews, warmNavigationLists } = await import("@/app/pagePrefetch");
  await import("@/app/navigationPreview");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  try {
    for (const mode of ["finish", "timeout", "leave"]) {
      let finish!: () => void;
      vi.mocked(customersApi.page).mockClear();
      vi.mocked(ordersApi.listPage).mockClear().mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve(pageResponse([]));
      }));
      const cancel = scheduleNavigationPreviews(["ledger", "customers"], () => true, true, true);
      try {
        await vi.advanceTimersByTimeAsync(1);
        await vi.dynamicImportSettled();
        expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(700);
        vi.mocked(listColumnsApi.all).mockClear();
        let active = true;
        const columns = warmNavigationLists(["funds"], () => true, () => active);
        await vi.advanceTimersByTimeAsync(98);
        expect(listColumnsApi.all).not.toHaveBeenCalled();
        expect(customersApi.page).not.toHaveBeenCalled();
        if (mode === "leave") { active = false; cancel?.(); }
        if (mode !== "timeout") finish();
        await vi.advanceTimersByTimeAsync(mode === "finish" ? 1 : 202);
        await columns;
        expect(vi.mocked(listColumnsApi.all).mock.calls.filter(([scope]) => scope === "FUND_POOLS")).toHaveLength(mode === "leave" ? 0 : 1);
        await vi.dynamicImportSettled();
        expect(customersApi.page).toHaveBeenCalledTimes(mode === "leave" ? 0 : 1);
      } finally {
        cancel?.();
        finish();
      }
    }
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it("双端订单后台读取期间先加载模块，订单完成再挂载后台表单", async () => {
  const { scheduleNavigationPreviews } = await import("@/app/pagePrefetch");
  await import("@/app/navigationPreview");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  try {
    for (const mobile of [false, true]) {
      let finish!: () => void;
      vi.mocked(stocksApi.inventoryLedger).mockResolvedValueOnce(inventoryLedgerResponse([]));
      vi.mocked(ordersApi.listPage).mockClear().mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve(pageResponse([]));
      }));
      const prepare = vi.fn();
      const cancel = scheduleNavigationPreviews(["business"], () => true, true, mobile, prepare);
      try {
        await vi.advanceTimersByTimeAsync(1);
        await vi.dynamicImportSettled();
        expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
        expect(prepare).not.toHaveBeenCalled();
        finish();
        await vi.advanceTimersByTimeAsync(1);
        expect(prepare).toHaveBeenCalledExactlyOnceWith(["business"]);
      } finally {
        cancel?.();
        finish?.();
      }
    }
  } finally {
    vi.useRealTimers();
    hidden.mockRestore();
  }
});

it("双端收件箱已返回时仍先读库存，等待期间离开不挂载表单或补读订单", async () => {
  const { scheduleNavigationPreviews } = await import("@/app/pagePrefetch");
  await import("@/app/navigationPreview");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  try {
    for (const mobile of [false, true]) {
      for (const leave of [false, true]) {
        let finish!: () => void;
        vi.mocked(stocksApi.inventoryLedger).mockClear().mockReturnValueOnce(new Promise(resolve => {
          finish = () => resolve(inventoryLedgerResponse([]));
        }));
        vi.mocked(ordersApi.listPage).mockClear();
        const prepare = vi.fn();
        const cancel = scheduleNavigationPreviews(["business"], () => true, true, mobile, prepare);
        try {
          await vi.advanceTimersByTimeAsync(1);
          await vi.dynamicImportSettled();
          expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
          expect(prepare).not.toHaveBeenCalled();
          expect(ordersApi.listPage).not.toHaveBeenCalled();
          if (leave) cancel?.();
          finish();
          await vi.advanceTimersByTimeAsync(1);
          await vi.dynamicImportSettled();
          expect(prepare).toHaveBeenCalledTimes(leave ? 0 : 1);
          expect(ordersApi.listPage).toHaveBeenCalledTimes(leave ? 0 : 1);
          expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
        } finally {
          cancel?.();
          finish?.();
        }
      }
    }
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it("库存模块就绪后不等待客户和订单台账，客户就绪时保留库存预备页", async () => {
  const { scheduleNavigationPreviews } = await import("@/app/pagePrefetch");
  const { pageLoaders } = await import("@/app/pageLoaders");
  const { InventoryPanel, OrdersLedgerPanel } = await import("@/business/businessPanels");
  const { CustomerPanel } = await import("@/customers/customerPanels");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const business = vi.spyOn(pageLoaders, "business").mockResolvedValue({ default: () => <div /> });
  let finish!: () => void;
  const customers = vi.spyOn(pageLoaders, "customers").mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ default: () => <div /> });
  }));
  const inventory = vi.spyOn(InventoryPanel, "preload").mockResolvedValue(undefined);
  const ledger = vi.spyOn(OrdersLedgerPanel, "preload").mockResolvedValue(undefined);
  const panel = vi.spyOn(CustomerPanel, "preload").mockResolvedValue(undefined);
  const prepare = vi.fn();
  vi.useFakeTimers();
  const cancel = scheduleNavigationPreviews(["business", "customers"], () => true, true, false, prepare);
  try {
    await vi.advanceTimersByTimeAsync(1);
    await vi.dynamicImportSettled();
    expect(prepare).toHaveBeenCalledExactlyOnceWith(["business"]);
    expect(ledger).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(prepare).toHaveBeenLastCalledWith(["business", "customers"]);
  } finally {
    cancel?.();
    finish();
    vi.useRealTimers();
    for (const spy of [hidden, business, customers, inventory, ledger, panel]) spy.mockRestore();
  }
});

it("H5 工作台次选资金预取等客户完成，最多等待 300ms，离开后不发请求", async () => {
  const { scheduleNavigationPreviews } = await import("@/app/pagePrefetch");
  await import("@/app/navigationPreview");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const key = "erp.h5.last-center";
  const previous = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  vi.useFakeTimers();
  try {
    for (const mode of ["leave", "finish", "timeout"]) {
      let finish!: () => void;
      vi.mocked(customersApi.page).mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve(pageResponse([]));
      }));
      vi.mocked(poolsApi.overview).mockClear();
      const cancel = scheduleNavigationPreviews(["customers", "funds"], () => true, true, true);
      try {
        await vi.advanceTimersByTimeAsync(700);
        await vi.dynamicImportSettled();
        expect(poolsApi.overview).not.toHaveBeenCalled();
        if (mode === "leave") cancel?.();
        if (mode !== "timeout") finish();
        await vi.advanceTimersByTimeAsync(mode === "timeout" ? 300 : 1);
        await vi.dynamicImportSettled();
        expect(poolsApi.overview).toHaveBeenCalledTimes(mode === "leave" ? 0 : 1);
      } finally {
        cancel?.();
        finish();
      }
    }
  } finally {
    if (previous !== null) sessionStorage.setItem(key, previous);
    vi.useRealTimers();
    hidden.mockRestore();
  }
});

it("H5 工作台稍作停留只补读一次常用入口，默认只补库存，离开立即取消", async () => {
  const { scheduleNavigationPreviews, rememberMobileCenter } = await import("@/app/pagePrefetch");
  await import("@/app/navigationPreview");
  const key = "erp.h5.last-center";
  const previous = sessionStorage.getItem(key);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  const start = async () => {
    const cancel = scheduleNavigationPreviews(["business", "customers"], () => true, true, true);
    await vi.advanceTimersByTimeAsync(1);
    await vi.dynamicImportSettled();
    return cancel;
  };
  try {
    sessionStorage.removeItem(key);
    const first = await start();
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
    expect(customersApi.page).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4500);
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(2);
    // 久留只再核对一次默认库存。之后即使继续停留也不得轮询。
    await vi.advanceTimersByTimeAsync(60000);
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(3);
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(customersApi.page).toHaveBeenCalledTimes(1);
    first?.();
    rememberMobileCenter("customers");
    const second = await start();
    await vi.advanceTimersByTimeAsync(12000);
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(4);
    expect(customersApi.page).toHaveBeenCalledTimes(3);
    second?.();
    const last = await start();
    last?.();
    await vi.advanceTimersByTimeAsync(12000);
    expect(customersApi.page).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
    hidden.mockRestore();
    if (previous === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, previous);
  }
});

it("H5 省流量、弱网或隐藏时不排队，切页或写入后取消尚未发出的预读", async () => {
  const { scheduleNavigationPreviews } = await import("@/app/pagePrefetch");
  const { clearApiCache } = await import("@/shared/api/client");
  const connection = Object.getOwnPropertyDescriptor(navigator, "connection");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const schedule = () => scheduleNavigationPreviews(["customers"], () => true, true, true);
  vi.useFakeTimers();
  try {
    for (const value of [{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "3g" }]) {
      Object.defineProperty(navigator, "connection", { configurable: true, value });
      expect(schedule()).toBeUndefined();
    }
    Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "4g" } });
    hidden.mockReturnValue(true);
    expect(schedule()).toBeUndefined();
    hidden.mockReturnValue(false);
    const cancel = schedule();
    expect(cancel).toBeTypeOf("function");
    cancel?.();
    const afterWrite = schedule();
    clearApiCache();
    await vi.runAllTimersAsync();
    afterWrite?.();
    expect(listColumnsApi.all).not.toHaveBeenCalled();
    expect(customersApi.page).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    hidden.mockRestore();
    if (connection) Object.defineProperty(navigator, "connection", connection);
    else Reflect.deleteProperty(navigator, "connection");
  }
});

it.each([true, false])("业务直达在权限返回前只加载目标面板代码，不读列表（手机 %s）", async (mobile) => {
  const { warmEntryModules } = await import("@/app/pagePrefetch");
  const { InventoryPanel, OrdersLedgerPanel, InstallmentsPanel } = await import("@/business/businessPanels");
  const spies = [InventoryPanel, OrdersLedgerPanel, InstallmentsPanel].map(panel =>
    vi.spyOn(panel, "preload").mockResolvedValue(undefined));
  try {
    warmEntryModules("/business/inventory", mobile);
    expect(spies[0]).toHaveBeenCalledTimes(1);
    expect(spies[1]).not.toHaveBeenCalled();
    warmEntryModules("/business/ledger", mobile);
    expect(spies[0]).toHaveBeenCalledTimes(1);
    expect(spies[1]).toHaveBeenCalledTimes(1);
    expect(spies[2]).not.toHaveBeenCalled();
    expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
    expect(ordersApi.listPage).not.toHaveBeenCalled();
    expect(ordersApi.ledgerSummary).not.toHaveBeenCalled();
  } finally {
    spies.forEach(spy => spy.mockRestore());
  }
});

it("分期直达仅在具备权限且没有附加筛选时预取合约和合计", async () => {
  const { prefetchEntry } = await import("@/app/pagePrefetch");
  prefetchEntry("/business/collections", "?status=OVERDUE", () => true, true);
  prefetchEntry("/business/collections", "", () => false, false);
  prefetchEntry("/business/collections", "", code => code === "installment.read", false);
  await waitFor(() => expect(installmentsApi.page).toHaveBeenCalledTimes(1));
  expect(installmentsApi.page).toHaveBeenCalledWith({ contract_type: "STOCK_SALE", limit: 10, offset: 0, sort_desc: true });
  expect(installmentsApi.totals).toHaveBeenCalledTimes(1);
  expect(installmentsApi.totals).toHaveBeenCalledWith({ contract_type: "STOCK_SALE" });
});

it("期间首屏预取遵守报表权限、深链条件和当前会话", async () => {
  vi.mocked(reportsApi.dataCenter).mockResolvedValueOnce(dataCenterSummary());
  const { prefetchPeriodEntry } = await import("@/app/pagePrefetch");
  const period = currentReportPeriod(dayjs(), 10);
  const allow = () => true;
  await prefetchPeriodEntry("/operations", "", code => code === "report.read", period, allow);
  await prefetchPeriodEntry("/operations", "?period=all", allow, period, allow);
  await prefetchPeriodEntry("/operations", "", allow, period, () => false);
  let current = true;
  const pending = prefetchPeriodEntry("/operations", "", allow, period, () => current);
  current = false;
  await pending;
  expect(reportsApi.dataCenter).not.toHaveBeenCalled();
  await prefetchPeriodEntry("/operations", "", allow, period, allow);
  expect(reportsApi.dataCenter).toHaveBeenCalledWith(period);
  await prefetchPeriodEntry("/workbench", "", allow, period, allow);
  expect(workbenchApi.summary).not.toHaveBeenCalled();
});

it("订单直达预取并行读取汇总，切换会话后不再发起列表请求", async () => {
  const { prefetchLedgerEntry } = await import("@/business/orders/ledger/query/ledgerEntry");
  await prefetchLedgerEntry(() => false);
  expect(ordersApi.ledgerSummary).not.toHaveBeenCalled();
  let current = true;
  const pending = prefetchLedgerEntry(() => current);
  expect(ordersApi.ledgerSummary).toHaveBeenCalledWith({ mine: false });
  current = false;
  await pending;
  expect(ordersApi.listPage).not.toHaveBeenCalled();
  await prefetchLedgerEntry(() => true);
  expect(ordersApi.listPage).toHaveBeenCalledWith({ mine: false, sort_desc: true, limit: 10, offset: 0 });
});

it("客户需求池直达仅预取授权的无筛选列表和统计，保留个人排序与分页", async () => {
  const { prefetchEntry } = await import("@/app/pagePrefetch");
  const lists = await import("@/shared/lib/lists/listColumns");
  const defaults = vi.spyOn(lists, "readListDefaults").mockResolvedValue({ pageSize: 25, sortDesc: false });
  try {
    const allow = (code: string) => code === "lead.read";
    prefetchEntry("/customers", "?tab=leads", () => false, false);
    prefetchEntry("/customers", "?tab=leads&keyword=AA", allow, false);
    prefetchEntry("/customers/leads/17", "", allow, true);
    prefetchEntry("/customers", "?tab=leads", allow, false);
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalledTimes(1));
    expect(leadsApi.page).toHaveBeenCalledWith({ limit: 25, offset: 0, sort_desc: false });
    expect(leadsApi.summary).toHaveBeenCalledTimes(1);
    expect(leadsApi.summary).toHaveBeenCalledWith({});
    expect(customersApi.page).not.toHaveBeenCalled();
    expect(counterpartiesApi.page).not.toHaveBeenCalled();
  } finally {
    defaults.mockRestore();
  }
});

it("H5 我的订单只预取本人数据，附加筛选时不提前查询", async () => {
  const { prefetchEntry } = await import("@/app/pagePrefetch");
  prefetchEntry("/business/ledger", "?mine=true&keyword=TH", () => true, true);
  prefetchEntry("/business/ledger", "?mine=true", () => false, true);
  prefetchEntry("/business/ledger", "?mine=true", () => true, true);
  await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledTimes(1));
  expect(ordersApi.listPage).toHaveBeenCalledWith({ mine: true, sort_desc: true, limit: 10, offset: 0 });
  expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
  expect(ordersApi.ledgerSummary).toHaveBeenCalledWith({ mine: true });
});

it("H5 订单首页并行读取，遇到自定义分页排序后再次进入不再猜测默认值", async () => {
  const { prefetchLedgerEntry } = await import("@/business/orders/ledger/query/ledgerEntry");
  const lists = await import("@/shared/lib/lists/listColumns");
  const defaults = vi.spyOn(lists, "readListDefaults").mockResolvedValue({ pageSize: 25, sortDesc: false });
  try {
    const start = () => prefetchLedgerEntry(() => true, { mobile: true });
    const pending = start();
    expect(ordersApi.listPage).toHaveBeenCalledWith({ mine: false, sort_desc: true, limit: 10, offset: 0 });
    await pending;
    expect(ordersApi.listPage).toHaveBeenLastCalledWith({ mine: false, sort_desc: false, limit: 25, offset: 0 });
    vi.mocked(ordersApi.listPage).mockClear();
    await start();
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(ordersApi.listPage).toHaveBeenCalledWith({ mine: false, sort_desc: false, limit: 25, offset: 0 });
  } finally {
    defaults.mockRestore();
    sessionStorage.removeItem("erp.ledger.customView");
  }
});

it("业务首屏预取复用库存与游戏数据请求，重复调用不重复请求", async () => {
  const { prefetchBusinessData } = await vi.importActual<typeof import("@/shared/prefetch/businessData")>("@/shared/prefetch/businessData");
  const current = () => true;
  await prefetchBusinessData(() => false);
  expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
  expect(gameTypesApi.list).not.toHaveBeenCalled();
  const first = prefetchBusinessData(current);
  await Promise.resolve();
  expect(gameTypesApi.list).toHaveBeenCalledTimes(1);
  expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
  expect(prefetchBusinessData(current)).toBe(first);
  await first;
  expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
  expect(stocksApi.inventoryLedger).toHaveBeenCalledWith({ sort_desc: true, limit: 10, offset: 0 });
  expect(gameTypesApi.list).toHaveBeenCalledTimes(1);
  expect(gameTypesApi.list).toHaveBeenCalledWith({ include_inactive: true });
});

it("H5 库存直达并行预取首页，自定义配置只补读匹配页且后续跳过默认请求", async () => {
  const { prefetchBusinessData } = await vi.importActual<typeof import("@/shared/prefetch/businessData")>("@/shared/prefetch/businessData");
  const lists = await import("@/shared/lib/lists/listColumns");
  const defaults = vi.spyOn(lists, "readListDefaults").mockResolvedValue({ pageSize: 25, sortDesc: false });
  const load = () => prefetchBusinessData(() => true, true);
  try {
    defaults.mockResolvedValueOnce({ pageSize: 10, sortDesc: true });
    const first = load();
    expect(stocksApi.inventoryLedger).toHaveBeenCalledWith({ sort_desc: true, limit: 10, offset: 0 });
    await first;
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
    await load();
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(3);
    expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith({ sort_desc: false, limit: 25, offset: 0 });
    await load();
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(4);
    expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith({ sort_desc: false, limit: 25, offset: 0 });
  } finally {
    defaults.mockRestore();
    sessionStorage.removeItem("erp.inventory.customView");
  }
});

async function renderShell(options: { user?: string; initialPath?: string; mobile?: boolean } = {}) {
  const { initialPath = "/workbench", mobile, ...rest } = options;
  if (mobile) {
    const media = window.matchMedia("(max-width: 640px)");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
  }
  await act(async () => {
    renderApp(
      <MemoryRouter initialEntries={[initialPath]}>
        <AppShell />
      </MemoryRouter>,
      rest,
    );
    await Promise.resolve();
  });
}

describe("AppShell：导航可达性（页签 ↔ 页面一一对应）", () => {
  it("工作台冷启动的时段配置复用当期汇总的有限等待窗口", async () => {
    const original = window.location.href;
    window.history.replaceState(null, "", "#/workbench");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.mocked(workbenchApi.summary).mockReturnValue(new Promise(() => {}));
      await renderShell({ user: "admin" });
      expect(workbenchApi.summary).toHaveBeenCalled();
      expect(workbenchApi.daySchedule).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(workbenchApi.daySchedule).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      window.history.replaceState(null, "", original);
    }
  });

  it("电脑直接进入业务中心即读取当前场景，跨页面复用上传图，恢复原图时释放旧图", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 16, 8, 0));
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:morning";
      static revokeObjectURL = revoke;
    });
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
    const image = "1".repeat(64);
    vi.mocked(workbenchApi.daySchedule).mockResolvedValue({
      ...defaultDaySchedule, morning: { ...defaultDaySchedule.morning, image },
    });
    vi.mocked(workbenchApi.dayImage).mockResolvedValue(new Blob(["morning"], { type: "image/webp" }));
    await renderShell({ user: "admin", initialPath: "/business/inventory" });
    const root = document.documentElement;
    expect(root.dataset.h5Period).toBeUndefined();
    expect(root.dataset.dayPeriod).toBe("morning");
    expect(workbenchApi.dayImage).toHaveBeenCalledWith("morning", image, expect.any(AbortSignal));
    expect(root.style.getPropertyValue("--day-scene-image")).toContain("blob:morning");
    await screen.findByRole("tab", { name: "库存中心", selected: true }, { timeout: 10_000 });
    await ui.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: "工作台" }));
    expect(await screen.findByRole("heading", { name: /^上午好，/ }, { timeout: 10_000 })).toBeVisible();
    expect(workbenchApi.dayImage).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(2026, 11, 16, 11, 0));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(root.dataset.dayPeriod).toBe("noon");
    expect(revoke).toHaveBeenCalledWith("blob:morning");
    // 再次进入同一时段，新请求还没完成时，不能渲染前一天已释放的地址。
    let finish!: (blob: Blob) => void;
    vi.mocked(workbenchApi.dayImage).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.setSystemTime(new Date(2026, 11, 17, 8, 0));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(root.style.getPropertyValue("--day-scene-image")).toBe("");
    await act(async () => { finish(new Blob(["morning"], { type: "image/webp" })); });
    expect(root.style.getPropertyValue("--day-scene-image")).toContain("blob:morning");
    vi.mocked(workbenchApi.daySchedule).mockResolvedValue(defaultDaySchedule);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(root.style.getPropertyValue("--day-scene-image")).toBe("");
    expect(root.dataset.dayPeriod).toBe("morning");
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("员工手机按后台欢迎语切换湖景，跨午夜先更新日期，回到前台读取管理员新配置", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 15, 23, 59));
    onTestFinished(() => { vi.useRealTimers(); });
    const schedule = {
      predawn: { start: "00:25", greeting: "拂晓好" }, morning: { start: "06:00", greeting: "上午好" },
      noon: { start: "11:00", greeting: "中午好" }, afternoon: { start: "13:00", greeting: "下午好" },
      evening: { start: "18:00", greeting: "夜深了" },
    };
    vi.mocked(workbenchApi.daySchedule).mockResolvedValue(schedule);
    await renderShell({ user: "employee", mobile: true });
    expect(await screen.findByRole("heading", { name: /^夜深了，/ })).toBeVisible();
    vi.setSystemTime(new Date(2026, 11, 16, 0, 24));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.getByText("12月16日 星期三")).toBeVisible();
    expect(document.documentElement.dataset.h5Period).toBe("evening");
    vi.setSystemTime(new Date(2026, 11, 16, 0, 25));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("heading", { name: /^拂晓好，/ })).toBeVisible();
    expect(document.documentElement.dataset.h5Period).toBe("predawn");
    expect(document.documentElement.dataset.dayPeriod).toBe("predawn");
    vi.mocked(workbenchApi.daySchedule).mockResolvedValue({ ...schedule, predawn: { start: "00:30", greeting: "早" } });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("heading", { name: /^夜深了，/ })).toBeVisible();
    expect(document.documentElement.dataset.h5Period).toBe("evening");
  });
  it("业务中心库存加载时先显示表头", async () => {
    let finish!: (value: Awaited<ReturnType<typeof stocksApi.inventoryLedger>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof stocksApi.inventoryLedger>>>((resolve) => { finish = resolve; });
    vi.mocked(stocksApi.inventoryLedger).mockReturnValueOnce(pending);
    await renderShell({ user: "admin", initialPath: "/business/inventory" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalled(), { timeout: 15_000 });
    expect(await screen.findByRole("columnheader", { name: "订单号" }, { timeout: 15_000 })).toBeVisible();
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    await act(async () => { finish(inventoryLedgerResponse([])); await pending; });
  });

  it("客户中心合作方加载时先显示表头", async () => {
    let finish!: (value: Awaited<ReturnType<typeof counterpartiesApi.page>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof counterpartiesApi.page>>>((resolve) => { finish = resolve; });
    vi.mocked(counterpartiesApi.page).mockReturnValueOnce(pending);
    await renderShell({ user: "admin", initialPath: "/customers" });
    await ui.click(await screen.findByRole("tab", { name: /合作方/ }, { timeout: 15_000 }));
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenCalled(), { timeout: 15_000 });
    expect(await screen.findByRole("columnheader", { name: "合作方" }, { timeout: 15_000 })).toBeVisible();
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    await act(async () => { finish(pageResponse([])); await pending; });
  });

  it("客户需求池等待周期配置时显示表头和加载状态", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let finishPage!: (value: Awaited<ReturnType<typeof leadsApi.page>>) => void;
    const configPending = new Promise<Awaited<ReturnType<typeof optionSetsApi.get>>>((resolve) => { finishConfig = resolve; });
    const pagePending = new Promise<Awaited<ReturnType<typeof leadsApi.page>>>((resolve) => { finishPage = resolve; });
    vi.mocked(optionSetsApi.get).mockImplementation((code) => code === "BUSINESS_PERIOD" ? configPending : Promise.resolve([] as never));
    vi.mocked(leadsApi.page).mockReturnValueOnce(pagePending);
    await renderShell({ user: "admin", initialPath: "/customers" });
    await ui.click(await screen.findByRole("tab", { name: "客户需求池" }, { timeout: 10_000 }));
    expect(await screen.findByRole("columnheader", { name: "需求编号" })).toBeVisible();
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    expect(screen.queryByText("暂无客户需求")).not.toBeInTheDocument();
    expect(leadsApi.page).not.toHaveBeenCalled();
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); await configPending; });
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalled(), { timeout: 15_000 });
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    await act(async () => { finishPage(pageResponse([])); await pagePending; });
  });

  it("资金直达只交接一次实时总览，写入失效后重新核验", async () => {
    const { beginOverviewPress, prepareOverviewEntry, readOverview } = await import("@/finance/overview/overviewEntry");
    const { clearApiCache } = await import("@/shared/api/client");
    const original = window.location.href;
    try {
      window.history.replaceState(null, "", "#/funds?tab=deposits");
      prepareOverviewEntry();
      expect(poolsApi.overview).not.toHaveBeenCalled();
      window.history.replaceState(null, "", "#/funds");
      prepareOverviewEntry();
      await readOverview();
      expect(poolsApi.overview).toHaveBeenCalledTimes(1);
      await readOverview();
      expect(poolsApi.overview).toHaveBeenCalledTimes(2);
      prepareOverviewEntry();
      clearApiCache();
      await readOverview();
      expect(poolsApi.overview).toHaveBeenCalledTimes(4);
      window.history.replaceState(null, "", "#/workbench");
      const press = beginOverviewPress();
      expect(poolsApi.overview).toHaveBeenCalledTimes(5);
      window.history.replaceState(null, "", "#/funds");
      prepareOverviewEntry(press);
      await readOverview();
      expect(poolsApi.overview).toHaveBeenCalledTimes(5);
      expect(press()).toBeUndefined();
      const stale = beginOverviewPress();
      clearApiCache();
      prepareOverviewEntry(stale);
      await readOverview();
      expect(poolsApi.overview).toHaveBeenCalledTimes(7);
    } finally {
      window.history.replaceState(null, "", original);
    }
  });

  it("资金中心账户加载时先显示表头", async () => {
    let finish!: (value: Awaited<ReturnType<typeof poolsApi.overview>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof poolsApi.overview>>>((resolve) => { finish = resolve; });
    vi.mocked(poolsApi.overview).mockImplementation(() => pending);
    await renderShell({ user: "admin", initialPath: "/funds" });
    await waitFor(() => expect(poolsApi.overview).toHaveBeenCalled(), { timeout: 15_000 });
    await waitFor(() => expect(screen.getByRole("columnheader", { name: "资金账户" })).toBeVisible(), { timeout: 15_000 });
    // 加载态文案会随空表/骨架切换，这里只锁「表头先于数据到达」及数据到达后不崩。
    await act(async () => { finish({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" }); await pending; });
  });

  it("资金明细等待周期配置时显示表头和加载状态", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    const configPending = new Promise<Awaited<ReturnType<typeof optionSetsApi.get>>>((resolve) => { finishConfig = resolve; });
    vi.mocked(optionSetsApi.get).mockImplementation((code) => code === "BUSINESS_PERIOD" ? configPending : Promise.resolve([] as never));
    await renderShell({ user: "admin", initialPath: "/funds" });
    await ui.click(await screen.findByRole("tab", { name: "资金明细" }, { timeout: 10_000 }));
    expect(await screen.findByRole("columnheader", { name: "流水号" })).toBeVisible();
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    expect(screen.queryByText(/资金流水数据不可用/)).not.toBeInTheDocument();
    expect(cashflowsApi.list).not.toHaveBeenCalled();
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); await configPending; });
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalled(), { timeout: 15_000 });
  });

  it("经营中心准备周期和加载报表时先显示表头", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let finishReport!: (value: Awaited<ReturnType<typeof reportsApi.monthlyPnl>>) => void;
    const configPending = new Promise<Awaited<ReturnType<typeof optionSetsApi.get>>>((resolve) => { finishConfig = resolve; });
    const reportPending = new Promise<Awaited<ReturnType<typeof reportsApi.monthlyPnl>>>((resolve) => { finishReport = resolve; });
    vi.mocked(optionSetsApi.get).mockImplementation((code) => code === "BUSINESS_PERIOD" ? configPending : Promise.resolve([] as never));
    vi.mocked(reportsApi.monthlyPnl).mockReturnValueOnce(reportPending);
    await renderShell({ user: "admin", initialPath: "/operations" });
    await ui.click(await screen.findByRole("tab", { name: "经营损益" }, { timeout: 15_000 }));
    expect(await screen.findByRole("columnheader", { name: "月份" }, { timeout: 15_000 })).toBeVisible();
    expect(reportsApi.monthlyPnl).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "导出" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); await configPending; });
    await waitFor(() => expect(reportsApi.monthlyPnl).toHaveBeenCalled(), { timeout: 15_000 });
    expect(screen.getByRole("columnheader", { name: "月份" })).toBeVisible();
    expect(screen.getAllByRole("status", { name: "正在加载数据" }).length).toBeGreaterThan(0);
    await act(async () => { finishReport(reportResponse([], { sales_income: "0", operating_profit: "0" }) as never); await reportPending; });
  });

  it("工作台直达并行读取消息和当期汇总，汇总展示后才预热手机导航", async () => {
    const original = window.location.href;
    const { pageLoaders } = await import("@/app/pageLoaders");
    // 模块首次编译耗时不属于本用例要验证的五秒请求交接窗口。
    const { prefetchBusinessData } = await import("@/shared/prefetch/businessData");
    await Promise.all([
      pageLoaders.workbench(), import("@/app/SignedInShell"),
      import("@/business/OrdersPage"), import("@/finance/FinancePage"), import("@/customers/CustomersPage"),
    ]);
    const funds = vi.spyOn(pageLoaders, "funds");
    let finish!: (value: ReturnType<typeof workbenchSummary>) => void;
    let finishDetails!: () => void;
    // 保持首批预读在途，隔离按缓存有效期触发的补读。补读次数由上方虚拟时钟用例验证。
    let finishOrders!: () => void;
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(new Promise(resolve => {
      finishOrders = () => resolve(pageResponse([]));
    }));
    vi.mocked(notificationsApi.list).mockResolvedValue({
      items: [{ id: 17, notification_type: "PROFIT_PENDING", title: "分润", message: "等待分润", entity_type: "order", entity_id: "HS0002", read_at: null }],
      next_cursor: null,
    });
    vi.mocked(notificationsApi.profitDetails).mockReturnValue(new Promise(resolve => { finishDetails = () => resolve([]); }));
    vi.mocked(workbenchApi.summary).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    try {
      window.history.replaceState(null, "", "#/workbench");
      await renderShell({ user: "admin", mobile: true });
      await screen.findByTestId("workbench-personal-orders", {}, { timeout: 15_000 });
      expect(workbenchApi.summary).toHaveBeenCalledWith(undefined);
      // 汇总尚未返回，消息在短暂让行后仍须独立发起。
      await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith({ limit: 3, category: "latest" }));
      expect(workbenchApi.summary).toHaveBeenCalledBefore(vi.mocked(notificationsApi.list));
      expect(funds).not.toHaveBeenCalled();
      // 工作台统计可见前，库存与其他中心都不能抢占首屏连接。
      expect(prefetchBusinessData).not.toHaveBeenCalled();
      expect(ordersApi.listPage).not.toHaveBeenCalled();
      await act(async () => { finish(workbenchSummary({ period: currentReportPeriod(), personal_orders: 9 })); });
      await waitFor(() => expect(screen.getByTestId("workbench-personal-orders")).toHaveTextContent("9"));
      expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(notificationsApi.profitDetails).toHaveBeenCalledWith([17]));
      expect(funds).not.toHaveBeenCalled();
      await act(async () => finishDetails());
      await waitFor(() => expect(funds).toHaveBeenCalled());
      await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith({ sort_desc: true, limit: 10, offset: 0 }));
      expect(ordersApi.listPage).toHaveBeenCalledWith({ mine: false, sort_desc: true, limit: 10, offset: 0 });
      await waitFor(() => expect(customersApi.page).toHaveBeenCalledWith({ limit: 10, offset: 0 }, { minFreshMs: 250 }), { timeout: 3000 });
      await waitFor(() => expect(poolsApi.overview).toHaveBeenCalledTimes(1));
      await waitFor(() => {
        expect(document.querySelector(".page-slot--hidden .h5-business")).toBeInTheDocument();
        expect(document.querySelector(".page-slot--hidden .h5-finance")).toBeInTheDocument();
      }, { timeout: 5000 });
      expect(document.querySelector(".page-enter .h5-business, .page-enter .h5-finance")).toBeNull();
      expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
      expect(poolsApi.overview).toHaveBeenCalledTimes(1);
    } finally {
      finishOrders();
      funds.mockRestore();
      window.history.replaceState(null, "", original);
    }
  });

  it("页面计时等待工作台数据展示后才结束", async () => {
    let finishSummary!: (value: Awaited<ReturnType<typeof workbenchApi.summary>>) => void;
    vi.mocked(workbenchApi.summary).mockReturnValue(new Promise((resolve) => { finishSummary = resolve; }));
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      await renderShell({ user: "admin", initialPath: "/workbench" });
      await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
      expect(orderFormFieldsApi.preloadShortcuts).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /自营·回收/ })).toBeEnabled();
      expect(log.mock.calls.some(([message]) => String(message).includes("页面加载计时"))).toBe(false);

      await act(async () => { finishSummary(workbenchSummary({ period: currentReportPeriod(), personal_orders: 7 })); });
      expect(await screen.findByTestId("workbench-personal-orders")).toHaveTextContent("7");
      await waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringMatching(/页面加载计时.*工作台/)), { timeout: 5_000 });
    } finally {
      log.mockRestore();
    }
  });

  it("主导航和页面内页签都记录加载耗时", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      await renderShell({ user: "admin", initialPath: "/workbench" });
      const nav = screen.getByRole("navigation", { name: "主导航" });
      await ui.click(within(nav).getByRole("button", { name: "设置" }));
      const appearance = await screen.findByRole("tab", { name: "外观" }, { timeout: 15_000 });
      await waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringMatching(/页面加载计时.*设置/)), { timeout: 5_000 });
      log.mockClear();
      await ui.click(appearance);
      await waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringMatching(/页面加载计时.*设置.*外观/)), { timeout: 5_000 });
    } finally {
      log.mockRestore();
    }
  });

  it("工作台空闲时预取建单配置，点击建单时读取最新启用账户", async () => {
    await renderShell({ user: "admin", initialPath: "/customers" });
    await screen.findByRole("tab", { name: "客户档案" }, { timeout: 15_000 });
    expect(document.querySelector(".workbench-page")).toBeNull();
    await ui.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: "工作台" }));
    expect(await screen.findByRole("heading", { name: /^(凌晨好|上午好|中午好|下午好|晚上好)，.+$/ })).toBeVisible();
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
    await waitFor(() => expect(orderFormFieldsApi.preloadShortcuts).toHaveBeenCalledWith(
      ["HS", "TH", "DG", "FUNDDEPOSIT", "STUDIOEXP"],
    ), { timeout: 10000 });
    expect(orderFormFieldsApi.list).not.toHaveBeenCalledWith("HS", true);
    expect(poolsApi.list).not.toHaveBeenCalledWith({ activeOnly: true });
    await ui.click(screen.getByRole("button", { name: /自营·回收/ }));
    expect(await screen.findByText("新建回收订单", {}, { timeout: 15_000 })).toBeVisible();
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledWith({ activeOnly: true }));
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list).mock.calls.some(([scope]) => scope === "HS")).toBe(true));
  });

  it("侧栏渲染全部导航入口（限定在 nav 内，避开页面同名按钮）", async () => {
    await renderShell();
    const nav = await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 });
    expect(within(nav).getAllByRole("button").map(item => item.textContent))
      .toEqual(["工作台", "业务中心", "客户中心", "资金中心", "经营中心", "设置"]);
  });

  it("桌面资金入口仅主键按下预读，取消不切页", async () => {
    await renderShell({ user: "admin" });
    const nav = await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 });
    const funds = within(nav).getByRole("button", { name: "资金中心" });
    const press = (button: number, ctrlKey = false) => fireEvent.pointerDown(funds, {
      pointerType: "mouse", isPrimary: true, button, ctrlKey,
    });
    press(2);
    press(0, true);
    expect(poolsApi.overview).not.toHaveBeenCalled();
    press(0);
    expect(poolsApi.overview).toHaveBeenCalledTimes(1);
    fireEvent.pointerCancel(funds);
    expect(within(nav).getByRole("button", { name: "工作台" })).toHaveAttribute("aria-current", "page");
  });

  it("电脑从工作台首次进入客户档案时并行准备入口，回访不重复预取默认列表", async ({ onTestFinished }) => {
    const previews = await import("@/app/pagePrefetch");
    const entry = vi.spyOn(previews, "prefetchEntry");
    onTestFinished(() => { entry.mockRestore(); });
    await renderShell({ user: "admin" });
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    const customers = within(nav).getByRole("button", { name: "客户中心" });
    fireEvent.click(customers);
    await waitFor(() => expect(entry).toHaveBeenCalledWith("/customers", "", expect.any(Function), false));
    await screen.findByRole("tab", { name: "客户档案" });
    fireEvent.click(within(nav).getByRole("button", { name: "工作台" }));
    fireEvent.click(customers);
    await screen.findByRole("tab", { name: "客户档案" });
    expect(entry.mock.calls.filter(([path]) => path === "/customers")).toHaveLength(1);
  });

  it("电脑客户列表未返回时不预取其他中心，切回工作台后迟到结果不启动预取", async ({ onTestFinished }) => {
    const previews = await import("@/app/pagePrefetch");
    const idle = vi.spyOn(previews, "scheduleNavigationPreviews").mockImplementation(() => () => {});
    onTestFinished(() => { idle.mockRestore(); });
    await renderShell({ user: "admin" });
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    let finish!: () => void;
    const request = new Promise<Awaited<ReturnType<typeof customersApi.page>>>(resolve => {
      finish = () => resolve(pageResponse([]));
    });
    vi.mocked(customersApi.page).mockClear().mockReturnValue(request);
    idle.mockClear();
    fireEvent.click(within(nav).getByRole("button", { name: "客户中心" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenCalled());
    expect(idle.mock.calls.some(([, , workbench]) => !workbench)).toBe(false);
    fireEvent.click(within(nav).getByRole("button", { name: "工作台" }));
    await act(async () => finish());
    expect(idle.mock.calls.some(([, , workbench]) => !workbench)).toBe(false);
  });

  it("手机从工作台进入客户档案，列表空态与摘要均已确认才启动后台导航预取", async ({ onTestFinished }) => {
    const previews = await import("@/app/pagePrefetch");
    const idle = vi.spyOn(previews, "scheduleNavigationPreviews").mockImplementation(() => () => {});
    onTestFinished(() => { idle.mockRestore(); });
    await renderShell({ user: "admin", mobile: true });
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    let finishList!: () => void;
    let finishSummary!: () => void;
    const list = new Promise<Awaited<ReturnType<typeof customersApi.page>>>(resolve => {
      finishList = () => resolve(pageResponse([]));
    });
    const summary = new Promise<ReturnType<typeof customerSummary>>(resolve => {
      finishSummary = () => resolve(customerSummary());
    });
    vi.mocked(customersApi.page).mockClear().mockReturnValue(list);
    vi.mocked(customersApi.summary).mockClear().mockReturnValue(summary);
    idle.mockClear();
    fireEvent.click(within(nav).getByRole("button", { name: "客户" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenCalled());
    await waitFor(() => expect(customersApi.summary).toHaveBeenCalled());
    const background = () => idle.mock.calls.filter(([, , workbench]) => !workbench);
    expect(background()).toHaveLength(0);
    await act(async () => finishList());
    expect(background()).toHaveLength(0);
    await act(async () => finishSummary());
    await waitFor(() => expect(background()).toHaveLength(1));
  });

  it("手机按下资金入口后取消只预读余额，不增加已访问页面", async ({ onTestFinished }) => {
    const previews = await import("@/app/pagePrefetch");
    const idle = vi.spyOn(previews, "scheduleNavigationPreviews").mockImplementation(() => () => {});
    onTestFinished(() => { idle.mockRestore(); });
    await renderShell({ user: "admin", mobile: true });
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    const funds = within(nav).getByRole("button", { name: "资金" });
    const count = document.querySelectorAll("#main-content .page-slot").length;
    vi.mocked(poolsApi.overview).mockClear();
    fireEvent.pointerDown(funds, { pointerType: "touch", isPrimary: true, button: 0 });
    fireEvent.pointerCancel(funds);
    await act(async () => { await (await import("@/app/pageLoaders")).pageLoaders.funds(); });
    expect(poolsApi.overview).toHaveBeenCalledTimes(1);
    expect(within(nav).getByRole("button", { name: "工作台" })).toHaveAttribute("aria-current", "page");
    expect(document.querySelectorAll("#main-content .page-slot")).toHaveLength(count);
  });

  it("移动端底部入口顺序为业务、客户、工作台、资金、我的", async () => {
    await renderShell({ user: "admin", mobile: true });
    const nav = await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons.map(item => item.textContent)).toEqual(["业务", "客户", "工作台", "资金", "我的"]);
    expect(buttons[2]).toHaveAttribute("aria-current", "page");
    expect(nav.style.getPropertyValue("--edge-top")).toBe("");
  });

  it.each(["profiles", "counterparties", "leads"])("手机无权查看 %s 数字详情时仍可从底部导航返回", async (section) => {
    await renderShell({ user: "viewer", mobile: true, initialPath: `/customers/${section}/2` });
    const notice = await screen.findByText("暂无可查看的客户资料", {}, { timeout: 10_000 });
    expect(notice.closest(".h5-report-layout")).toBeVisible();
    const nav = await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 });
    expect(within(nav).getByRole("button", { name: "工作台" })).toBeVisible();
  });

  it("员工手机底栏隐藏资金并保留其余四个入口的顺序", async () => {
    await renderShell({ user: "employee", mobile: true });
    const nav = await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 });
    expect(within(nav).getAllByRole("button").map(item => item.textContent)).toEqual(["业务", "客户", "工作台", "我的"]);
  });

  it("逐个点击每个导航项都能切换到对应页面（无白屏、无抛错）", async () => {
    await renderShell();
    const nav = within(await screen.findByRole("navigation", { name: "主导航" }, { timeout: 10_000 }));
    for (const target of nav.getAllByRole("button")) {
      await ui.click(target);
      await waitFor(() => expect(target).toHaveAttribute("aria-current", "page"), { timeout: 10_000 });
      expect(target).toHaveClass("nav-item--active");
    }
    expect(document.querySelectorAll(".page-error-boundary")).toHaveLength(0);
  });

  it("空路径 '/' 重定向到工作台（URL 决定落点）", async () => {
    await renderShell({ initialPath: "/" });
    await waitFor(() =>
      expect(document.querySelector('[aria-current="page"]')?.textContent).toContain("工作台"),
    );
    expect(document.querySelector(".topbar__page")).toBeNull();
    expect(document.querySelector(".topbar__brand .app-brand__mark")).toHaveAttribute("aria-hidden", "true");
  });

});

describe("AppShell：角色展示与退出", () => {
  it("工作台全部时间统计与客户、收益明细保持一致", async () => {
    vi.mocked(workbenchApi.summary).mockImplementation(async (period) => workbenchSummary({ period: (period === null ? null : period ?? currentReportPeriod()) as never }));
    await renderShell({ user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
    await ui.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(null));
    const orderCard = screen.getByTestId("workbench-personal-orders");
    await waitFor(() => expect(orderCard).toHaveAttribute("role", "button"));
    await ui.click(screen.getByTestId("workbench-personal-customers"));
    await waitFor(() => expect(customersApi.page).toHaveBeenCalledWith(expect.objectContaining({ mine_orders: true }), { signal: expect.any(AbortSignal) }));
    expect(await screen.findByText(/订单操作人：.*全部时间/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "工作台" }));
    await waitFor(() => expect(screen.getByTestId("workbench-personal-earnings")).toHaveAttribute("role", "button"));
    await ui.click(screen.getByTestId("workbench-personal-earnings"));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenCalledWith(expect.objectContaining({ mine: true })));
    expect(vi.mocked(reportsApi.commission).mock.lastCall?.[0]).not.toHaveProperty("from");
    expect(vi.mocked(reportsApi.commission).mock.lastCall?.[0]).not.toHaveProperty("to");
    await ui.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true, ...currentReportPeriod() })));
    await ui.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission).mock.lastCall?.[0]).not.toHaveProperty("from"));
    await ui.click(screen.getByRole("button", { name: "工作台" }));
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(null));
  });

  it("我的当期客户跳转展示本人和周期，并按订单口径筛选", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员姓名", is_active: true }] as never);
    await renderShell({ user: "admin", initialPath: "/customers?mine_orders=true&trade_date_from=2026-11-16&trade_date_to=2026-12-15" });
    await waitFor(() => expect(customersApi.page).toHaveBeenCalledWith(expect.objectContaining({ mine_orders: true, trade_date_from: "2026-11-16", trade_date_to: "2026-12-15" }), { signal: expect.any(AbortSignal) }));
    expect(customersApi.summary).toHaveBeenCalledWith(expect.objectContaining({ mine_orders: true, trade_date_from: "2026-11-16", trade_date_to: "2026-12-15" }), { signal: expect.any(AbortSignal) });
    expect(await screen.findByText(/管理员姓名.*2026-11-16.*2026-12-15/)).toBeInTheDocument();
    expect(vi.mocked(customersApi.page).mock.lastCall?.[0]).not.toHaveProperty("created_from");
    await ui.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: currentReportPeriod().from, created_to: currentReportPeriod().to, mine_orders: true }), { signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("button", { name: "清除订单筛选" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.not.objectContaining({ mine_orders: true }), { signal: expect.any(AbortSignal) }));
    expect(screen.queryByText(/管理员姓名.*2026-11-16.*2026-12-15/)).toBeNull();
  });

  it("客户中心的创建日期快捷筛选应用于客户、合作方和需求", async () => {
    await renderShell({ user: "admin", initialPath: "/customers" });
    expect((await screen.findByRole("button", { name: "上期" })).closest(".customer-list-filters")).not.toBeNull();
    await ui.click(await screen.findByRole("button", { name: "上期" }));
    const previous = previousReportPeriod();
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: previous.from, created_to: previous.to }), { signal: expect.any(AbortSignal) }));
    await setAntdDateRange(screen.getByRole("tabpanel"), ui, "2026-01-02", "2026-02-03");
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: "2026-01-02", created_to: "2026-02-03" }), { signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("tab", { name: "合作方（同行/供货方/平台）" }));
    expect(screen.getByRole("button", { name: "上期" }).closest(".counterparty-filter-bar")).not.toBeNull();
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: "2026-01-02", created_to: "2026-02-03" }), { signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("tab", { name: "客户需求池" }));
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalled());
    const initialLeadQuery = vi.mocked(leadsApi.page).mock.lastCall?.[0];
    expect(initialLeadQuery).not.toHaveProperty("created_from");
    expect(initialLeadQuery).not.toHaveProperty("created_to");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: previous.from, created_to: previous.to }), { signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(vi.mocked(leadsApi.page).mock.lastCall?.[0]).not.toHaveProperty("created_from"));
  });

  it("工作台与经营中心共用已配置的周期和临时日期选择", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "10" }] } as never);
    await renderShell({ user: "admin" });
    await screen.findByTestId("workbench-personal-orders");
    const workbench = document.querySelector(".workbench-page") as HTMLElement;
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledWith(currentReportPeriod(dayjs(), 10)));
    await ui.click(within(workbench).getByRole("button", { name: "上期" }));
    const previous = previousReportPeriod(dayjs(), 10);
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(previous));
    const nav = screen.getByRole("navigation", { name: "主导航" });
    await ui.click(within(nav).getByRole("button", { name: "经营中心" }));
    await ui.click(await screen.findByRole("tab", { name: "经营损益" }));
    await waitFor(() => expect(reportsApi.monthlyPnl).toHaveBeenCalledWith(previous));
    await ui.click(screen.getByRole("button", { name: "本期" }));
    await ui.click(within(nav).getByRole("button", { name: "工作台" }));
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(currentReportPeriod(dayjs(), 10)));
  });

  it("工作台个人卡片提供我的当期订单和我的当期收益入口，并进入对应业务视图", async () => {
    await renderShell({ user: "admin" });
    // 单独运行时登录后的页面模块尚未加载，先等工作台入口挂载。
    await screen.findByTestId("workbench-personal-orders", {}, { timeout: 10_000 });
    const topbar = document.querySelector(".topbar") as HTMLElement;
    const workbench = document.querySelector(".workbench-page") as HTMLElement;

    expect(within(topbar).queryByRole("button", { name: "我的订单" })).toBeNull();
    expect(within(topbar).queryByRole("button", { name: "我的收益" })).toBeNull();

    await waitFor(() => expect(within(workbench).getByTestId("workbench-personal-orders")).toHaveAttribute("role", "button"));
    await ui.click(within(workbench).getByTestId("workbench-personal-orders"));
    const routeLoad = { timeout: 10_000 };
    expect(await screen.findByRole("tab", { name: "订单台账" }, routeLoad)).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenCalledWith(expect.objectContaining({ mine: true }), expect.any(AbortSignal)));

    await ui.click(screen.getByRole("button", { name: "工作台" }));
    await waitFor(() => expect(screen.getByTestId("workbench-personal-earnings")).toHaveAttribute("role", "button"));
    await ui.click(screen.getByTestId("workbench-personal-earnings"));
    const commissionTab = await screen.findByRole("tab", { name: "分润对账" }, routeLoad);
    expect(commissionTab).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalledWith(expect.objectContaining({ mine: true })));
  });

  it("顶栏身份不可运行时切换（无下拉选择器）", async () => {
    await renderShell({ user: "admin" });
    const topbar = document.querySelector(".topbar") as HTMLElement;
    // 身份展示的内容属文案，不做断言；核心承诺是「只读、不可运行时切换」。
    expect(topbar.querySelector(".ant-select-selector")).toBeNull();
      expect(within(topbar).getByRole("button", { name: "退出登录" })).toBeTruthy();
  });

});
