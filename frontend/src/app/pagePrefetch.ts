import { boundedWait } from "../shared/state/entryRead";
import { pendingInboxRead } from "../workbench/notifications/inboxEntry";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { AiAcquisitionPage, ArtworkPage, WeiboPublisherPage } from "../workbench/quick-access/shortcutPages";
import type { ReportPeriod } from "../shared/lib/reportPeriod";
import { captureApiSession, captureReadScope } from "../shared/api/client";
import { GET_CACHE_TTL_MS } from "../shared/api/getCache";
import { InventoryPanel, OrdersLedgerPanel, InstallmentsPanel } from "../business/businessPanels";
import { CustomerPanel, CounterpartyPanel, CustomerLeadPanel } from "../customers/customerPanels";
import { ReportCommission } from "../operations/reportEntry";
import { SETTINGS_ITEMS, SETTINGS_TAB_ORDER } from "../settings/configCatalog";
import { visibleFundsTabs } from "./navigation";
import { pageLoaders } from "./pageLoaders";

type Can = (permission: string) => boolean;
type Loader = () => Promise<unknown>;

// 预取失败不阻断当前页面，也不触发整页恢复。
function warm(load: Loader) {
  return load().catch(() => undefined);
}

const lastDestination = "erp.h5.last-center";

function preferredMobileCenter(fallback: string) {
  try { return sessionStorage.getItem(lastDestination) ?? fallback; } catch { return fallback; }
}

// 只记录中心标识，不保存路由参数、筛选条件或业务记录。
export function rememberMobileCenter(key: string) {
  if (!["business", "customers", "funds"].includes(key)) return;
  try { sessionStorage.setItem(lastDestination, key); } catch { /* 使用正常队列 */ }
}

function prefetchPage(key: string, mobileCan?: Can) {
  if (!Object.prototype.hasOwnProperty.call(pageLoaders, key)) return Promise.resolve();
  const page = warm(pageLoaders[key as keyof typeof pageLoaders]);
  if (key !== "business") return page;
  // H5 底栏默认进入库存，分期页留到明确选择页签再加载。
  if (mobileCan) return Promise.all([page,
    mobileCan("inventory.read") ? InventoryPanel.preload() : undefined,
    mobileCan("order.read") ? OrdersLedgerPanel.preload() : undefined,
  ]);
  // 队列等待二级模块完成，避免与后续中心争抢带宽。
  return Promise.all([page, InventoryPanel.preload(), OrdersLedgerPanel.preload(), InstallmentsPanel.preload()]);
}

function prepareList(scope: string) {
  const current = captureApiSession();
  void import("../shared/lib/lists/listColumns").then(module => {
    if (current()) return module.readListDefaults(scope);
  }).catch(() => undefined);
}

const loadInventoryDataModule = () => import("../shared/prefetch/businessData");
const loadLedgerEntry = () => import("../business/orders/ledger/query/ledgerEntry");
const ledgerEntry = /^\/business\/ledger\/?$/;
const inventoryEntry = /^\/business(?:\/inventory)?\/?$/;

function canWarmNavigation() {
  return !document.hidden && navigator.onLine && canWarmModules(false);
}

/** 只准备订单路由和面板代码，单行及执行详情由实际点击发起。 */
export function warmLedgerModules() {
  void warm(pageLoaders.business);
  void OrdersLedgerPanel.preload();
}

/** 权限请求在途时仅预热当前路径的代码，不发业务请求。库存入口优先加载取数模块。 */
export function warmEntryModules(pathname: string, mobile: boolean) {
  if (ledgerEntry.test(pathname)) {
    void warm(loadLedgerEntry);
    warmLedgerModules();
    return true;
  }
  if (pathname === "/business/collections") {
    void warm(pageLoaders.business);
    void InstallmentsPanel.preload();
    return true;
  }
  if (inventoryEntry.test(pathname)) {
    void warm(loadInventoryDataModule);
    void warm(pageLoaders.business);
    void InventoryPanel.preload();
    return true;
  }
  const [page, tab] = pathname.split("/").filter(Boolean);
  if (page === "workbench" && tab === "acquisition") void AiAcquisitionPage.preload();
  else if (page === "workbench" && tab === "artwork") void ArtworkPage.preload();
  else if (page === "workbench" && tab === "weibo") void WeiboPublisherPage.preload();
  else if (page && Object.prototype.hasOwnProperty.call(pageLoaders, page)) {
    void warm(pageLoaders[page as keyof typeof pageLoaders]);
    if (page === "settings") warmSettingsCode(pathname, mobile);
  }
  return false;
}

