import { trackExperience } from "./experience.mjs";
import { setTimeout as wait } from "node:timers/promises";
import { observe } from "./observe.mjs";

import { centers } from "./coverage.mjs";
export { centers };

export function trackGetRequests() {
  const revisionPath = "/api/notifications/revision";
  const inFlight = new Map();
  // 冷启动采集期间仍可能到达请求，去重状态只跟随样本存活，不写入报告。
  const seen = new WeakMap();
  let previousRevision;
  return (entry, key, record, now = performance.now()) => {
    const isRevision = key === revisionPath;
    const overlap = (inFlight.get(key) ?? 0) > 0;
    // 正常轮询在前一次完成后等待 5s，给浏览器拦截计时留 500ms 容差。
    const poll = isRevision && !overlap && previousRevision?.status === 200
      && !previousRevision.failed && now - previousRevision.finished >= 4500;
    if (entry) {
      const keys = seen.get(entry) ?? new Set();
      seen.set(entry, keys);
      if ((isRevision && overlap) || (keys.has(key) && !poll)) {
        entry.duplicates++;
        record.repeated = true;
      } else if (poll) record.poll = true;
      keys.add(key);
      entry.requests.push(record);
    }
    inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
    return (finished = performance.now()) => {
      const count = inFlight.get(key);
      if (count === 1) inFlight.delete(key);
      else inFlight.set(key, count - 1);
      if (isRevision && (!previousRevision || previousRevision.finished <= finished)) {
        previousRevision = { finished, status: record.status, failed: record.failed };
      }
    };
  };
}

// 仅观察同一次导航自然发出的请求，首屏计时已在调用前结束。
export async function observeStartupRequests(row, sleep = wait, now = () => performance.now()) {
  const paths = ["/api/stocks/inventory/ledger", "/api/order-form-fields"];
  if (row.device === "H5") paths.push("/api/finance/overview", "/api/customers");
  const index = path => row.requests.findIndex(q => q.path === path);
  row.standardWindowCount = row.requests.length;
  const deadline = now() + 3500;
  while (paths.some(path => index(path) < 0)) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(50, remaining));
  }
  return paths;
}

