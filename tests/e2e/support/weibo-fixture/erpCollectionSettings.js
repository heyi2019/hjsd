import { collectionFilter } from "./collectionFilters.js";
import { dailyTimes, saveCollection } from "./collectionSchedule.js";
import { validatePricing } from "./batchListing.js";

// 只由已核验的本机 ERP 宿主页调用。执行仍由现有计划锁和闹钟负责。
export async function collectionSettingsRequest({method, settings, revision}) {
  const {collectionPlan,collectionReport,markup} = await chrome.storage.local.get(["collectionPlan","collectionReport","markup"]);
  if (method === "read") return {plan:collectionPlan,report:collectionReport,markup};
  if (method !== "save") throw new Error("未知的采集设置操作");
  const {filters,pages,pricing,enabled,times} = settings;
  collectionFilter(filters);
  validatePricing(pricing);
  if (!Number.isInteger(pages) || pages < 1 || pages > 10 || typeof enabled !== "boolean")
    throw new Error("采集页数应为 1 至 10 页");
  const plan = await saveCollection({filters,pages,pricing,enabled,times: enabled ? dailyTimes(times.join("、")) : []},revision);
  return {plan,report:collectionReport};
}
