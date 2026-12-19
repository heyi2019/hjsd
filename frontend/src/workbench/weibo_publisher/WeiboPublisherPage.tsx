import { Alert, Spin, Tabs, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolPageHeader } from "@/shared/ui/ToolPageHeader";
import { weiboWorkbenchApi, type WeiboState, type WeiboAction } from "@/shared/api/weiboWorkbench.api";
import { SharedProducts } from "./SharedProducts";
import { collectionPlan } from "./CollectionSettings";
import { PublisherActivity } from "./PublisherActivity";
import { CommandStatus } from "./CommandStatus";
import { CollectionWorkbench } from "./CollectionWorkbench";
import { LoginPanel } from "./LoginPanel";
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
  if (mobile) return <Navigate to="/workbench" replace />;
  if (!permissionsReady) return <Spin />;
  return can("weibo.use")
    ? <Publisher key={dataOwnerKey} />
    : <Navigate to="/workbench" replace />;
}

function Publisher() {
  const { can } = useSession();
  const [state, setState] = useState<WeiboState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("capture");
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [notice, setNotice] = useState("");
  const [commandKey, setCommandKey] = useState(0);
  const [loginOpen, setLoginOpen] = useState(false);
  const [workerOnline, setWorkerOnline] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setState(await weiboWorkbenchApi.load()); }
    catch (err) { setError(err instanceof Error ? err.message : "加载失败"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const check = () => void weiboWorkbenchApi.worker().then(w => setWorkerOnline(w.status === "RUNNING")).catch(() => setWorkerOnline(false));
    check();
    const timer = window.setInterval(check, 3000);
    return () => window.clearInterval(timer);
  }, []);

  // 保存整份状态（发布频率等），带 revision 乐观锁。
  async function saveSettings(interval: string, daily: string) {
    if (!state) return;
    if (!/^[1-9]\d{0,4}$/.test(interval) || Number(interval) > 86400) throw new Error("发布间隔请填 1 至 86400 秒的整数。");
    if (!/^[1-9]\d{0,3}$/.test(daily)) throw new Error("每日上限请填 1 至 9999 的整数。");
    const saved = await weiboWorkbenchApi.save({ ...state,
      settings: { ...state.settings, interval, daily } });
    setState(saved);
  }

  // 保存采集计划与定价规则到 state（执行器下次采集时读取）。
  async function saveCollection(plan: ReturnType<typeof collectionPlan>, markup: string, topics: string) {
    if (!state) return;
    const saved = await weiboWorkbenchApi.save({ ...state,
      settings: { ...state.settings, collectionPlan: plan, topics,
        markup: { ...plan.pricing, markup } } });
    setState(saved);
    setNotice("采集设置已保存，本机执行器下次运行时生效。");
  }

  // 下发命令给本机执行器（采集、发布等物理动作）。
  async function submit(action: WeiboAction, payload: Record<string, unknown>) {
    setActing(true); setNotice("");
    try {
      const command = await weiboWorkbenchApi.submit(action, payload);
      setNotice(action === "openLogin"
        ? "已打开登录页面，请在弹出的浏览器窗口完成登录；登录态会保留，之后无需重复登录。"
        : `已下发任务（编号 ${command.id}），本机执行器将自动领取执行。`);
      setCommandKey(n => n + 1);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "下发失败");
    } finally { setActing(false); }
  }

  if (loading && !state) return <Spin />;

  return <section className="ui-stack weibo-publisher" aria-label="微博铺货">
    <div className="weibo-publisher__bar">
      <ToolPageHeader title="微博铺货" parent="/workbench" parentLabel="工作台" />
      <Typography.Text type="secondary">授权账号共享商品，变价已读按账号记录。采集与发布由后端托管的本机执行器自动完成。</Typography.Text>
      {can("artwork.use") && <Link to="/workbench/artwork/describe/samples" target="_blank" rel="noopener noreferrer">打开 AI 描述学习库 ↗</Link>}
    </div>
    {error && <Alert type="error" showIcon message={error} action={<PermissionButton permission="weibo.use" onClick={() => void load()}>重试</PermissionButton>} />}
    {notice && <Alert type="info" showIcon closable message={notice} onClose={() => setNotice("")} />}
    <Tabs activeKey={section} items={sections} onChange={key => setSection(key as Section)} />
    {section === "capture" && state && <>
      <CollectionWorkbench state={state} onSave={saveCollection} onSubmit={submit}
        onOpenLogin={() => setLoginOpen(true)}
        acting={acting} workerOnline={workerOnline} />
      <PermissionButton permission="weibo.use" loading={acting} onClick={() => void submit("syncPrice", { pages: 1 })}>同步价格和状态</PermissionButton>
      <CommandStatus refreshKey={commandKey} />
    </>}
    {section === "products" && <SharedProducts />}
    {["queue", "records", "settings"].includes(section) && state && <PublisherActivity
      section={section as "queue" | "records" | "settings"}
      jobs={state.jobs}
      interval={state.settings.interval}
      daily={state.settings.daily}
      onSaveSettings={saveSettings}
      onRefresh={() => void load()}
      refreshPending={loading}
      error={error}
    />}
    {!state && <Alert type="warning" showIcon message="工作台状态尚未加载，请重试。" />}
    <LoginPanel open={loginOpen} close={() => setLoginOpen(false)}
      onLoggedIn={() => { setCommandKey(k => k + 1); setLoginOpen(false); }} />
  </section>;
}
