import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("版本轮询单列，重叠和过快请求仍计为重复", () => {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { trackGetRequests } from "./scenarios.mjs";
    const row = { keys: new Set(), requests: [], duplicates: 0 };
    const next = trackGetRequests();
    const revision = "/api/notifications/revision";
    function get(path, time, status = 200) {
      const record = { path, status };
      return next(row, path, record, time);
    }
    get(revision, 500)(500);
    const finish = get(revision, 5000);
    finish(9600);
    const slow = get(revision, 10000); // 开始间隔足够，但上一请求刚结束。
    get(revision, 15000)(15000); // 前一次仍在途。
    slow(15100);
    get(revision, 20000, 503)(20000);
    get(revision, 25000)(25000); // 上次失败，重试不算正常轮询。
    get("/api/list-columns?scope=INVENTORY", 0)(0);
    get("/api/list-columns?scope=INVENTORY", 10000)(10000);
    console.log(JSON.stringify([row.duplicates, row.requests.map(r => r.poll ? "poll" : r.repeated ? "duplicate" : "first")]));
  `], {
    cwd: fileURLToPath(new URL("../../../../frontend/scripts/testing/performance/", import.meta.url)),
    encoding: "utf8",
  });
  expect(JSON.parse(result)).toEqual([4, ["first", "poll", "duplicate", "duplicate", "poll", "duplicate", "first", "duplicate"]]);
});

it("冷启动条件请求分端记录标准窗口、延长观察与未覆盖，保留首屏计时", () => {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { observeStartupRequests } from "./scenarios.mjs";
    import { report } from "./report.mjs";
    const rows = [];
    for (const device of ["PC", "H5", "H5"]) {
      const requests = ["/api/stocks/inventory/ledger", "/api/order-form-fields"].map(path => ({path}));
      Object.assign(requests[0], {status:200, serverMs:90, sql:4, dbMs:70, slowestMs:58,
        checkoutMs:1, slowestIndex:3, slowestGcMs:54, gcMs:56});
      const row = { device, requests, phase:"冷启动", center:"工作台", label:"当期订单数",
        round:1, data:393, blankFrames:0, blankMs:0, errors:[], duplicates:0 };
      let ms = 0;
      row.startupPaths = await observeStartupRequests(row, async delay => {
        ms += delay;
        if (ms === 100) requests.push({path:"/api/finance/overview"});
        if (ms === 150 && rows.length === 1) requests.push({path:"/api/customers"});
      }, () => ms);
      rows.push(row);
      console.log(ms, row.standardWindowCount, requests.length, row.data);
    }
    console.log(report(rows, null, {rounds:1, lag:0}));
  `], {
    cwd: fileURLToPath(new URL("../../../../frontend/scripts/testing/performance/", import.meta.url)),
    encoding: "utf8",
  });
  expect(result).toContain("0 2 2 393\n150 2 4 393\n3500 2 3 393");
  expect(result).toContain("第 3 条 SQL 与全代回收重叠 54 ms");
  expect(result).toContain("最慢 SQL ms 58 ＞ 50");
  expect(result).toContain("| 4 | 70 | 58 | 1 | 3 | 54 | 56 |");
  expect(result).toContain("| — | — | — |");
  expect(result).toContain("/api/order-form-fields（标准）");
  expect(result).toContain("/api/customers（延长观察）");
  expect(result).toContain("/api/customers（未覆盖）");
});