let inventoryEntryRead: { current: () => boolean; task: Promise<void> } | undefined;

function prepareInventory(anticipate = false, current = captureReadScope()) {
  const task = loadInventoryDataModule().then(module => {
    if (current()) return module.prefetchBusinessData(current, anticipate);
  }).catch(() => undefined);
  inventoryEntryRead = { current, task };
  void task.then(() => {
    if (inventoryEntryRead?.task === task) inventoryEntryRead = undefined;
  });
}

// 只预取标准入口。页面仍按实际期间、账号和团队通过同一 GET 键读取。
export async function prefetchPeriodEntry(path: string, search: string, can: Can, period: ReportPeriod, current: () => boolean) {
  if (search || !current()) return;
  if (path === "/operations" && can("finance.read") && can("report.read")) {
    const { reportsApi } = await import("../shared/api/reports.api");
    if (current()) await reportsApi.dataCenter(period);
  }
}

async function prepareInstallments(mobile: boolean) {
  const valid = captureReadScope();
  const href = window.location.href;
  const current = () => valid() && window.location.href === href;
  const firstPage = import("../shared/prefetch/listFirstPage");
  const api = import("../shared/api/installments.api");
  const filters = { contract_type: "STOCK_SALE" };
  await Promise.allSettled([
    api.then(({ installmentsApi }) => current() ? installmentsApi.totals(filters) : undefined),
    Promise.all([firstPage, api]).then(([{ prefetchListFirstPage }, { installmentsApi }]) => {
      if (!current()) return;
      return prefetchListFirstPage("INSTALLMENT", current, mobile, (limit, sort_desc) =>
        installmentsApi.page({ ...filters, limit, offset: 0, sort_desc }));
    }),
  ]);
}

/** 直达时只加载目标页签，不与其余业务模块争抢带宽。 */
export function prefetchEntry(pathname: string, search: string, can: Can, mobile: boolean) {
  const [page, tab] = pathname.split("/").filter(Boolean);
  const query = new URLSearchParams(search);
  if (page === "workbench" && !tab) {
    void warm(pageLoaders.workbench);
    // 工作台就绪后由 scheduleNavigationPreviews 统一预热库存，避免抢占首屏连接。
  } else if (page === "settings") {
    void warm(pageLoaders.settings);
    warmSettingsCode(pathname, mobile, can);
  } else if (page === "operations") {
    void warm(pageLoaders.operations);
    if (can("report.read") && ["commission", "my-earnings"].includes(query.get("tab") ?? "")) {
      void ReportCommission.preload();
    }
  } else if (page === "funds" || page === "customers") {
    void prefetchPage(page);
    prepareCenterList(page, can, query.get("tab") ?? tab);
    if (mobile && page === "funds" && query.get("tab") === "cashflows" && visibleFundsTabs(can).includes("cashflows")) {
      // 直达时与资金中心并行准备流水列表，具体日期、账户与权限仍由页面确认后取数。
      void warm(() => import("../finance/cashflow/CashflowTab"));
    }
    if (page === "customers" && !tab) {
      if (!search && can("customer.read")) prepareCustomerEntry("CUSTOMER", mobile);
      else if (search === "?tab=counterparties" && can("counterparty.read")) prepareCustomerEntry("COUNTERPARTY", mobile);
      else if (search === "?tab=leads" && can("lead.read")) prepareCustomerEntry("LEAD", mobile);
    }
  } else if (page === "business") {
    if (tab === "ledger" && can("order.read")) {
      warmLedgerModules();
      const mine = mobile && search === "?mine=true";
      if ((!search || mine) && ledgerEntry.test(pathname)) {
        const current = captureApiSession();
        const href = window.location.href;
        void loadLedgerEntry().then(module => module.prefetchLedgerEntry(() => current() && window.location.href === href, { mine, mobile }))
          .catch(() => undefined);
      } else prepareList("LEDGER");
    } else if (tab === "collections" && can("installment.read")) {
      void warm(pageLoaders.business);
      InstallmentsPanel.preload();
      if (!search && pathname === "/business/collections") void prepareInstallments(mobile).catch(() => undefined);
      else prepareList("INSTALLMENT");
    } else if ((!tab || tab === "inventory") && can("inventory.read")) {
      if (!search && inventoryEntry.test(pathname)) prepareInventory(mobile);
      else prepareList("INVENTORY");
      // 列表配置决定首屏分页和排序。让请求先发出，页面自身挂载无需等待预载。
      requestAnimationFrame(() => {
        void warm(pageLoaders.business);
        void InventoryPanel.preload();
      });
    }
  }
}

