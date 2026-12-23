import { captureApiSession } from "../shared/api/client";
import { businessTabs, pageLoaders } from "./pageLoaders";

type Can = (permission: string) => boolean;
type Loader = () => Promise<unknown>;

// 预取失败不阻断当前页面，也不触发整页恢复。
function warm(load: Loader) {
  return load().catch(() => undefined);
}

async function prefetchPage(key: string) {
  if (!Object.prototype.hasOwnProperty.call(pageLoaders, key)) return;
  const page = warm(pageLoaders[key as keyof typeof pageLoaders]);
  if (key === "business") await Promise.all(Object.values(businessTabs).map(warm));
  await page;
}

function prepareList(scope: string) {
  const current = captureApiSession();
  void import("../shared/lib/listColumns").then(module => {
    if (current()) return module.readListDefaults(scope);
  }).catch(() => undefined);
}

function prepareInventory() {
  const current = captureApiSession();
  void import("../shared/prefetch/businessData").then(module => {
    if (current()) return module.prefetchBusinessData(current);
  }).catch(() => undefined);
}

/** 直达时只加载目标页签，不与其余业务模块争抢带宽。 */
export function prefetchEntry(pathname: string, search: string, can: Can) {
  const [page, tab] = pathname.split("/").filter(Boolean);
  if (page === "settings") {
    void warm(pageLoaders.settings);
  } else if (page === "customers" && !tab && can("customer.read")) {
    void warm(pageLoaders.customers);
    prepareList("CUSTOMER");
  } else if (page === "business") {
    if (tab === "ledger" && can("order.read")) {
      void warm(pageLoaders.business);
      void warm(businessTabs.ledger);
      prepareList("LEDGER");
    } else if (tab === "collections" && can("installment.read")) {
      void warm(pageLoaders.business);
      void warm(businessTabs.collections);
      prepareList("INSTALLMENT");
    } else if (/^\/business(?:\/inventory)?\/?$/.test(pathname) && can("inventory.read")) {
      void warm(pageLoaders.business);
      void warm(businessTabs.inventory);
      if (!search) prepareInventory();
    }
  }
}

export function prefetchOnIntent(key: string, can: Can) {
  void prefetchPage(key);
  if (key === "business" && can("inventory.read")) prepareInventory();
}

/** 登录期间逐个预加载页面。卸载只取消排队任务，已加载页面继续与导航悬停共用。 */
export function prefetchAllPages(visible: string[]): (() => void) | undefined {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g") return;

  const keys = Object.keys(pageLoaders).filter(key => visible.includes(key));
  let index = 0;
  let stopped = false;
  let cancelPending: (() => void) | undefined;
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
    if (stopped) return;
    cancelPending = undefined;
    void prefetchPage(keys[index++]).then(() => {
      if (!stopped) scheduleNext();
    });
  }
  // 首屏优先，普通网络尽早利用空闲时间。慢速连接继续留出取数时间。
  const delay = connection?.effectiveType === "3g" ? 3000 : 600;
  const startupDelay = window.setTimeout(scheduleNext, delay);
  return () => {
    window.clearTimeout(startupDelay);
    stopped = true;
    cancelPending?.();
  };
}
