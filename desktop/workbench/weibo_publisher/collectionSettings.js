import { validatePricing } from "./batchListing.js";
import { collectionFilter } from "./chrome/collectionFilters.js";
import { dailyTimes, disableCollection, saveCollection } from "./collectionSchedule.js";
import { confirmAction } from "./confirmation.js";

const $ = id => document.getElementById(id);
const value = id => $(id).value.trim();

function pricing() {
  const mode = value("priceMode");
  if (mode==="fixed") return validatePricing({mode,fixed:value("fixedMarkup")});
  if (mode==="tiers") {
    const tiers = value("priceTiers").split(/\r?\n/).map(line=>{
      const pair = line.trim().split(/\s+/);
      if (pair.length!==2) throw new Error("分段加价每行填写一个起点和加价比例，用空格分开。");
      return {min:pair[0],rate:pair[1]};
    });
    return validatePricing({mode,tiers});
  }
  return validatePricing({mode,markup:value("markup")});
}

function read(withPrice) {
  const filters = {minCost:value("minCost"),maxCost:value("maxCost"),system:value("collectSystem"),
    within:value("listedWithin"),from:value("listedFrom"),until:value("listedUntil")};
  collectionFilter(filters);
  const pages = Number(value("pages"));
  if (!Number.isInteger(pages) || pages<1 || pages>10) throw new Error("请选择 1 至 10 页。");
  return {filters,pages,markup:withPrice ? pricing() : undefined};
}

function toggle() {
  for (const id of ["listedFrom","listedUntil"]) $(id).parentElement.hidden = value("listedWithin")!=="custom";
  for (const [id,mode] of [["markup","percent"],["fixedMarkup","fixed"],["priceTiers","tiers"]])
    $(id).parentElement.hidden = value("priceMode")!==mode;
  $("collectionTimes").parentElement.hidden = $("autoHelp").hidden = !$("autoCollect").checked;
}

export function bindCollectionSettings(notice) {
  let revision;
  let pending = false;
  let dirty = false;
  const tools = $("collectionTools");
  tools.oninput = () => { dirty=true; };
  tools.onchange = toggle;
  function display(plan,force=false) {
    $("collectionStatus").hidden = $("disableCollection").hidden = !plan?.enabled;
    $("collectionState").textContent = plan?.enabled ?
      "每日 "+plan.times.join("、")+" · 下次 "+new Date(plan.next).toLocaleString("zh-CN",{hour12:false}) : "";
    // 闹钟只推进下次执行时间。保留本页正在编辑的筛选项。
    if (!force && revision===plan?.id) return;
    if (!force && dirty) {
      if (!plan?.enabled) $("autoCollect").checked = false;
      toggle();
      notice("其他窗口已修改采集设置。当前输入已保留，请刷新后核对再保存。");
      return;
    }
    revision = plan?.id;
    dirty = false;
    if (plan) {
      const {filters,pricing:rule} = plan;
      $("pages").value = plan.pages;
      for (const [id,key] of [["minCost","minCost"],["maxCost","maxCost"],["collectSystem","system"],
        ["listedWithin","within"],["listedFrom","from"],["listedUntil","until"]]) $(id).value = filters[key] || "";
      $("priceMode").value = rule.mode;
      if (rule.mode==="percent") $("markup").value = rule.markup;
      if (rule.mode==="fixed") $("fixedMarkup").value = rule.fixed;
      if (rule.mode==="tiers") $("priceTiers").value = rule.tiers.map(t=>t.min+" "+t.rate).join("\n");
      $("collectionTimes").value = plan.times.join("、");
    }
    $("autoCollect").checked = !!plan?.enabled;
    toggle();
  }

  async function initialize() {
    const {collectionPlan,collectionReport,markup} = await chrome.storage.local.get(["collectionPlan","collectionReport","markup"]);
    if (markup) $("markup").value = markup;
    display(collectionPlan,true);
    $("collectionReport").textContent = collectionReport || "";
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area!=="local") return;
    if (changes.collectionPlan && !pending) display(changes.collectionPlan.newValue);
    if (changes.collectionReport) $("collectionReport").textContent = changes.collectionReport.newValue || "";
  });

  async function save(disable) {
    if (pending) return;
    pending = true;
    const button = $(disable ? "disableCollection" : "saveCollection");
    const label = button.textContent;
    button.textContent = disable ? "关闭中…" : "保存中…";
    $("saveCollection").disabled = $("disableCollection").disabled = true;
    try {
      if (disable) {
        display(await disableCollection(),true);
        notice("已关闭自动采集，已采集的商品保留。");
        return;
      }
      const {filters,pages,markup} = read(true);
      const enabled = $("autoCollect").checked;
      const times = enabled ? dailyTimes(value("collectionTimes")) : [];
      if (enabled && !await confirmAction("每天 "+times.join("、")+"（本机时间）从已登录号库的筛选首页采集 "+pages+" 页。只保存到本机商品列表，不入队、不发布。浏览器重启后计划仍有效。","开启自动采集")) {
        const {collectionPlan} = await chrome.storage.local.get("collectionPlan");
        display(collectionPlan);
        $("autoCollect").checked = !!collectionPlan?.enabled;
        toggle();
        notice("已取消，未保存本次更改。手动采集仍使用表单当前输入。");
        return;
      }
      const plan = await saveCollection({filters,pages,pricing:markup,enabled,times},revision);
      display(plan,true);
      notice("采集设置已保存。"+(enabled?"已开启每日自动采集。":"自动采集已关闭。"));
    } catch (error) { notice(error.message); }
    finally {
      pending = false;
      button.textContent = label;
      $("saveCollection").disabled = $("disableCollection").disabled = false;
    }
  }
  $("saveCollection").onclick = () => save(false);
  $("disableCollection").onclick = () => save(true);
  async function manualSettings(batch) {
    const settings = read(batch);
    // 旧版只记住手动采集使用的比例。保存整套设置后，以该套配置为准。
    if (!revision && value("priceMode")==="percent") {
      let rule;
      try { rule = pricing(); }
      catch { return settings; } // 只采集不依赖定价，错误比例也不能写入旧版偏好。
      await chrome.storage.local.set({markup:rule.markup});
    }
    return settings;
  }
  return {initialize,read:manualSettings,pricing};
}
