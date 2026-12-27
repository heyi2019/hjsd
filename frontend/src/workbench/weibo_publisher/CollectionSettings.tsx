import { StringDateField } from "@/shared/ui/DateField";
import { HelpHint } from "@/shared/ui/HelpHint";
import { Input } from "antd";
import { useEffect, useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useSession } from "@/shared/state/session";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import type { WeiboSettings } from "@/shared/api/weiboWorkbench.api";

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
type Plan = ReturnType<typeof collectionPlan> & {id?:string;next?:number};

type Props = {
  settings: WeiboSettings;
  onSave: (plan: Plan, markup: string) => Promise<void>;
  close: () => void;
};

export function CollectionSettings({settings,onSave,close}:Props) {
  const {dataOwnerKey} = useSession();
  const key = "weibo.collection.draft."+dataOwnerKey;
  const [form,setForm] = useState<CollectionForm>(() => {
    try {return {...collectionDefaults,...JSON.parse(localStorage.getItem(key) || "{}")};} catch {return collectionDefaults;}
  });
  const action = useAsyncAction();
  useEffect(()=>{
    const plan = settings.collectionPlan as Plan | null;
    if (!localStorage.getItem(key)) {
      if (plan) setForm({...collectionDefaults,...plan.filters,pages:String(plan.pages),...plan.pricing,
        tiers:plan.pricing.tiers?.map(t=>t.min+" "+t.rate).join("\n") || collectionDefaults.tiers,
        autoApprove:plan.autoApprove === true,enabled:plan.enabled,times:(plan.times || []).join("、")});
      else if (settings.markup && typeof settings.markup.markup === "string") setForm({...collectionDefaults,markup:settings.markup.markup});
    }
  },[key,settings.collectionPlan,settings.markup]);
  const plan = settings.collectionPlan as Plan | null;
  const status = [plan?.enabled ? "每日采集 "+plan.times.join("、") : "自动采集已关闭",
    settings.collectionReport].filter(Boolean).join(" · ");
  function input(name:Exclude<keyof CollectionForm,"enabled"|"autoApprove">,label:string,type="text") {
    return <label>{label}<Input type={type} value={form[name]} onChange={e=>setForm({...form,[name]:e.target.value})}/></label>;
  }
  function select(name:"system"|"within"|"mode",label:string,options:string[][]) {
    return <label>{label}<select value={form[name]} onChange={e=>setForm({...form,[name]:e.target.value})}>
      {options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>;
  }
  function save() {
    void action.run(async()=>{
      const next = collectionPlan(form);
      await onSave(next, form.markup);
      localStorage.removeItem(key);
      close();
    });
  }
  return <BusinessActionModal open size="compact" title={<><HelpHint label="氪金联盟采集设置" text="氪金联盟采集设置">保存后由 ERP 后端按设置采集。</HelpHint></>} onCancel={close} onOk={save}
    okText={form.enabled ? "保存并开启每日采集" : "保存并关闭自动采集"}
    confirmLoading={action.pending}>
    <ErrorBanner error={action.error}/>
    {status && <p>{status}</p>}
    <fieldset className="weibo-fields weibo-fields--pair" disabled={action.pending}>
      <legend>采集范围</legend>
      {input("minCost","最低折后提货价（元）")}{input("maxCost","最高折后提货价（元）")}
      {select("system","系统",[["","全部"],["iq","苹果 QQ"],["aq","安卓 QQ"],["iv","苹果微信"],["av","安卓微信"]])}
      {select("within","上架时间（北京）",[["all","不限"],["24","近 24 小时"],["72","近 3 天"],["168","近 7 天"],["custom","自定义"]])}
      {form.within==="custom" && <>
        <label>开始<StringDateField withTime disabled={action.pending} value={form.from} onChange={value => setForm({ ...form, from: value })} /></label>
        <label>结束<StringDateField withTime disabled={action.pending} value={form.until} onChange={value => setForm({ ...form, until: value })} /></label>
      </>}
      {input("pages","页数（1 至 10）","number")}
      {select("mode","微博定价",[["percent","比例加价"],["fixed","固定加价"],["tiers","分段加价"]])}
      {form.mode==="tiers" ? <label>每行填写起点金额和加价百分比<Input.TextArea value={form.tiers}
        onChange={e=>setForm({...form,tiers:e.target.value})}/></label> : form.mode==="fixed" ? input("fixed","固定加价（元）") : input("markup","加价比例（%）")}
      <label><span><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> 每日自动采集</span></label>
      {form.enabled && input("times","每日时刻（北京时间，如 09:00、15:00）")}
    </fieldset>
    {form.enabled && <p>请保持 ERP 服务运行并登录氪金联盟。</p>}
  </BusinessActionModal>;
}
