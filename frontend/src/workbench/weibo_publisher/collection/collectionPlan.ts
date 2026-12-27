export const collectionDefaults = {minCost:"", maxCost:"", system:"", within:"all", from:"", until:"", pages:"1",
  mode:"percent", markup:"10", fixed:"", tiers:"0 10", enabled:false, times:""};
export type CollectionForm = typeof collectionDefaults & {autoApprove?: boolean};
type Pricing = {mode:string; fixed?:string; markup?:string; tiers?:{min:string;rate:string}[]};
function decimal(text:string, digits:number) {
  return new RegExp("^\\d{1," + digits + "}(\\.\\d{1,2})?$").test(text);
}
export function collectionPlan(form:CollectionForm) {
  const {minCost,maxCost,system,within,from,until,mode,markup,fixed,enabled} = form;
  if ([minCost,maxCost].some(v => v && !decimal(v,9)) || (minCost && maxCost && Number(minCost)>Number(maxCost)))
    throw new Error("请核对折后提货价区间，金额最多两位小数。");
  const pages = Number(form.pages);
  if (!Number.isInteger(pages) || pages<1 || pages>10) throw new Error("采集页数应为 1 至 10 页。");
  if (within === "custom" && (!from || !until || from>until)) throw new Error("请填写有效的上架时间范围。");
  const times = enabled ? [...new Set(form.times.trim().split(/[\s,，、;；]+/))].sort() : [];
  if (enabled && times.some(t => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new Error("每日时刻按 09:00、15:00 填写。");
  let pricing:Pricing;
  if (mode==="tiers") {
    const lines = form.tiers.trim().split(/\r?\n/);
    const tiers = lines.map(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length!==2 || !decimal(parts[0],9) || !decimal(parts[1],4)) throw new Error("每档填写起点金额和加价百分比。");
      return {min:parts[0],rate:parts[1]};
    });
    if (tiers.length>12 || Number(tiers[0].min)!==0 || tiers.some((t,i)=>i>0 && Number(t.min)<=Number(tiers[i-1].min)))
      throw new Error("分段从 0 开始，起点递增，最多 12 档。");
    pricing = {mode,tiers};
  } else {
    if (!decimal(mode==="fixed" ? fixed : markup,mode==="fixed" ? 9 : 4)) throw new Error("请填写有效的加价值。");
    pricing = mode==="fixed" ? {mode,fixed} : {mode,markup};
  }
  return {filters:{minCost,maxCost,system,within,from,until},pages,pricing,enabled,times,autoApprove:form.autoApprove === true};
}
