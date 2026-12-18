import { Alert, Input, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import {
  type WeiboState, type WeiboAction,
} from "@/shared/api/weiboWorkbench.api";
import { Select, MoneyInput, HelpHint } from "@/shared/ui";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { collectionPlan, collectionDefaults, type CollectionForm } from "./CollectionSettings";
import "./CollectionWorkbench.css";

const TOPIC_WANGZHE = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";

type Props = {
  state: WeiboState;
  onSave: (plan: ReturnType<typeof collectionPlan>, markup: string, topics: string) => Promise<void>;
  onSubmit: (action: WeiboAction, payload: Record<string, unknown>) => Promise<void>;
  acting: boolean;
  workerOnline: boolean;
};

function formFromState(state: WeiboState): CollectionForm {
  const plan = state.settings.collectionPlan as ReturnType<typeof collectionPlan> | null;
  if (!plan) {
    const markup = state.settings.markup;
    return { ...collectionDefaults, ...(markup && typeof markup.markup === "string" ? { markup: markup.markup } : {}) };
  }
  return {
    ...collectionDefaults,
    ...plan.filters,
    system: plan.filters.system || "",
    within: plan.filters.within || "all",
    from: plan.filters.from || "",
    until: plan.filters.until || "",
    pages: String(plan.pages),
    mode: plan.pricing.mode,
    markup: "markup" in plan.pricing ? String(plan.pricing.markup) : collectionDefaults.markup,
    fixed: "fixed" in plan.pricing ? String(plan.pricing.fixed) : "",
    tiers: plan.pricing.tiers?.map(t => `${t.min} ${t.rate}`).join("\n") || collectionDefaults.tiers,
    enabled: plan.enabled,
    times: (plan.times || []).join("、"),
  };
}

export function CollectionWorkbench({ state, onSave, onSubmit, acting, workerOnline }: Props) {
  const [form, setForm] = useState<CollectionForm>(() => formFromState(state));
  const [topics, setTopics] = useState(state.settings.topics || "");
  const save = useAsyncAction();

  useEffect(() => { setForm(formFromState(state)); setTopics(state.settings.topics || ""); }, [state]);

  const set = (name: keyof CollectionForm, value: string | boolean) => setForm(f => ({ ...f, [name]: value }));

  async function saveSettings() {
    const next = collectionPlan(form);
    await save.run(async () => onSave(next, form.markup, topics));
  }

  function addTopic() {
    const list = topics.split(/\s+/).filter(Boolean);
    if (!list.includes(TOPIC_WANGZHE)) list.push(TOPIC_WANGZHE);
    setTopics(list.join("\n"));
  }

  function collect(kind: "only" | "batch" | "existing") {
    const plan = collectionPlan(form);
    void onSubmit("collect", {
      pages: plan.pages, filters: plan.filters, markup: state.settings.markup,
      topics, batch: kind === "batch", existing: kind === "existing",
    });
  }

  return <div className="ui-stack weibo-workbench">
    <section className="weibo-workbench__section">
      <div className="weibo-workbench__section-head">
        <strong>采集条件与定价</strong>
        <HelpHint label="采集条件与定价">按折后提货价筛选和定价；限定上架时间时跳过时间不明的商品。</HelpHint>
      </div>
      <div className="form-cols-2">
        <label>最低提货价（元）<MoneyInput value={form.minCost} placeholder="不限" onChange={e => set("minCost", e.target.value)} /></label>
        <label>最高提货价（元）<MoneyInput value={form.maxCost} placeholder="不限" onChange={e => set("maxCost", e.target.value)} /></label>
        <label>系统<Select value={form.system} onChange={v => set("system", v)} options={[
          { value: "", label: "全部系统" }, { value: "iq", label: "苹果 QQ · iq" }, { value: "aq", label: "安卓 QQ · aq" },
          { value: "iv", label: "苹果微信 · iv" }, { value: "av", label: "安卓微信 · av" },
        ]} /></label>
        <label>上架时间（北京）<Select value={form.within} onChange={v => set("within", v)} options={[
          { value: "all", label: "不限" }, { value: "24", label: "近 24 小时" }, { value: "72", label: "近 3 天" },
          { value: "168", label: "近 7 天" }, { value: "custom", label: "自定义时段" },
        ]} /></label>
        {form.within === "custom" && <>
          <label>上架时间从<Input type="datetime-local" value={form.from} onChange={e => set("from", e.target.value)} /></label>
          <label>上架时间至<Input type="datetime-local" value={form.until} onChange={e => set("until", e.target.value)} /></label>
        </>}
        <label>采集页数<Input type="number" min={1} max={10} value={form.pages} onChange={e => set("pages", e.target.value)} /></label>
        <label>微博定价<Select value={form.mode} onChange={v => set("mode", v)} options={[
          { value: "percent", label: "按比例加价" }, { value: "fixed", label: "固定加价" }, { value: "tiers", label: "分段加价" },
        ]} /></label>
        {form.mode === "tiers"
          ? <label className="weibo-workbench__wide">每行填写起点（元）和加价比例（%）<Input.TextArea rows={3} value={form.tiers} onChange={e => set("tiers", e.target.value)} /></label>
          : form.mode === "fixed"
            ? <label>固定加价（元）<MoneyInput value={form.fixed} placeholder="填写金额" onChange={e => set("fixed", e.target.value)} /></label>
            : <label>加价比例（%）<Input value={form.markup} onChange={e => set("markup", e.target.value)} /></label>}
        <label className="weibo-workbench__check"><input type="checkbox" checked={form.enabled} onChange={e => set("enabled", e.target.checked)} /> 每日自动采集</label>
        {form.enabled && <label>每日采集时间（本机）<Input value={form.times} placeholder="09:00、15:00、21:00" onChange={e => set("times", e.target.value)} /></label>}
      </div>
      {form.enabled && <Typography.Paragraph type="secondary">请保持电脑唤醒，浏览器只开一个已登录的号库后台。每天从筛选首页采集，只写入商品列表，不入队、不发布。</Typography.Paragraph>}
      <div className="weibo-workbench__actions">
        <PermissionButton permission="weibo.use" loading={save.pending} onClick={() => void saveSettings()}>保存采集设置</PermissionButton>
        <ErrorBanner error={save.error} />
        {state.settings.collectionReport && <Typography.Text type="secondary">{state.settings.collectionReport}</Typography.Text>}
      </div>
    </section>

    <section className="weibo-workbench__section">
      <div className="weibo-workbench__section-head">
        <strong>目标超话</strong>
        <PermissionButton permission="weibo.use" type="link" onClick={addTopic}>添加王者荣耀交易</PermissionButton>
      </div>
      <Input.TextArea aria-label="目标超话" rows={2} value={topics}
        placeholder="粘贴 https://weibo.com/p/100808… 链接，每行一个"
        onChange={e => setTopics(e.target.value)} />
    </section>

    <section className="weibo-workbench__actions">
      <PermissionButton permission="weibo.use" disabled={acting || !workerOnline} onClick={() => collect("only")}>只采集</PermissionButton>
      <PermissionButton permission="weibo.use" type="primary" disabled={acting || !workerOnline} onClick={() => collect("batch")}>采集并入队</PermissionButton>
      <PermissionButton permission="weibo.use" disabled={acting || !workerOnline} onClick={() => collect("existing")}>已采集入队</PermissionButton>
      {!workerOnline && <Alert type="warning" showIcon message="执行器离线，请先确认 ERP 后端正在运行。" />}
    </section>
    <Typography.Paragraph type="secondary">批量入队按本机学习库生成文案，每件拼成一张图。只进超话队列，不上传、不发布。已入队商品跳过。</Typography.Paragraph>

    <section className="weibo-workbench__section">
      <div className="weibo-workbench__section-head">
        <strong>第三方登录</strong>
        <HelpHint label="第三方登录">仅登录需要跳出浏览器；登录态会保留，之后无需重复登录。</HelpHint>
      </div>
      <Space wrap>
        <PermissionButton permission="weibo.use" onClick={() => void onSubmit("openLogin", { platform: "merchant" })}>登录氪金联盟</PermissionButton>
        <PermissionButton permission="weibo.use" onClick={() => void onSubmit("openLogin", { platform: "weibo" })}>登录微博</PermissionButton>
        <a href="https://kejinlianmeng.com/panel" target="_blank" rel="noopener noreferrer">打开氪金联盟后台 ↗</a>
      </Space>
    </section>
  </div>;
}