// 与外壳同时下载目标面板代码。权限尚未返回时只预热公开导航项，不触发设置读取。
function warmSettingsCode(pathname: string, mobile: boolean, can?: Can) {
  const [, tab, group, itemKey, extra] = pathname.split("/").filter(Boolean);
  const config = mobile && tab === "config-center";
  if (config) void warm(() => import("@h5/settings/config_center/H5ConfigCenterPanel"));

  const key = config ? itemKey : mobile ? tab : "business-dictionary";
  if (!key || extra || (!config && group)) return;
  const item = SETTINGS_ITEMS.find(entry => entry.key === key);
  if (!item || (config ? item.group.toLowerCase() !== group : !SETTINGS_TAB_ORDER.some(entry => entry === key))) return;
  if ((item.permission && !can?.(item.permission)) || (item.anyPermission && (!can || !item.anyPermission.some(can)))) return;
  void import("../settings/panels/panelRegistry").then(({ settingsPanelPreload }) => settingsPanelPreload(key)?.())
    .catch(() => undefined);
}

function prepareCustomerEntry(scope: "CUSTOMER" | "COUNTERPARTY" | "LEAD", mobile: boolean, intent = false) {
  const valid = captureReadScope();
  const href = window.location.href;
  const current = () => valid() && (intent || window.location.href === href);
  void import("../customers/customerEntry").then(module => module.prefetchCustomerEntry(scope, current, mobile))
    .catch(() => undefined);
  void ({ CUSTOMER: CustomerPanel, COUNTERPARTY: CounterpartyPanel, LEAD: CustomerLeadPanel })[scope].preload();
}

// 页签预热只读列表配置，沿用当前账号的共享缓存。
function prepareCenterList(key: string, can: Can, tab?: string) {
  if (key === "customers") {
    if (tab === "counterparties" && can("counterparty.read")) prepareList("COUNTERPARTY");
    else if (tab === "leads" && can("lead.read")) prepareList("LEAD");
    else if ((!tab || tab === "profiles") && can("customer.read")) prepareList("CUSTOMER");
  } else if (key === "funds") {
    const tabs = visibleFundsTabs(can);
    const target = tab && tabs.includes(tab) ? tab : tabs[0];
    if (target === "cashflows") prepareList("CASHFLOW");
    else if (target === "deposits") prepareList("DEPOSITS");
    else if (target === "reconciliations") prepareList("RECONCILIATIONS");
    else if (target === "overview") prepareList("FUND_POOLS");
  }
}

export function prefetchOnIntent(key: string, can: Can, visited = false) {
  if (key === "business" && can("inventory.read")) {
    // 回访会按实际筛选条件强刷，普通预读不能被强刷复用。
    if (!visited) prepareInventory(true);
    void warm(pageLoaders.business);
    void InventoryPanel.preload();
    return;
  }
  void prefetchPage(key);
  if (key === "customers" && !visited && can("customer.read")) prepareCustomerEntry("CUSTOMER", false, true);
  else prepareCenterList(key, can);
}

// 只预热配置，不提前拉业务记录。使用按账号和团队隔离的短期 GET 缓存，
// 避免空闲时的失败或迟到响应改变已挂载列表的配置状态。
// 列配置预热与首批库存、台账共享连接，主动导航不经过此队列。
let previewBatch: { current: () => boolean; task: Promise<void> } | undefined;

export async function warmNavigationLists(visible: string[], can: Can, current: () => boolean) {
  const scopes: string[] = [];
  if (visible.includes("business") && can("inventory.read")) scopes.push("INVENTORY");
  if (visible.includes("customers") && can("customer.read")) scopes.push("CUSTOMER");
  if (visible.includes("business") && can("order.read")) scopes.push("LEDGER");
  if (visible.includes("funds") && can("finance.overview.read")) scopes.push("FUND_POOLS");
  if (!scopes.length || !current()) return;
  if (previewBatch?.current()) await boundedWait(previewBatch.task, 300);
  if (!current()) return;
  const { listColumnsApi } = await import("../shared/api/orders-api/list-columns");
  for (const scope of scopes) {
    if (!current()) return;
    await listColumnsApi.all(scope);
  }
}

