import { StringDateField } from "@/shared/ui/DateField";
import { Checkbox, Input, Typography } from "antd";
import { useEffect, useState } from "react";
import {
  weiboWorkbenchApi, type WeiboCommand, type WeiboState, type WeiboAction,
} from "@/shared/api/weiboWorkbench.api";
import { HelpHint, Select, MoneyInput } from "@/shared/ui";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { PermissionButton, PermissionGate } from "@/shared/ui/PermissionButton";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { collectionPlan, collectionDefaults, type CollectionForm } from "./collection/collectionPlan";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { localChrome, recollectGroup } from "./collection/chromeReader";
import { ChromeCollection } from "./collection/ChromeCollection";
import { LoginPanel } from "./login/LoginPanel";
import { CommandStatus, type ReviewFilter } from "./CommandStatus";
import { WorkbenchOperations } from "./WorkbenchOperations";
import "./CollectionWorkbench.css";

const TOPIC_WANGZHE = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";

type Props = {
  commandKey: number;
  reload: () => Promise<void>;
  loading: boolean;
  state: WeiboState;
  onSave: (plan: ReturnType<typeof collectionPlan>, markup: string, topics: string) => Promise<void>;
  onSubmit: (action: WeiboAction, payload: Record<string, unknown>) => Promise<void>;
  acting: boolean;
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
    autoApprove: plan.autoApprove === true,
    times: (plan.times || []).join("、"),
  };
}

