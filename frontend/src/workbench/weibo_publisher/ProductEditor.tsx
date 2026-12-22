import { Input, Space } from "antd";
import { useState } from "react";
import { weiboProductsApi, type WeiboProduct } from "@/shared/api/weiboProducts.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { formatHundredths, hundredths } from "@/shared/lib/money";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";

const labels = {code:"我方编码", peer:"同行名称", peerCode:"同行原编码", privatePrice:"挂售价", price:"微博售价"};
type Key = keyof typeof labels;
const keys = Object.keys(labels) as Key[];

function markup(value: string) {
  return /^\d{1,9}(\.\d{1,2})?$/.test(value.trim()) ? hundredths(value) : null;
}

export function suggestedPrice(cost: string, mode: string, rule: string) {
  const base = markup(cost);
  if (!base) return null;
  let value = markup(rule);
  if (mode === "分段加价") {
    const tiers = rule.split(/[,，]/);
    if (tiers.length > 12) return null;
    let previous = -1n;
    for (const tier of tiers) {
      const pair = tier.trim().split(/[:：]/);
      const start = markup(pair[0]);
      const rate = pair.length === 2 ? markup(pair[1]) : null;
      if (start === null || rate === null || rate > 999999n || start <= previous || (previous < 0n && start !== 0n)) return null;
      if (base >= start) value = rate;
      previous = start;
    }
  }
  if (value === null || (mode !== "固定加价" && value > 999999n)) return null;
  const cents = mode === "固定加价" ? base + value : (base * (10000n + value) + 5000n) / 10000n;
  return cents <= 99999999999n ? formatHundredths(cents) : null;
}

export function ProductEditor({item, close, saved}: {
  item: WeiboProduct; close: () => void; saved: (item: WeiboProduct) => void;
}) {
  const [form, setForm] = useState(() => Object.fromEntries(keys.map(key => [key,item.product?.[key] ?? ""])));
  const [mode,setMode] = useState("比例加价");
  const [rule,setRule] = useState("10");
  const session = useRequestSession(item.goods);
  const action = useAsyncAction();
  const suggested = suggestedPrice(item.capture?.cost ?? "", mode, rule);
  function save() {
    void action.run(async () => {
      const {token,signal} = session.startRead();
      const fields = Object.fromEntries(keys.map(key => [key,form[key].trim() || null]));
      if (!/^[A-Z]{1,10}\d{1,12}$/.test(fields.code ?? "")) throw new Error("我方编码请填写大写字母加数字，例如 YYW002。");
      for (const key of ["privatePrice","price"]) {
        if (fields[key] && !markup(fields[key]!)) throw new Error("售价请填写正金额，最多两位小数。");
      }
      const result = await weiboProductsApi.edit(item,fields,signal);
      if (session.isCurrent(token)) saved(result);
    });
  }
  return <BusinessActionModal open size="compact" title={"编辑商品 · " + item.goods} okText="保存商品"
    onOk={save} onCancel={close} confirmLoading={action.pending}>
    <ErrorBanner error={action.error} />
    <fieldset disabled={action.pending} className="weibo-fields weibo-fields--pair">
      {keys.map(key => <label key={key}>{labels[key]}<Input value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} /></label>)}
    </fieldset>
    <fieldset disabled={action.pending} className="weibo-fields weibo-fields--pair">
      <legend>定价预览</legend>
      <label>加价方式<select value={mode} onChange={e => {setMode(e.target.value); setRule(e.target.value === "分段加价" ? "0:10,1000:8" : "10");}}>
        {["比例加价","固定加价","分段加价"].map(text => <option key={text}>{text}</option>)}</select></label>
      <label>{mode === "分段加价" ? "起点金额:加价百分比（逗号分隔）" : mode === "固定加价" ? "加价金额（元）" : "加价比例（%）"}
        <Input value={rule} onChange={e => setRule(e.target.value)} /></label>
    </fieldset>
    <p>折后提货价 {item.capture?.cost ?? "—"} 元 · 建议售价 {suggested ?? "—"} 元</p>
    <Space wrap>{(["privatePrice","price"] as const).map(key => <PermissionButton key={key} permission="weibo.edit"
      disabled={!suggested || action.pending} onClick={() => setForm({...form,[key]:suggested!})}>填入{labels[key]}</PermissionButton>)}</Space>
  </BusinessActionModal>;
}