// 只为可见的未访问入口准备数据。桌面资金维持点击时的单次实时查询。
export function scheduleNavigationPreviews(
  entries: string[], can: Can, workbench: boolean, mobile: boolean, prepare?: (keys: string[]) => void,
) {
  const targets: string[] = entries.filter(key => key === "business" || key === "ledger" || key === "customers"
    || (key === "funds" && (mobile || can("finance.overview.read"))));
  if (!targets.length || !canWarmNavigation()) return;
  const valid = captureReadScope();
  const href = window.location.href;
  let cancelled = false;
  const current = () => !cancelled && window.location.href === href && valid() && canWarmNavigation();
  const timers: number[] = [];
  const idle: number[] = [];
  function queue(delay: number, task: () => void) {
    timers.push(window.setTimeout(() => {
      if (!current()) return;
      if (window.requestIdleCallback) idle.push(window.requestIdleCallback(() => {
        if (current()) task();
      }, { timeout: 500 }));
      else task();
    }, delay));
  }
  const preferred = mobile ? preferredMobileCenter("business") : "business";
  // 先准备默认业务页和上次入口，推迟其他中心的数据，避免用户尚未点击就需要再次刷新。
  const later = workbench ? targets.filter(key => key !== preferred && (key === "customers" || key === "funds")) : [];
  const first = targets.filter(key => !later.includes(key));
  const read = async (keys: string[]) => {
    const dataKeys = mobile ? keys : keys.filter(key => key !== "funds");
    if (!dataKeys.length) return;
    const { prefetchNavigation } = await import("./navigationPreview");
    await prefetchNavigation(dataKeys, can, current);
  };
  function renew(key: string, remaining: number) {
    if (!current() || remaining <= 0) return;
    queue(GET_CACHE_TTL_MS, () => {
      void read([key]).then(() => renew(key, remaining - 1)).catch(() => undefined);
    });
  }
  let firstRead: Promise<void> | undefined;
  function prepareFirst(keysToRead = first) {
    if (!current()) return;
    const reading = read(keysToRead).then(() => {
      if (!workbench || !current() || !targets.includes(preferred)) return;
      const key = preferred === "business" ? (can("inventory.read") ? "inventory" : "ledger") : preferred;
      // 默认库存覆盖两个过期周期，其余入口只更新一次。离开、隐藏或数据失效即停止。
      renew(key, key === "inventory" ? 2 : 1);
    }).catch(() => undefined);
    if (targets.includes("customers") && can("customer.read")) void CustomerPanel.preload();
    if (prepare) {
      const keys = targets.filter(key => (workbench && key === "business" && can("inventory.read"))
        || (key === "customers" && can("customer.read"))
        || (key === "funds" && can("finance.overview.read")));
      // 默认库存页不依赖订单台账、客户或资金模块。分批交接时保留之前已就绪的页面。
      const ready = new Set<string>();
      // 代码并行加载，后台挂载会触发表单资料请求，给订单首批数据保留读取窗口。
      const ledgerReady = workbench && keysToRead.includes("ledger") && can("order.read")
        ? boundedWait(reading, 300) : undefined;
      for (const key of keys) {
        const loaded = key === "business"
          ? Promise.all([warm(pageLoaders.business), InventoryPanel.preload()])
          : prefetchPage(key, can);
        const readyToMount = ledgerReady ? Promise.all([loaded, ledgerReady]) : loaded;
        void readyToMount.then(() => {
          if (!current()) return;
          ready.add(key);
          prepare(keys.filter(item => ready.has(item)));
        }).catch(() => undefined);
      }
    }
    return reading;
  }
  queue(workbench ? 0 : 160, () => {
    // 库存未命中缓存时，让后续中心等在途首页完成，避免同时争抢连接。
    if (workbench) {
      // 即使收件箱已经返回，也要等默认库存就绪后再挂载会读取表单资料的后台页。
      firstRead = Promise.resolve(pendingInboxRead()).then(async () => {
        if (!current()) return;
        // 先按真实列配置读取库存，再挂载后台页面，避免表单和人员资料与库存抢连接。
        if (prepare && first.includes("business") && can("inventory.read")) {
          await read(["inventory"]).catch(() => undefined);
          return prepareFirst([...new Set(first.map(key => key === "business" ? "ledger" : key))]);
        }
        return prepareFirst();
      });
      const batch = { current, task: firstRead };
      previewBatch = batch;
      const clear = () => { if (previewBatch === batch) previewBatch = undefined; };
      void firstRead.then(clear, clear);
    } else if (first.includes("ledger") && inventoryEntryRead?.current()) {
      void inventoryEntryRead.task.then(() => prepareFirst());
    } else prepareFirst();
  });
  if (later.length) queue(700, () => {
    // 慢库存会把台账推到第二批预取窗口。只让后台请求短暂错峰，不阻塞主动导航。
    void Promise.resolve(pendingInboxRead()).then(async () => {
      if (!current()) return;
      if (firstRead) await boundedWait(firstRead, 300);
      if (!current()) return;
      // 手机次选入口不同时启动客户和余额大查询，主动导航与上次常用入口不等待。
      if (mobile && later.includes("customers") && later.includes("funds")) {
        await boundedWait(read(["customers"]), 300);
        if (current()) await read(["funds"]);
      } else await read(later);
    }).catch(() => undefined);
  });
  return () => {
    cancelled = true;
    timers.forEach(id => window.clearTimeout(id));
    idle.forEach(id => window.cancelIdleCallback?.(id));
  };
}

