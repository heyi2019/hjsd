// 商品作业区：采集结果 → 配图/拼图 → 文案 → 入队，全部在 ERP 内完成。
// 采集记录与配图来自 state（captures / assets），作业动作走命令 API（ERP 后端在 storage 上下文执行）。
import { Input, Space, Typography } from "antd";
import { useMemo, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { DataTable } from "@/shared/ui/DataTable";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { StatusTag } from "@/shared/ui/StatusTag";
import { weiboWorkbenchApi, type WeiboState, type WeiboCapture, type WeiboAction } from "@/shared/api/weiboWorkbench.api";
import "./WorkbenchOperations.css";

type Props = {
  state: WeiboState;
  onSubmit: (action: WeiboAction, payload: Record<string, unknown>) => Promise<void>;
  acting: boolean;
};

const TOPIC_WANGZHE = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";

// 提交命令后轮询至终态，取回 result；失败抛错。
async function waitResult(id: number, label: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 60; i++) {
    const done = (await weiboWorkbenchApi.commands(undefined, id)).find(c => c.id === id);
    if (done && ["SUCCEEDED", "FAILED"].includes(done.status)) {
      if (done.status === "FAILED") throw new Error(done.error || `${label}失败。`);
      return done.result || {};
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`${label}超时，请查看最近任务。`);
}

function imagesFor(state: WeiboState, goods: string): string[] {
  return state.assets.find(a => a.storageKey === `shots:${goods}`)?.images
    ?? state.assets.find(a => a.storageKey === `productImages:${goods}`)?.images ?? [];
}

export function WorkbenchOperations({ state, onSubmit, acting }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [price, setPrice] = useState("");
  const [facts, setFacts] = useState("");
  const [copy, setCopy] = useState("");
  const [topics, setTopics] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [collage, setCollage] = useState("");
  const copyAction = useAsyncAction();
  const collageAction = useAsyncAction();
  const enqueueAction = useAsyncAction();

  const copySession = useRequestSession(JSON.stringify([selected, code, price, facts]));
  const collageSession = useRequestSession(chosen);
  const captures = state.captures;
  const current = useMemo(() => captures.find(c => c.goods === selected) || null, [captures, selected]);

  const pick = (c: WeiboCapture) => {
    setSelected(c.goods);
    setPrice(String(c.payload?.price ?? ""));
    setFacts(String(c.payload?.facts ?? ""));
    setCode(String(c.payload?.code ?? ""));
    setCopy(String(c.payload?.copy ?? ""));
    setCollage("");
    setChosen(imagesFor(state, c.goods));
  };

  const genCopy = () => void copyAction.run(async () => {
    if (!current) return;
    const token = copySession.start();
    const cmd = await weiboWorkbenchApi.submit("generateCopy", { code, price, facts, long: false });
    const result = await waitResult(cmd.id, "生成文案");
    if (!copySession.isCurrent(token)) return;
    setCopy(String(result.copy ?? ""));
    return result;
  });

  const makeCollage = () => void collageAction.run(async () => {
    if (!chosen.length) throw new Error("请先选择配图。");
    const token = collageSession.start();
    const cmd = await weiboWorkbenchApi.submit("collage", { items: chosen.map(src => ({ src })) });
    const result = await waitResult(cmd.id, "拼图");
    if (!collageSession.isCurrent(token)) return;
    setCollage(String(result.image ?? ""));
    return result;
  });

  const enqueue = () => void enqueueAction.run(async () => {
    if (!current) return;
    const urls = topics.split(/\s+/).map(t => t.trim()).filter(Boolean);
    if (!urls.length) throw new Error("请填写目标超话链接。");
    if (!chosen.length || chosen.length > 20) throw new Error("请选择 1 至 20 张配图。");
    const draft = { code: code.toUpperCase(), goods: current.goods, price, facts, copy, sync: false };
    return onSubmit("enqueue", { draft, urls, images: collage ? [collage] : chosen });
  });

  const toggleImage = (src: string) => { setCollage(""); setChosen(list => list.includes(src) ? list.filter(s => s !== src) : [...list, src]); };

  return <div className="weibo-ops">
    <ListPanelCard className="ui-list-card--actions" title="采集结果" titleExtra={<span className="weibo-count">共 {captures.length} 件</span>} createAction={<Space wrap>
      <PermissionButton permission="weibo.use" disabled={acting} onClick={() => void onSubmit("syncPrice", { pages: 1 })}>同步价格和状态</PermissionButton>
      <PermissionButton permission="weibo.use" disabled={acting} onClick={() => void onSubmit("collect", { pages: 1 })}>重新采集</PermissionButton>
    </Space>}>
      <DataTable ariaLabel="采集结果" rowKey="goods" loading={false}
        columns={[
          { title: "商品编号", dataIndex: "goods", key: "goods" },
          { title: "售价", dataIndex: "price", key: "price", render: (_: unknown, c: WeiboCapture) => String(c.payload?.price ?? "—") },
          { title: "配图", dataIndex: "count", key: "count", render: (_: unknown, c: WeiboCapture) => Number(c.payload?.count ?? 0) },
          { title: "状态", dataIndex: "error", key: "status", render: (_: unknown, c: WeiboCapture) =>
            c.payload?.error ? <StatusTag status="error" label={String(c.payload.error)} /> : <StatusTag status="success" label="已采集" /> },
          { title: "操作", key: "op", render: (_: unknown, c: WeiboCapture) =>
            <PermissionButton permission="weibo.use" size="small" onClick={() => pick(c)}>作业</PermissionButton> },
        ]}
        rows={captures} emptyText="暂无采集结果，请先点「只采集」。" />
    </ListPanelCard>

    {current && <section className="weibo-ops__editor">
      <div className="weibo-ops__head"><strong>作业：{current.goods}</strong></div>
      <ErrorBanner error={copyAction.error || collageAction.error || enqueueAction.error} />
      <div className="weibo-fields weibo-fields--pair">
        <label className="weibo-ops__field"><span>我方编号</span><Input value={code} onChange={e => setCode(e.target.value)} placeholder="YYW001" /></label>
        <label className="weibo-ops__field"><span>发布售价</span><Input value={price} onChange={e => setPrice(e.target.value)} placeholder="0.00" /></label>
        <label className="weibo-ops__field weibo-ops__wide"><span>公开资料</span><Input.TextArea value={facts} onChange={e => setFacts(e.target.value)} rows={3} /></label>
        <label className="weibo-ops__field weibo-ops__wide"><span>目标超话（每行一个）</span>
          <Input.TextArea value={topics} onChange={e => setTopics(e.target.value)} rows={2} placeholder={TOPIC_WANGZHE} /></label>
        <PermissionButton permission="weibo.use" type="link" onClick={() => setTopics(t => t ? `${t}\n${TOPIC_WANGZHE}` : TOPIC_WANGZHE)}>添加王者荣耀交易</PermissionButton>
      </div>

      <div className="weibo-ops__section">
        <div className="weibo-ops__head"><strong>配图</strong><Typography.Text type="secondary">点击图片切换选中，选 1–20 张</Typography.Text></div>
        <div className="weibo-ops__thumbs">
          {imagesFor(state, current.goods).map((src, i) => (
            <button key={i} type="button" className={`weibo-ops__thumb ${chosen.includes(src) ? "is-on" : ""}`}
              onClick={() => toggleImage(src)} aria-label={`配图 ${i + 1}`}>
              <img src={src} alt={`配图 ${i + 1}`} />
            </button>
          ))}
        </div>
        <Space wrap>
          <PermissionButton permission="weibo.use" onClick={makeCollage} loading={collageAction.pending} disabled={!chosen.length}>拼成一张图</PermissionButton>
          {collage && <img className="weibo-ops__collage" src={collage.startsWith("data:") ? collage : `data:image/png;base64,${collage}`} alt="拼图预览" />}
        </Space>
      </div>

      <div className="weibo-ops__section">
        <div className="weibo-ops__head"><strong>文案</strong></div>
        <Input.TextArea value={copy} onChange={e => setCopy(e.target.value)} rows={4} placeholder="生成后可编辑" />
        <Space wrap>
          <PermissionButton permission="weibo.use" onClick={genCopy} loading={copyAction.pending}>生成文案</PermissionButton>
          <PermissionButton permission="weibo.use" type="primary" onClick={enqueue} loading={enqueueAction.pending}
            disabled={acting || !copy || !chosen.length}>加入队列</PermissionButton>
        </Space>
      </div>
    </section>}
  </div>;
}