export function CollectionWorkbench({ commandKey, state, onSave, onSubmit, acting, reload, loading }: Props) {
  const [filter, setFilter] = useState<ReviewFilter | null>(null);
  const [form, setForm] = useState<CollectionForm>(() => formFromState(state));
  const [topics, setTopics] = useState(state.settings.topics || "");
  const save = useAsyncAction();
  const check = useAsyncAction();
  const [task, setTask] = useState<WeiboCommand>();
  const [target, setTarget] = useState<ReviewFilter>();
  const checking = check.pending || task?.status === "QUEUED" || task?.status === "RUNNING";
  const automatic = state.settings.collectionPlan?.autoApprove === true && form.autoApprove === true;
  const [chromeBusy, setChromeBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const session = useRequestSession("group-review");
  const missing = useAsyncAction();
  const missingSession = useRequestSession(state.revision + JSON.stringify(filter));
  const [inspecting, setInspecting] = useState("");
  const checkMissing = (goods: string) => {
    if (checking || missing.isPending()) return;
    const token = missingSession.start();
    setInspecting(goods);
    void missing.run(async () => {
      const result = await weiboWorkbenchApi.submit("recheck", { revision: state.revision, missingGoods: goods });
      if (!missingSession.isCurrent(token)) return;
      const groups = result.result?.reviewGroups;
      const group = Array.isArray(groups) && groups.find(item => item.goods?.length === 1 && item.goods[0] === goods);
      if (!group) throw new Error("未获取到缺图记录，请刷新后核对。");
      setTask(result);
      setFilter({ task: result.id, label: group.label, goods: [goods] });
    });
  };
  const recheck = (preserveBatch: boolean, fresh = false) => {
    if (!filter || checking || check.isPending() || (fresh && (!localChrome() || chromeBusy))) return;
    const { token, signal } = session.startRead();
    setTarget(filter);
    setTask(undefined);
    setProgress("");
    void check.run(async () => {
      try {
        const updated = fresh ? await recollectGroup(state, filter, Number(form.pages), signal,
          text => { if (session.isCurrent(token)) setProgress(text); }) : undefined;
        if (!session.isCurrent(token) || (updated && !updated.refreshed.length)) return;
        const created = await weiboWorkbenchApi.submit("recheck", {
          task: filter.task, label: filter.label, revision: updated?.revision ?? state.revision,
          autoApprove: automatic && !preserveBatch, ...(updated && { refreshed: updated.refreshed }),
        });
        if (session.isCurrent(token)) setTask(created);
      } catch (error) {
        if (session.isCurrent(token)) {
          setProgress(fresh ? "重采或复检中断，已保存的商品可在采集结果中核对。" : "");
          throw error;
        }
      } finally {
        if (fresh && session.isCurrent(token)) await reload();
      }
    });
  };
  const sameGroup = filter && target?.task === filter.task && target.label === filter.label;
  const feedback = sameGroup && [progress, check.error?.message || task?.error || task?.result?.message].filter(Boolean).join(" ");

  const settingsKey = JSON.stringify(state.settings);
  useEffect(() => { setForm(formFromState(state)); setTopics(state.settings.topics || ""); }, [settingsKey]);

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

  function collect() {
    const plan = collectionPlan(form);
    void onSubmit("collect", {
      pages: plan.pages, filters: plan.filters, markup: plan.pricing,
      batch: false, existing: false,
    });
  }

  return <div className="ui-stack weibo-workbench">
    {localChrome() &&
      <ChromeCollection onBusy={setChromeBusy} form={form} revision={state.revision} reload={reload} disabled={acting || loading || checking} />}
    <PermissionGate permission="weibo.settings">
      <ListPanelCard title="第三方登录" help="首次使用或登录过期时，在助手窗口完成氪金联盟验证或微博扫码。">
        <LoginPanel />
      </ListPanelCard>
    </PermissionGate>
    <ListPanelCard title="采集条件与定价" help="按折后提货价筛选和定价。限定上架时间时跳过时间不明的商品。">
      <div className="weibo-fields">
        <label>最低提货价<MoneyInput value={form.minCost} placeholder="不限" onChange={e => set("minCost", e.target.value)} /></label>
        <label>最高提货价<MoneyInput value={form.maxCost} placeholder="不限" onChange={e => set("maxCost", e.target.value)} /></label>
        <label>系统<Select value={form.system} onChange={v => set("system", v)} options={[
          { value: "", label: "全部系统" }, { value: "iq", label: "苹果 QQ · iq" }, { value: "aq", label: "安卓 QQ · aq" },
          { value: "iv", label: "苹果微信 · iv" }, { value: "av", label: "安卓微信 · av" },
        ]} /></label>
        <label>上架时间（北京）<Select value={form.within} onChange={v => set("within", v)} options={[
          { value: "all", label: "不限" }, { value: "24", label: "近 24 小时" }, { value: "72", label: "近 3 天" },
          { value: "168", label: "近 7 天" }, { value: "custom", label: "自定义时段" },
        ]} /></label>
        {form.within === "custom" && <>
          <label>上架时间从<StringDateField withTime value={form.from} onChange={value => set("from", value)} /></label>
          <label>上架时间至<StringDateField withTime value={form.until} onChange={value => set("until", value)} /></label>
        </>}
        <label>采集页数<Input type="number" min={1} max={10} value={form.pages} onChange={e => set("pages", e.target.value)} /></label>
        <label>微博定价<Select value={form.mode} onChange={v => set("mode", v)} options={[
          { value: "percent", label: "按比例加价" }, { value: "fixed", label: "固定加价" }, { value: "tiers", label: "分段加价" },
        ]} /></label>
        {form.mode === "tiers"
          ? <label className="weibo-workbench__wide">分段加价<Input.TextArea placeholder="每行填写起点（元）和加价比例（%）" rows={3} value={form.tiers} onChange={e => set("tiers", e.target.value)} /></label>
          : form.mode === "fixed"
            ? <label>固定加价<MoneyInput value={form.fixed} placeholder="填写金额" onChange={e => set("fixed", e.target.value)} /></label>
            : <label>加价比例（%）<Input value={form.markup} onChange={e => set("markup", e.target.value)} /></label>}
        <div className="weibo-workbench__check"><Checkbox checked={form.enabled} onChange={e => set("enabled", e.target.checked)}>每日自动采集</Checkbox></div>
        <div className="weibo-workbench__check">
          <HelpHint label="自动通过审核规则" text={<Checkbox checked={!!form.autoApprove} onChange={e => set("autoApprove", e.target.checked)}>自动通过审核</Checkbox>}>定时采集完成后自动核对在售状态、价格、文案和配图，保存通过的审核结果。打开批量预览时也会检查未修改的待审核商品。入队仍需单独确认。</HelpHint>
        </div>
        {form.enabled && <label>采集时间（北京）<Input value={form.times} placeholder="09:00、15:00、21:00" onChange={e => set("times", e.target.value)} /></label>}
      </div>
      {form.enabled && <Typography.Paragraph type="secondary">请保持微博助手运行并登录氪金联盟，离线时不会补采。每天从筛选首页采集，{form.autoApprove ? "自动保存符合条件的审核结果" : "只写入商品列表"}，不入队、不发布。</Typography.Paragraph>}
      <div className="weibo-workbench__topics">
        <label htmlFor="weibo-target-topics">目标超话</label>
        <Input.TextArea id="weibo-target-topics" aria-label="目标超话" rows={2} value={topics}
          placeholder="粘贴 https://weibo.com/p/100808… 链接，每行一个"
          onChange={e => setTopics(e.target.value)} />
        <PermissionButton permission="weibo.settings" type="link" onClick={addTopic}>添加王者荣耀交易</PermissionButton>
      </div>
      <ErrorBanner error={save.error} />
      {state.settings.collectionReport && <Typography.Text type="secondary">{state.settings.collectionReport}</Typography.Text>}
      <div className="weibo-workbench__actions">
        <PermissionButton permission="weibo.settings" loading={save.pending} onClick={() => void saveSettings()}>保存采集设置</PermissionButton>
        <div className="weibo-workbench__buttons">
          <Typography.Text type="secondary">批量入队请先在采集结果中预览并保存审核。</Typography.Text>
          <PermissionButton permission="weibo.collect" type="primary" disabled={acting} onClick={collect}>只采集</PermissionButton>
        </div>
      </div>
    </ListPanelCard>
    {!filter && <ErrorBanner error={missing.error} />}
    <WorkbenchOperations checkMissing={checkMissing} inspecting={missing.pending ? inspecting : ""} chromeBusy={chromeBusy || loading} recheck={recheck} checking={checking} automatic={automatic}
      feedback={typeof feedback === "string" ? feedback : ""} checkFailed={!!(check.error || task?.error)}
      filter={filter} clearFilter={() => setFilter(null)} key={state.revision} state={state} form={form} defaultTopics={topics} onSubmit={onSubmit} acting={acting} />
    <CommandStatus recheckId={task?.id} onRecheck={setTask} onComplete={reload} refreshKey={commandKey} onFilter={setFilter} />
  </div>;
}
