// 适配器往返验证：扩展扁平快照 → state API → 扁平快照，核心数据零损。
import assert from "node:assert/strict";
import { toState, fromState, mergeIntoLocal } from "../../../desktop/workbench/weibo_publisher/stateAdapter.mjs";

const REV = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const flat = {
  jobs: [{
    id: "11111111-1111-1111-1111-111111111111", goods: "00123", code: "YYW001",
    status: "ready", batch: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", price: "110.00",
    copy: "文案", url: "https://weibo.com/p/100808x", confirmation: "weibo",
    verification: { url: "https://weibo.com/123/ABC", checkedAt: 123 },
  }],
  products: [{
    goods: "00123", code: "YYW001", revision: "cccccccc-cccc-cccc-cccc-cccccccccccc",
    count: 2, camp: "营地", peer: "同行", title: "标题", copy: "档案文案", floorPriceAuto: true,
  }],
  collected: [{ goods: "00123", syncedAt: 1700000000000, cost: "100", game: "王者荣耀", screenshots: ["a"] }],
  "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb": ["data:image/jpeg;base64,AAA"],
  "productImages:00123": ["data:image/jpeg;base64,BBB"],
  interval: "90", daily: "5", topics: "超话", next: "YYW002",
  markup: { mode: "percent", markup: "10" },
  collectionPlan: { id: "x", enabled: false, times: ["09:00"] },
  collectionReport: "上次采集 OK",
  descriptionLibrary: { samples: [1], updated: 1 },
  weiboSchedule: { id: "booked" },
};

const state = toState(flat, null);
assert.equal(state.revision, null);
assert.equal(state.jobs.length, 1);
assert.equal(state.jobs[0].price, "110.00");
assert.deepEqual(state.jobs[0].payload.verification, { url: "https://weibo.com/123/ABC", checkedAt: 123 });
assert.equal(state.jobs[0].payload.copy, "文案");
assert.equal(state.archives[0].count, 2);
assert.equal(state.archives[0].payload.camp, "营地");
assert.equal(state.captures[0].syncedAt, 1700000000000);
assert.equal(state.assets.length, 2);
assert.equal(state.settings.nextCode, "YYW002");
assert.equal(state.settings.interval, "90");
console.log("PASS toState: 扁平 → 结构化，关键字段入列、其余入 payload");

const { flat: back } = fromState({ ...state, revision: REV });
assert.equal(back.jobs[0].copy, "文案");
assert.deepEqual(back.jobs[0].verification, { url: "https://weibo.com/123/ABC", checkedAt: 123 });
assert.equal(back.products[0].camp, "营地");
assert.equal(back.collected[0].syncedAt, 1700000000000);
assert.deepEqual(back["bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"], ["data:image/jpeg;base64,AAA"]);
assert.equal(back.next, "YYW002");
console.log("PASS fromState: 结构化 → 扁平，业务字段零损");

const merged = mergeIntoLocal(flat, back);
assert.deepEqual(merged.descriptionLibrary, { samples: [1], updated: 1 });
assert.deepEqual(merged.weiboSchedule, { id: "booked" });
assert.equal(merged.jobs[0].copy, "文案");
console.log("PASS mergeIntoLocal: ERP 覆盖对应键、保留本地独有键");

const bad = toState({ jobs: [{ id: "bad", goods: "1", code: "YYW001", status: "ready", batch: "x" }] }, null);
assert.equal(bad.jobs.length, 0, "非法 id/batch 应被过滤");
console.log("PASS 非法任务过滤");

console.log("\n4/4 passed");
