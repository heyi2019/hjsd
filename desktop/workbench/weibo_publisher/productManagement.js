import { latestCost } from "./merchantSnapshot.js";
import { catalogRows } from "./productCatalog.js";
import { listedTime, formatBeijing } from "./chrome/collectionFilters.js";
import { jobLabel } from "./queue.js";
import { showTab } from "./erpWorkspace.js";

const $ = id => document.getElementById(id);
const internalFields = ["peerCode", "camp", "floorPrice", "system", "peer", "crab", "privatePrice", "platform"];
const unique = values => [...new Set(values.filter(Boolean))];

function options(id, title, values) {
  const select = $(id);
  const selected = select.value;
  const list = unique(values).sort((a,b) => a.localeCompare(b, "zh-CN"));
  select.replaceChildren(new Option(title, ""), ...list.map(name => new Option(name, name)));
  if (list.includes(selected)) select.value = selected;
}

function statuses({tasks, capture, saved}) {
  if (tasks.length) return unique(tasks.map(jobLabel));
  if (capture?.error || capture?.batchError) return ["待检查"];
  return [saved ? "已保存" : "已采集"];
}

function priceChanges(td, alert, markRead) {
  if (!alert?.changes?.length) {
    td.textContent = "—";
    return;
  }
  td.className = "price-changes";
  for (const {label, before, after, delta} of alert.changes) {
    const line = document.createElement("div");
    line.textContent = label+" "+before+" → "+after+" ";
    const trend = document.createElement("strong");
    const falling = delta.startsWith("-");
    trend.className = falling ? "falling" : "rising";
    trend.textContent = (falling ? "下跌 " : "上涨 ") + delta;
    line.append(trend);
    td.append(line);
  }
  const footer = document.createElement("div");
  const time = document.createElement("small");
  time.textContent = "提醒 "+formatBeijing(alert.at);
  const read = document.createElement("button");
  read.textContent = "标为已读";
  read.onclick = () => markRead(alert.id);
  footer.append(time,read);
  td.append(footer);
}

function productRow(item, edit, markRead) {
  const {code, goods, saved, capture, camp, system, platforms, copy, states} = item;
  const tr = document.createElement("tr");
  function cell(value, className = "") {
    const td = tr.insertCell();
    td.className = className;
    td.textContent = value || "—";
    if (value) td.title = value;
    return td;
  }
  function badge(td, label, kind) {
    const span = document.createElement("span");
    span.textContent = label;
    span.className = "badge " + kind;
    td.append(span);
  }
  const number = cell(code || "待编号");
  const id = document.createElement("small");
  id.textContent = "ID " + goods;
  number.append(id);
  cell(saved?.peerCode);
  const shelf = tr.insertCell();
  shelf.className = "shelf";
  badge(shelf, item.shelf, item.shelf === "在售" && !capture?.syncIssue ? "success" :
    item.shelf === "未确认" && !capture?.syncIssue ? "" : "warning");
  if (capture?.syncedAt) {
    const synced = document.createElement("small");
    synced.textContent = "同步 "+formatBeijing(capture.syncedAt);
    shelf.append(synced);
  }
  if (capture?.syncIssue) {
    const issue = document.createElement("small");
    issue.className = "sync-issue";
    issue.textContent = "未核实 · "+capture.syncIssue;
    shelf.append(issue);
  }
  priceChanges(tr.insertCell(),capture?.priceAlert,alertId=>markRead(goods,alertId));
  const cost = latestCost(capture);
  const changedAt = cost && capture.priceUpdatedAt > 0 ? capture.priceUpdatedAt : undefined;
  cell(changedAt ? cost : "", "latest-cost");
  cell(formatBeijing(changedAt,true), "timestamp price-updated");
  cell(camp, "camp");
  cell(cost, "amount");
  cell(formatBeijing(listedTime(capture?.listedAt)), "timestamp");
  cell(formatBeijing(capture?.capturedAt), "timestamp");
  cell(item.floorPrice, "amount");
  if (system) badge(tr.insertCell(), system, system);
  else cell();
  if (saved?.peer) {
    const td = tr.insertCell();
    td.className = "peer";
    td.title = saved.peer;
    badge(td, saved.peer, "name");
  } else cell("", "peer");
  cell(saved?.crab);
  cell(saved?.privatePrice, "amount");
  cell(platforms.join("、"));
  cell(copy || capture?.title || capture?.facts, "summary");
  const state = tr.insertCell();
  for (const label of states) {
    const kind = /核对|暂停|检查|重复|预填/.test(label) ? "warning" : label === "微博提示发送成功" ? "success" : "";
    badge(state, label, kind);
  }
  if (capture?.sharedOnly || saved?.sharedOnly) {
    cell("仅共享").title = "本机没有此商品的采集或档案，配图和发布操作保留在原浏览器。";
    return tr;
  }
  const button = document.createElement("button");
  button.textContent = "编辑";
  button.dataset.goods = goods;
  button.onclick = () => edit(goods);
  tr.insertCell().append(button);
  return tr;
}

