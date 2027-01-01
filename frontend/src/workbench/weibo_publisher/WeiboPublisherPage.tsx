import { DetailLoading } from "@/shared/ui/PageLoading";
import { H5WeiboPublisherNotice } from "@h5/workbench/weibo_publisher/H5WeiboPublisherNotice";
import { Alert, Tabs } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolPageHeader } from "@/shared/ui/ToolPageHeader";
import { weiboWorkbenchApi, type WeiboState, type WeiboAction } from "@/shared/api/weiboWorkbench.api";
import { SharedProducts } from "./products/SharedProducts";
import { AssistantStatus } from "./login/AssistantStatus";
import { localChrome } from "./collection/chromeReader";
import { collectionPlan } from "./collection/collectionPlan";
import { PublisherActivity } from "./PublisherActivity";
import { CollectionWorkbench } from "./CollectionWorkbench";
import "./WeiboPublisherPage.css";

const sections = [
  { key: "capture", label: "商品采集" }, { key: "products", label: "商品管理" },
  { key: "queue", label: "发布队列" }, { key: "records", label: "发布记录" },
  { key: "settings", label: "发布设置" },
];
type Section = typeof sections[number]["key"];

export function WeiboPublisherPage() {
  const { permissionsReady, can, dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  if (!permissionsReady) return <DetailLoading message="正在读取权限…" />;
  return can("weibo.use")
    ? mobile ? <H5WeiboPublisherNotice /> : <Publisher key={dataOwnerKey} />
    : <Navigate to="/workbench" replace />;
}

function Publisher() {
  const { can } = useSession();
  const [state, setState] = useState<WeiboState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("capture");
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const submitting = useRef(false);
  const [notice, setNotice] = useState("");
  const [commandKey, setCommandKey] = useState(0);


  const stateRead = useLatestRequest();
  const load = useCallback(async () => {
    const { token, signal } = stateRead.startRead();
    setLoading(true); setError(null);
    try {
      const next = await weiboWorkbenchApi.load(signal);
      if (stateRead.isCurrent(token)) setState(next);
    } catch (err) {
      if (stateRead.isCurrent(token)) setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      if (stateRead.isCurrent(token)) setLoading(false);
    }
  }, [stateRead]);

  function applySavedState(saved: WeiboState) {
    stateRead.invalidate();
    setLoading(false);
    setError(null);
    setState(saved);
  }

  useEffect(() => { void load(); }, [load]);

  const settingsWrite = useLatestRequest();
  async function persist(snapshot: WeiboState, settings: WeiboState["settings"]) {
    const token = settingsWrite.start();
    const saved = await weiboWorkbenchApi.saveSettings({ revision: snapshot.revision, settings });
    if (!settingsWrite.isCurrent(token)) return false;
    applySavedState({ ...snapshot, settings, revision: saved.revision });
    return true;
  }

  async function saveSettings(interval: string, daily: string) {
    if (!state) return;
    if (!/^[1-9]\d{0,4}$/.test(interval) || Number(interval) > 86400) throw new Error("发布间隔请填 1 至 86400 秒的整数。");
    if (!/^[1-9]\d{0,3}$/.test(daily)) throw new Error("每日上限请填 1 至 9999 的整数。");
    await persist(state, { ...state.settings, interval, daily });
  }

  // 保存采集计划与定价规则到 state（下次采集时读取）。
  async function saveCollection(plan: ReturnType<typeof collectionPlan>, markup: string, topics: string) {
    if (!state) return;
    if (!await persist(state, { ...state.settings, collectionPlan: plan, topics,
      markup: { ...plan.pricing, markup } })) return;
    setNotice("采集设置已保存，下次采集时生效。");
  }

  // ERP 派发任务给助手，同一页面提交期间阻止重复点击。
  async function submit(action: WeiboAction, payload: Record<string, unknown>) {
    if (submitting.current) return;
    submitting.current = true;
    setActing(true); setNotice("");
    try {
      const command = await weiboWorkbenchApi.submit(action, payload);
      setNotice(`已提交任务（编号 ${command.id}），可在最近任务查看进度。`);
      setCommandKey(n => n + 1);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "下发失败");
    } finally { submitting.current = false; setActing(false); }
  }

  const tabs = sections.filter(item => item.key === "settings" ? can("weibo.settings")
    : item.key === "capture" ? ["weibo.collect", "weibo.edit", "weibo.publish", "weibo.settings"].some(code => can(code)) : true);
  const active = tabs.some(tab => tab.key === section) ? section : tabs[0].key;

  return <section className="ui-stack weibo-publisher" aria-label="微博铺货">
    <div className="weibo-publisher__bar">
      <ToolPageHeader title="微博铺货" parent="/workbench" parentLabel="工作台" />
      {!localChrome() && <AssistantStatus />}
      {can("artwork.use") && <Link to="/workbench/artwork/describe/samples" target="_blank" rel="noopener noreferrer">打开 AI 描述学习库 ↗</Link>}
    </div>
    {error && <Alert type="error" showIcon message={error} action={<PermissionButton permission="weibo.use" onClick={() => void load()}>重试</PermissionButton>} />}
    {notice && <Alert type="info" showIcon closable message={notice} onClose={() => setNotice("")} />}
    <Tabs activeKey={active} items={tabs} onChange={key => setSection(key as Section)} />
    {active === "capture" && state && <>
      <CollectionWorkbench commandKey={commandKey} reload={load} loading={loading} state={state} onSave={saveCollection} onSubmit={submit}
        acting={acting} />
    </>}
    {active === "products" && <SharedProducts />}
    {["queue", "records", "settings"].includes(active) && state && <PublisherActivity
      section={active as "queue" | "records" | "settings"}
      revision={state.revision}
      jobs={state.jobs}
      interval={state.settings.interval}
      daily={state.settings.daily}
      onSaveSettings={saveSettings}
      onRefresh={() => void load()}
      refreshPending={loading}
      error={error}
    />}
    {active !== "products" && loading && !state && <DetailLoading message="正在加载微博铺货…" />}
    {active !== "products" && !state && !loading && !error && <Alert type="warning" showIcon message="工作台状态尚未加载，请重试。" />}
  </section>;
}