export async function sweep(browser, options, mobile, round, rows, samples) {
  const device = mobile ? "H5" : "PC";
  const page = await browser.newPage({
    viewport: { width: mobile ? 390 : 1366, height: 844 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
  });
  page.setDefaultTimeout(6000);
  let current, pending = 0, last = 0;
  const trackGet = trackGetRequests();
  const issue = reason => { if (current) current.errors.push(reason); };
  const tracker = await trackExperience(page);
  let errors = 0, interactions = 0;
  page.on("pageerror", () => { errors++; issue("脚本异常"); });
  const capture = async phase => {
    samples.push({ device, round, phase, ...await tracker.finish(), errors, interactions });
    errors = interactions = 0;
  };
  await page.addInitScript(() => localStorage.setItem("hj.access-token", "audit-local"));
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== options.origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return request.method() === "GET" ? route.continue() : route.abort();
    if (request.method() !== "GET") {
      if (url.pathname === "/api/notifications/sync-reminders" && request.method() === "POST") {
        return route.fulfill({ json: { created: 0, updated: 0, resolved: 0 } });
      }
      issue("已拦截非 GET");
      return route.abort();
    }
    const entry = current;
    // 查询串只在进程内比较，不写入结果。
    const key = url.pathname + url.search;
    const record = { path: url.pathname.replace(/\/[0-9][^/]*/g, "/:id") };
    if (options.variants) {
      const variants = options.variants.get(record.path) ?? new Map();
      options.variants.set(record.path, variants);
      if (!variants.has(key)) variants.set(key, variants.size + 1);
      record.variant = variants.get(key);
    }
    const finishGet = trackGet(entry, key, record);
    pending++;
    try {
      const response = await route.fetch({
        url: options.api + key, maxRedirects: 0, timeout: 12000,
        headers: { "X-Dev-User": "admin", "X-Audit-Key": options.secret },
      });
      const headers = response.headers();
      record.status = response.status();
      record.sql = Number(headers["x-audit-sql"]);
      record.dbMs = Number(headers["x-audit-db-ms"]);
      record.slowestMs = Number(headers["x-audit-slowest-ms"]);
      for (const [key, header] of [["slowestIndex", "x-audit-slowest-index"],
        ["openMs", "x-audit-open-ms"], ["pingMs", "x-audit-ping-ms"],
        ["slowestGcMs", "x-audit-slowest-gc-ms"], ["gcMs", "x-audit-gc-ms"]]) {
        if (headers[header]?.trim()) record[key] = Number(headers[header]);
      }
      record.checkoutMs = Number(headers["x-audit-checkout-ms"]);
      record.serverMs = Number(headers["x-audit-ms"]);
      if (options.lag) await wait(options.lag);
      await route.fulfill({ response });
    } catch {
      record.failed = true;
      await route.abort().catch(() => {});
    } finally {
      finishGet();
      pending--;
      last = performance.now();
    }
  });
  async function settle(delay = 620) {
    const start = performance.now();
    if (delay) await wait(delay);
    while (pending || performance.now() - last < 200) {
      if (performance.now() - start > 13000) { issue("请求未结束"); break; }
      await wait(60);
    }
  }
  const open = async locator => {
    interactions++;
    if (mobile) {
      // Ant 页签通过 transform 横移，直接 tap 可能落在遮罩或相邻页签上。
      const scroll = await locator.evaluate(el => {
        const wrap = el.closest(".ant-tabs-nav-wrap");
        if (!wrap) return;
        const box = el.getBoundingClientRect(), bounds = wrap.getBoundingClientRect();
        if (box.left > bounds.left + 12 && box.right < bounds.right - 12) return;
        const x = bounds.left + bounds.width / 2;
        return { x, y: box.top + box.height / 2, dx: box.left + box.width / 2 - x };
      });
      if (scroll) {
        await page.mouse.move(scroll.x, scroll.y);
        await page.mouse.wheel(scroll.dx, 0);
        await wait(400);
      }
      return locator.tap();
    }
    return locator.click();
  };
  const button = name => page.getByRole("button", { name, exact: true }).first();
  const tab = name => page.getByRole("tab", { name, exact: true }).first();
  async function measure(center, label, phase, action, check, modal = false) {
    current = { device, round, center, label, phase, errors: [], requests: [], duplicates: 0 };
    try {
      await page.evaluate(observe, { label, modal, center, phase, click: phase !== "进入" });
      await action();
      await settle();
      if (!(await check())) issue("目标未激活");
      if (await page.locator(".page-slot.page-enter [role=alert]:visible .ui-data-retry").count()) issue("页面加载错误");
    } catch { issue("操作失败"); }
    finally {
      const result = await page.evaluate(() => window.finishAudit()).catch(() => null);
      if (!result) issue("采样中断");
      rows.push({ ...current, ...result });
      current = undefined;
    }
  }
  async function visit(id) {
    const [center, path] = centers[id];
    const requested = options.pages?.[id];
    const matches = (name, label) => name === label || (label === "合作方" && name.startsWith("合作方（"));
    const wanted = name => !requested || requested.some(label => matches(name, label));
    function checkLabels(names) {
      if (requested?.some(label => !["划转", "新增对账"].includes(label) &&
          !names.some(name => matches(name.trim(), label)))) throw Error("选测入口缺失");
    }
    const route = "#/" + path;
    const navigate = () => page.evaluate(hash => { location.hash = hash; }, route);
    await measure(center, center, "进入", navigate, () => page.evaluate(hash =>
      location.hash.startsWith(hash) && Boolean(document.querySelector(".page-slot.page-enter")), route));
    if (id === "workbench") {
      const todo = button("我的待办");
      if (await todo.isVisible()) {
        const list = page.locator('section[aria-label="我的待办"] .notifications__scroll[aria-busy="false"]');
        for (const phase of ["首访", "回访"]) {
          await measure(center, "待办", phase, () => open(todo), () => list.isVisible());
          await open(todo);
          await list.waitFor({ state: "hidden" });
        }
      }
    }
    if (id === "workbench" && mobile && await button("查看全部消息").isVisible()) {
      await open(button("查看全部消息"));
      await settle();
    }
    if (id === "settings" && mobile) {
      const links = page.locator(".h5-settings-home__links a:visible");
      const names = await links.allInnerTexts();
      checkLabels(names);
      if (!names.length) throw Error("设置菜单缺失");
      for (const phase of ["首访", "回访"]) for (const [index, name] of names.entries()) {
        if (!wanted(name.trim())) continue;
        const back = button("返回设置");
        await measure(center, name.trim(), phase, () => open(links.nth(index)), () => back.isVisible());
        await open(back);
        await links.first().waitFor();
        await settle();
      }
      return;
    }
    // 只读取导航标签，避免误点业务内容中的编辑页签。
    const navigation = id === "workbench" ? page.getByRole("tablist").last()
      : page.locator(".page-slot.page-enter .ui-center-tabs:visible").first().getByRole("tablist").first();
    // 手机消息页签使用短名称，点击按界面名称，选测和报告沿用完整场景名。
    const scenarioName = name => mobile && id === "workbench" && !name.endsWith("消息") ? name + "消息" : name;
    const namesOf = locator => locator.getByRole("tab").evaluateAll(tabs =>
      tabs.filter(t => t.offsetHeight).map(t => t.innerText.trim()).filter(Boolean));
    const top = await namesOf(navigation);
    if (!top.length) throw Error("页签缺失");
    checkLabels(top.map(scenarioName));
    const selected = top.filter(name => wanted(scenarioName(name)));
    if (!selected.length) throw Error("选测页签缺失");
    const seen = new Set();
    async function select(name) {
      const target = tab(name);
      if (await target.getAttribute("aria-selected") === "true") {
        seen.add(scenarioName(name));
        return;
      }
      await measure(center, scenarioName(name), seen.has(scenarioName(name)) ? "回访" : "首访", () => open(target),
        async () => (await target.getAttribute("aria-selected")) === "true");
      seen.add(scenarioName(name));
    }
    for (let pass = 0; pass < 2; pass++) {
      // 单页回访需要先离开当前页签。只操作一个相邻入口，不计入目标样本。
      if (selected.length === 1 && top.length > 1 &&
          await tab(selected[0]).getAttribute("aria-selected") === "true") {
        const away = tab(top.find(name => name !== selected[0]));
        await open(away);
        await settle();
        if (await away.getAttribute("aria-selected") !== "true") throw Error("无法离开当前页签");
      }
      for (const name of selected) {
        await select(name);
        if (id !== "operations") continue;
        const children = await namesOf(page.locator(".page-slot.page-enter .report-subtabs:visible"));
        for (const child of children) await select(child);
        if (children.length > 1) await select(children[0]);
      }
    }
    // 默认激活页没有首访点击，也必须在离开后实际点回。按本轮可见菜单核对。
    const revisited = new Set(rows.filter(row => row.round === round && row.device === device &&
      row.center === center && row.phase === "回访").map(row => row.label));
    for (const label of seen) {
      if (!revisited.has(label)) rows.push({ device, round, center, label, phase: "回访",
        requests: [], duplicates: 0, errors: ["页签回访缺测"] });
    }
    if (id === "funds") {
      for (const [section, name] of [["总览", "划转"], ["对账", "新增对账"]]) {
        if (!wanted(name)) continue;
        await select(section);
        const dialog = page.locator(".ant-modal-content:visible").first();
        for (const phase of ["弹窗首开", "弹窗重开"]) {
          await measure(center, name, phase, () => open(button(name)), () => dialog.isVisible(), true);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await wait(200);
        }
      }
    }
  }
  try {
    if (options.targets.includes("workbench")) {
      current = { device, round, center: "工作台", label: "当期订单数", phase: "冷启动",
        errors: [], requests: [], duplicates: 0 };
      await page.addInitScript(observe, { phase: "冷启动" });
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === "/api/workbench/summary" && r.ok(), { timeout: 30000 }),
        page.goto(options.origin + "/#/workbench", { waitUntil: "commit" }),
      ]);
      const count = (await response.json()).personal_orders;
      if (!Number.isSafeInteger(count)) throw Error("工作台订单数缺失");
      const timing = await page.waitForFunction(expected => {
        const card = document.querySelector('section[aria-label="我的业务总览"][aria-busy=false] [data-testid="workbench-personal-orders"]');
        if (!card?.getClientRects().length || !card.innerText.replaceAll(",", "").match(/\d+/g)?.includes(String(expected))) return;
        return new Promise(done => requestAnimationFrame(() => done(Math.round(performance.now()))));
      }, count, { timeout: 30000 });
      const data = await timing.jsonValue();
      const continuity = await page.evaluate(() => window.finishAudit());
      await settle();
      if (!current.errors.length) {
        current.startupPaths = await observeStartupRequests(current);
        await settle(0);
      }
      await capture("冷启动");
      rows.push({ ...current, ...continuity, data });
      current = undefined;
    }
    await page.goto(options.origin + (options.targets[0] === "workbench" ? "/#/customers" : "/#/workbench"));
    await page.locator("main").waitFor({ timeout: 30000 }).catch(() => {
      throw Error(device + " 未进入工作台，请检查本地开发身份及构建是否使用同源 /api，旧构建请移除 --dist 重试");
    });
    await settle();
    await tracker.checkpoint("起点");
    for (const id of options.targets) {
      try { await visit(id); }
      catch {
        rows.push({ device, round, center: centers[id][0], label: "巡检未完成", phase: "异常",
          requests: [], duplicates: 0, errors: ["检查权限或导航结构"] });
      }
      await tracker.checkpoint(id);
      console.log(device, centers[id][0], "已记录", rows.filter(r => r.round === round && r.device === device && r.center === centers[id][0]).length);
    }
    await capture("巡检");
  } finally { await page.close(); }
}