export function bindProducts({edit, back, save, remove, acknowledge, syncProducts, stopProductSync}) {
  let rows = [];
  let current;
  let focusAfterUpdate;
  let busy = false;
  let syncing = false;
  let reading = false;
  let canSync = false;
  const toggle = $("priceAlertsToggle");
  const onlyAlerts = () => toggle.getAttribute("aria-pressed") === "true";
  const hasAlert = row => !!row.capture?.priceAlert?.changes?.length;
  function refreshActions() {
    const pending = busy || syncing || reading;
    $("syncProducts").disabled = pending || !canSync;
    for (const button of $("productRows").querySelectorAll("button")) button.disabled = pending;
  }
  async function markRead(goods,alertId) {
    if (busy || reading || syncing) return;
    reading = true;
    refreshActions();
    try { await acknowledge(goods,alertId); }
    finally {
      reading = false;
      refreshActions();
    }
  }
  $("syncProducts").onclick = async () => {
    if (!canSync || busy || reading || syncing) return;
    syncing = true;
    $("syncProducts").textContent = "同步中…";
    $("stopProductSync").hidden = false;
    $("stopProductSync").disabled = false;
    refreshActions();
    try { await syncProducts(); }
    finally {
      syncing = false;
      $("syncProducts").textContent = "同步价格和状态";
      $("stopProductSync").hidden = true;
      refreshActions();
    }
  };
  $("stopProductSync").onclick = () => {
    $("stopProductSync").disabled = true;
    stopProductSync();
  };
  function filter() {
    const query = $("search").value.trim().toLowerCase();
    const unread = onlyAlerts();
    const result = rows.filter(row => {
      const {saved} = row;
      return (!unread || hasAlert(row))
        && (!$("shelfFilter").value || row.shelf === $("shelfFilter").value)
        && (!$("systems").value || row.system === $("systems").value)
        && (!$("peers").value || saved?.peer === $("peers").value)
        && (!$("states").value || row.states.includes($("states").value))
        && (!$("platforms").value || row.platforms.includes($("platforms").value))
        && (!query || row.search.includes(query));
    });
    $("productRows").replaceChildren(...result.map(item => productRow(item, edit, markRead)));
    refreshActions();
    $("emptyProducts").hidden = result.length > 0;
    $("emptyProducts").textContent = rows.length ? "没有匹配商品，请调整筛选条件。" : "暂无商品。可从商品采集载入，或点击「新增商品」。";
    $("results").textContent = result.length === rows.length ? "共 "+rows.length+" 件" : "已筛选 "+result.length+" / "+rows.length+" 件";
    $("productGrid").scrollTop = 0;
  }
  const grid = $("productGrid");
  function updateScrollButtons() {
    const end = grid.scrollWidth - grid.clientWidth;
    $("gridNavigation").hidden = end <= 1;
    $("gridStart").disabled = grid.scrollLeft < 1;
    $("gridEnd").disabled = grid.scrollLeft >= end - 1;
  }
  $("gridStart").onclick = () => { grid.scrollLeft = 0; };
  $("gridEnd").onclick = () => { grid.scrollLeft = grid.scrollWidth; };
  grid.onscroll = updateScrollButtons;
  const observer = new ResizeObserver(updateScrollButtons);
  observer.observe(grid);
  observer.observe(grid.querySelector("table"));

  const selects = ["systems","peers","platforms","states","shelfFilter"];
  for (const id of selects) $(id).onchange = filter;
  $("search").oninput = filter;
  toggle.onclick = () => {
    toggle.setAttribute("aria-pressed",String(!onlyAlerts()));
    filter();
    grid.scrollLeft = 0;
  };
  function resetFilters() {
    toggle.setAttribute("aria-pressed","false");
    for (const id of ["search",...selects]) $(id).value = "";
    filter();
  }
  $("resetFilters").onclick = resetFilters;
  function showCollectedProducts() {
    showTab("products");
    // 用户可能切到采集页时仍保留编辑内容。返回原草稿，不替换资料和配图。
    if (!$("editor").hidden) return false;
    resetFilters();
    grid.scrollLeft = 0;
    return true;
  }
  $("newProduct").onclick = () => edit();
  $("backToProducts").onclick = back;
  $("saveProduct").onclick = async () => {
    $("saveProduct").textContent = "保存中…";
    try { await save(); }
    finally { $("saveProduct").textContent = "保存商品"; }
  };
  $("removeProduct").onclick = () => remove(current.saved);

  function render(collected, jobs, products) {
    rows = catalogRows(collected, jobs, products);
    canSync = collected.some(row => row.warehouse && !row.remoteCapture);
    for (const row of rows) {
      const {goods, code, camp, saved, copy} = row;
      row.states = statuses(row);
      row.shelf = row.capture?.shelfStatus || "未确认";
      row.search = [goods, code, camp, saved?.peerCode, saved?.peer, saved?.crab, copy,
        row.capture?.title, row.capture?.facts].join(" ").toLowerCase();
    }
    $("productCount").textContent = rows.length;
    const changed = rows.filter(hasAlert).length;
    $("priceAlertCount").textContent = changed;
    $("priceAlertSummary").classList.toggle("unread",changed>0);
    options("shelfFilter", "全部货源", rows.map(item => item.shelf));
    options("systems", "全部系统", rows.map(item => item.system));
    options("peers", "全部同行", rows.map(item => item.saved?.peer));
    options("platforms", "全部平台", rows.flatMap(item => item.platforms));
    options("states", "全部状态", rows.flatMap(item => item.states));
    const top = grid.scrollTop;
    filter();
    grid.scrollTop = top;
  }
  function open(row) {
    current = row;
    $("editorTitle").textContent = row ? "编辑商品" : "新增商品";
    $("catalog").hidden = true;
    $("editor").hidden = false;
    $("removeProduct").hidden = !row?.saved || !!row.saved.remoteArchive;
    $("goods").readOnly = !!row;
    $("code").readOnly = !!row?.tasks.length;
    for (const id of internalFields) $(id).value = row?.[id] ?? row?.saved?.[id] ?? "";
    focusAfterUpdate = $("code").readOnly ? $("peerCode") : $("code");
    showTab("products");
  }
  function close() {
    focusAfterUpdate = current?.goods || $("newProduct");
    current = undefined;
    $("editor").hidden = true;
    $("catalog").hidden = false;
    for (const id of internalFields) $(id).value = "";
    $("goods").readOnly = $("code").readOnly = false;
    if (!$("products").hidden) showTab("products");
  }
  function archive(publicData, photos) {
    const record = {...publicData, revision:current?.saved?.revision};
    for (const id of internalFields) record[id] = $(id).value.trim();
    record.floorPriceAuto = !!current?.capture && (!record.floorPrice ||
      (current.floorPriceAuto === true && current.floorPrice === record.floorPrice));
    return {record, photos};
  }
  function controls(disabled) {
    busy = disabled;
    for (const id of ["newProduct","backToProducts","internal","saveProduct","removeProduct","add","preferences"]) $(id).disabled = disabled;
    refreshActions();
    if (!disabled && focusAfterUpdate) {
      const target = typeof focusAfterUpdate === "string"
        ? [...$("productRows").querySelectorAll("button")].find(button=>button.dataset.goods===focusAfterUpdate)
        : focusAfterUpdate;
      if (!$("products").hidden) (target || $("newProduct")).focus();
      focusAfterUpdate = null;
    }
  }
  return {render, open, close, archive, controls, showCollectedProducts};
}
