import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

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
        round:1, data:393, errors:[], duplicates:0 };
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