/** 登录期间逐个预加载页面。卸载只取消排队任务，已加载页面继续与导航悬停共用。 */
export function prefetchAllPages(visible: string[], can: Can, mobile = false): (() => void) | undefined {
  if (!canWarmModules()) return;

  const keys = Object.keys(pageLoaders).filter(key => visible.includes(key));
  const current = captureApiSession();
  const onWorkbench = () => !stopped && !document.hidden && window.location.hash.split("?")[0] === "#/workbench" && current();
  let index = 0;
  let stopped = false;
  let cancelPending: (() => void) | undefined;
  // 优先准备上次选中的可见入口。慢网只走延后队列。
  const preferred = mobile ? preferredMobileCenter("funds") : "funds";
  if (mobile && canWarmModules(false) && onWorkbench() && keys.includes(preferred)
    && (preferred === "funds" ? can("finance.overview.read")
      : preferred === "business" ? can("inventory.read") || can("order.read")
      : preferred === "customers" && can("customer.read"))) {
    void prefetchPage(preferred, can);
    void Promise.resolve(pendingInboxRead()).then(() =>
      warmNavigationLists([preferred], can, onWorkbench)).catch(() => undefined);
    keys.splice(keys.indexOf(preferred), 1);
  }
  function scheduleNext() {
    if (index >= keys.length) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      cancelPending = () => window.cancelIdleCallback?.(id);
    } else {
      const id = window.setTimeout(run, 250);
      cancelPending = () => window.clearTimeout(id);
    }
  }
  function run() {
    cancelPending = undefined;
    if (stopped || !current()) return;
    if (document.hidden) {
      document.addEventListener("visibilitychange", scheduleNext, { once: true });
      cancelPending = () => document.removeEventListener("visibilitychange", scheduleNext);
      return;
    }
    if (index === 0 && canWarmModules(false) && onWorkbench()) {
      void Promise.resolve(pendingInboxRead()).then(() =>
        warmNavigationLists(keys, can, onWorkbench)).catch(() => undefined);
    }
    const key = keys[index++];
    void prefetchPage(key, mobile ? can : undefined).then(() => {
      if (stopped || !current()) return;
      // PC 设置首次展示业务字典，移动端只展示菜单。空闲时仅准备代码。
      if (key === "settings" && !mobile && canWarmNavigation()) warmSettingsCode("/settings", false, can);
      scheduleNext();
    });
  }
  // 首屏优先，普通网络尽早利用空闲时间。慢速连接继续留出取数时间。
  const delay = canWarmModules(false) ? 600 : 3000;
  const startupDelay = window.setTimeout(scheduleNext, delay);
  return () => {
    window.clearTimeout(startupDelay);
    stopped = true;
    cancelPending?.();
  };
}