it("客户中心进入忽略上一中心残留内容和加载中的卡片，只认目标行或空态", () => {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { JSDOM } from "jsdom";
    import { observe } from "./observe.mjs";
    const { window } = new JSDOM("<main class='page-slot page-enter'></main>", {url:"http://localhost/#/workbench"});
    let frame;
    Object.assign(globalThis, { window, document:window.document, location:window.location,
      innerWidth:390, getComputedStyle:window.getComputedStyle, requestAnimationFrame:fn=>{frame=fn;},
      PerformanceObserver:class { observe(){} disconnect(){} } });
    Object.defineProperty(window.HTMLElement.prototype,"innerText",{get(){return this.textContent;}});
    window.HTMLElement.prototype.getClientRects = () => [{}];
    let slot = document.querySelector("main");
    const switchCenter = html => {
      const next = slot.cloneNode(false);
      next.innerHTML = html;
      slot.replaceWith(next);
      slot = next;
    };
    const sample = (html, label = "客户") => {
      location.hash = "/workbench";
      slot.innerHTML = '<div class="ui-stat__value">99</div>';
      observe({label,center:label === "客户" ? "客户" : "资金",phase:label === "客户" ? "进入" : "首访",click:false});
      location.hash = "/customers";
      frame();
      switchCenter(html);
      frame();
      return window.finishAudit().data != null;
    };
    const gap = (html) => {
      slot.innerHTML = "原页";
      observe({label:"客户",center:"客户",phase:"进入",click:false});
      slot.innerHTML = html;
      frame();
      switchCenter("新页");
      frame();
      return window.finishAudit().blankFrames;
    };
    slot.innerHTML = '<div class="ui-stat__value">99</div><div class="ant-tabs-tabpane-active"></div>';
    observe({label:"业务",center:"业务",phase:"进入",click:false});
    location.hash = "/business/inventory";
    frame();
    const retained = window.finishAudit();
    console.log(JSON.stringify([
      retained.blankFrames, retained.data != null, retained.shell != null,
      gap(""), gap('<span class="page-loading__spinner"></span>'),
      sample('<div class="h5-customers"><div class="h5-card-list" aria-busy="true"><div class="h5-party-row">旧值</div></div></div>'),
      sample('<div class="h5-customers"><div class="h5-card-list" aria-busy="false"><div class="h5-party-row">客户</div></div></div>'),
      sample('<div class="customers-desktop"><table><tr class="ant-table-row"><td>客户</td></tr></table></div>'),
      sample('<div class="customers-desktop"><div class="ui-datatable__empty">暂无客户</div></div>'),
      sample('<div class="ant-tabs-tabpane-active"><span class="ui-stat__value">旧页汇总</span></div>', "资本收支"),
      sample('<div class="ant-tabs-tabpane-active"><span class="ui-stat__value">0</span><div class="finance-capital-ledger"></div></div>', "资本收支")
    ]));
  `], {
    cwd: fileURLToPath(new URL("../../../../frontend/scripts/testing/performance/", import.meta.url)),
    encoding: "utf8",
  });
  expect(JSON.parse(result)).toEqual([0, false, false, 1, 0, false, true, true, true, false, true]);
});

it("双端空白门禁拦截单帧、持续空白和采样缺失，覆盖冷启动", () => {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { analyze } from "./report.mjs";
    const samples = [{blankMs:0, blankFrames:0}, {blankMs:0, blankFrames:1},
      {blankMs:16, blankFrames:1}, {blankMs:100, blankFrames:6}, {}, {phase:"冷启动"}, {phase:"冷启动", blankMs:0, blankFrames:0}];
    for (const device of ["PC","H5"]) {
      const {pages} = analyze(samples.map(s => ({device, phase:"进入", round:1, center:"业务",
        label:"业务", errors:[], requests:[], shell:30, data:60, ...s})));
      console.log(JSON.stringify(pages.map(p => p.failed ? p.warnings[0] : "通过")));
    }
  `], {
    cwd: fileURLToPath(new URL("../../../../frontend/scripts/testing/performance/", import.meta.url)),
    encoding: "utf8",
  });
  const expected = ["通过", "短暂空白", "短暂空白", "持续空白", "空白缺测", "空白缺测", "通过"];
  expect(result.trim().split("\n").map(line => JSON.parse(line))).toEqual([expected, expected]);
});

it("双端文档指标分开校验冷启动与交互，缺测和脚本异常阻断，错误率按受影响样本去重", () => {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { experienceChecks, phaseTasks } from "./experience.mjs";
    import { report } from "./report.mjs";
    const config = { version:4, rounds:1, targets:["workbench"], lag:0 };
    const samples = ["PC","H5"].flatMap(device => {
      const base = {device, round:1, CLS:0.1, tasks:[], errors:0};
      return [{...base, phase:"冷启动", LCP:2500}, {...base, phase:"巡检", INP:200, interactions:1,
        tasks:[{startTime:1,duration:50},{startTime:100,duration:80}],
        heap:[{center:"起点",bytes:2097152},{center:"workbench",bytes:1048576}]}];
    });
    samples[1].actions = [
      {center:"业务",label:"订单",phase:"进入",start:90,end:100},
      {center:"业务",label:"分期",phase:"切换",start:150,end:210}
    ];
    const checks = () => experienceChecks(samples, config);
    const cold = {...samples[0], timeOrigin:1, tasks:[{startTime:1,duration:80}]};
    const next = {...samples[1], timeOrigin:1, tasks:[...cold.tasks,{startTime:100,duration:80}]};
    console.log(phaseTasks(next,[cold]).length, phaseTasks({...next,timeOrigin:2},[cold]).length);
    console.log(JSON.stringify(checks().map(x => x.warnings)));
    samples[0].LCP++;
    samples[1].INP++;
    samples[1].CLS = 0.11;
    samples[2].tasks = null;
    samples[3].errors = 2;
    samples[3].heap.pop();
    console.log(JSON.stringify(checks().map(x => x.failed)));
    const base = {round:1,device:"H5",center:"工作台",phase:"进入",data:40,shell:10,blankMs:0,blankFrames:0};
    const rows = [{...base,errors:["脚本异常","脚本异常"],requests:[{path:"/api/a",failed:true,status:500}]},
      {...base,errors:[],requests:[{path:"/api/b",status:200,serverMs:2}]}];
    console.log(report(rows,null,config,samples));
  `], {
    cwd: fileURLToPath(new URL("../../../../frontend/scripts/testing/performance/", import.meta.url)),
    encoding: "utf8",
  });
  expect(result).toContain("1 2\n[[],[],[],[]]\n[false,false,true,true]");
  expect(result).toContain("LCP 超标");
  expect(result).toContain("CLS 超标、INP 超标");
  expect(result).toContain("长任务 缺测");
  expect(result).toContain("JS 堆 缺测、脚本异常");
  expect(result).toContain("| 1 | 80 | 80 |");
  expect(result).toContain("| 100.0 | 80 | 业务 / 分期 / 切换 |");
  expect(result).not.toContain("业务 / 订单 / 进入");
  expect(result).toContain("| 2.00 | 1.00 | 2.00 | -1.00 |");
  expect(result).toContain("| 50.00% (1/2) | 50.00% (1/2) |");
});
