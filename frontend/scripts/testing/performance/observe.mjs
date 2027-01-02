// 由 Playwright 序列化到页面中。每次操作只保留一个采样循环。
export function observe({ label, modal, center, phase, click }) {
  const startup = phase === "冷启动";
  if (startup) {
    // 同一测试页随后还会导航到普通入口，只采集首次文档。
    if (window.top !== window || sessionStorage.getItem("audit-startup")) return;
    sessionStorage.setItem("audit-startup", "1");
  }
  let start = click ? null : performance.now();
  const begin = event => { start = event.timeStamp; };
  if (click) document.addEventListener("click", begin, { capture: true, once: true });
  const result = { skeletons: 0, segments: [], blankFrames: 0, blankMs: 0, cls: 0, shift: 0 };
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden"
    && (el.checkVisibility?.({ checkOpacity: true }) ?? true);
  const first = (root, selector) => [...(root?.querySelectorAll(selector) ?? [])].find(visible);
  let windowStart = 0, previous = 0, score = 0;
  const layout = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      result.shift += entry.value;
      if (entry.hadRecentInput) continue;
      if (entry.startTime - previous > 1000 || entry.startTime - windowStart > 5000) {
        windowStart = entry.startTime;
        score = 0;
      }
      previous = entry.startTime;
      score += entry.value;
      result.cls = Math.max(result.cls, score);
    }
  });
  layout.observe({ type: "layout-shift" });
  let active = true, loading = false, blankStart;
  const skeleton = '.ant-skeleton,.ui-table-skeleton,.h5-payroll-loading,[class*="-skeleton"],.page-loading__spinner';
  const enabled = 'button:not(:disabled),a[href],input:not(:disabled):not([readonly]),textarea:not(:disabled):not([readonly]),[role="button"]';
  const markers = {
    // 哈希已切换时，上一中心仍可能可见。只计客户面板内的业务行或明确空态。
    客户: ".customers-desktop tr.ant-table-row,.customers-desktop .ui-datatable__empty,.h5-customers .h5-card-list[aria-busy=false] .h5-party-row,.h5-customers .h5-empty-state",
    资本收支: ".ui-stat__value",
    订单台账: ".orders-ledger-actions,.orders-h5-list[aria-busy=false] .orders-h5-row,.orders-h5-list[aria-busy=false] .h5-empty-state",
    // 统计卡在重新鉴权时已有占位文字，等工资明细或明确空态出现。
    人员薪资: ".payroll-expense-records,.h5-card-row,.ui-datatable__empty,.h5-empty-state",
    工资发放: ".payroll-outstanding,.payroll-totals,.payroll-pending-warning",
    人员与团队: '.settings-record-card,a[href*="/settings/organization/"],.h5-user-avatar,tr.ant-table-row,.ui-datatable__empty',
    工作台: ".notification__message,.h5-latest-messages__row",
  };
  const inboxSelector = label === "待办" ? ".task-list .notifications__scroll" : ".notifications__scroll";
  const initialSlot = first(document, ".page-slot.page-enter");
  const initial = center === "工作台" && phase !== "进入" ? first(initialSlot, inboxSelector)
    : [...(initialSlot?.querySelectorAll(".ant-tabs-tabpane-active") ?? [])].filter(visible).at(-1) ?? initialSlot;
  const initialHash = location.hash, initialText = initial?.innerText;
  const initialTab = initialSlot?.querySelector('[role="tab"][aria-selected="true"]');
  function frame() {
    if (!active) return;
    if (start == null) return requestAnimationFrame(frame);
    const ms = Math.round(performance.now() - start);
    const slot = first(document, ".page-slot.page-enter");
    const boot = startup ? document.getElementById("root") : null;
    if (startup && !boot) return requestAnimationFrame(frame);
    const panes = [...(slot?.querySelectorAll(".ant-tabs-tabpane-active") ?? [])].filter(visible);
    // 各中心持有独立的页面容器。交接前整个旧页仍可见，不能仅凭其空页签判定白屏。
    const previousCenter = phase === "进入" && slot && slot === initialSlot;
    const root = previousCenter ? slot : startup ? slot ?? boot : modal ? first(document, ".ant-modal-content")
      : center === "工作台" ? (phase === "进入" ? slot : first(slot, inboxSelector))
        : panes.at(-1) ?? slot;
    if (!previousCenter && !startup && !modal && initial && root === initial && initialText === root?.innerText && location.hash === initialHash &&
        initialTab === slot?.querySelector('[role="tab"][aria-selected="true"]')) {
      requestAnimationFrame(frame);
      return;
    }
    const indicator = first(modal ? document : slot ?? boot, skeleton)
      ?? first(document, ".page-loading--page .page-loading__spinner,.page-loading--screen .page-loading__spinner");
    const busy = Boolean(indicator);
    if (!previousCenter && busy && !loading) {
      result.skeletons++;
      result.segments.push({ start: ms, type: indicator.matches(".page-loading__spinner") ? "spinner" : "skeleton" });
    }
    if (loading && !busy) result.segments.at(-1).end = ms;
    loading = !previousCenter && busy;
    const hasContent = root && visible(root) && (root.innerText.trim() || first(root, "canvas,svg,img,input"));
    // 恢复帧结束前一段空白。即使观察结束时仅有一帧，也保留帧数。
    if (blankStart != null) result.blankMs = Math.max(result.blankMs, ms - blankStart);
    if (!hasContent && !busy) {
      blankStart ??= ms;
      result.blankFrames++;
    } else blankStart = undefined;
    if (startup || previousCenter) return requestAnimationFrame(frame);
    if (hasContent) result.shell ??= ms;
    if (hasContent && !busy) {
      const marker = modal ? "input:not(:disabled):not([readonly]),textarea:not(:disabled):not([readonly])"
        : markers[label] ?? "tr.ant-table-row,.h5-card-row,.ui-stat__value,.ant-empty,.h5-finance-list,.notification__message,.notification-empty,.h5-settings-home__links a,.config-center__content,.settings-record-card,.ant-list-item,.ui-money,.ant-descriptions-item-content,.h5-user-avatar,.ui-datatable__empty,.h5-empty-state,.daily-report__details,.daily-trend,.h5-config-title,.business-dictionary summary,.h5-dictionary-head,.notifications__scroll > .ant-typography,.h5-settings-cards,.h5-menu-item";
      // 桌面统计与列表并列。先确认当前页签已挂载资本收支，避免上一页的统计值提前结束计时。
      const data = label === "资本收支" && !root.querySelector(".finance-capital-ledger") ? null : first(root, marker);
      if (data && (modal || data.innerText.trim() || data.querySelector("button"))) result.data ??= ms;
      const control = modal ? data : first(root, enabled);
      if ((modal || result.data != null) && control && !control.closest('[inert],[aria-busy="true"],[aria-disabled="true"]') &&
          getComputedStyle(control).pointerEvents !== "none") result.ready ??= ms;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  window.finishAudit = () => {
    active = false;
    document.removeEventListener("click", begin, true);
    layout.disconnect();
    if (startup) return { blankFrames: result.blankFrames, blankMs: result.blankMs };
    if (start != null) window.auditAction?.({ center, label, phase, start, end: performance.now() });
    return { ...result, overflow: document.documentElement.scrollWidth > innerWidth };
  };
}
