import { ConfirmButton } from "@/shared/ui/ConfirmButton";
import { HelpHint } from "@/shared/ui/HelpHint";
// 单件预览只读采集快照。AI 描述与入队分别由用户发起。
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { collage as compose } from "../../../../desktop/workbench/weibo_publisher/collage.js";
import { localChrome } from "./collection/chromeReader";
import type { ReviewFilter } from "./CommandStatus";
import type { CollectionForm } from "./collection/collectionPlan";
import { assistedCopy, checkEditedCopy, listingCopy, previewCode, previewFacts, previewPricing } from "./review/listingPreview";
import { Alert, Input, Space, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { StatusTag } from "@/shared/ui/StatusTag";
import { weiboWorkbenchApi, type WeiboState, type WeiboCapture, type WeiboAction } from "@/shared/api/weiboWorkbench.api";
import { autoApproveDrafts, BatchReview, reviewDrafts } from "./review/BatchReview";
import { WeiboPostPreview } from "./review/WeiboPostPreview";
import "./WorkbenchOperations.css";

type Props = {
  checkMissing: (goods: string) => void;
  inspecting: string;
  chromeBusy: boolean;
  recheck: (preserveBatch: boolean, fresh?: boolean) => void;
  checking: boolean;
  automatic: boolean;
  feedback: string;
  checkFailed: boolean;
  filter: ReviewFilter | null;
  clearFilter: () => void;
  state: WeiboState;
  form: CollectionForm;
  defaultTopics: string;
  onSubmit: (action: WeiboAction, payload: Record<string, unknown>) => Promise<void>;
  acting: boolean;
};

const TOPIC_WANGZHE = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";

function scrollToPreview(node: HTMLElement | null) { node?.scrollIntoView?.({ block: "start" }); }

function imagesFor(state: WeiboState, goods: string): string[] {
  return state.assets.find(a => a.storageKey === `shots:${goods}`)?.images
    ?? state.assets.find(a => a.storageKey === `productImages:${goods}`)?.images ?? [];
}

export function WorkbenchOperations({ checkMissing, inspecting, chromeBusy, recheck, checking, automatic, feedback, checkFailed, filter, clearFilter, state, form, defaultTopics, onSubmit, acting }: Props) {
  const pricing = previewPricing(form);
  const [batch, setBatch] = useState<ReturnType<typeof reviewDrafts>>([]);
  const [reviewing, setReviewing] = useState(false);
  const [batchVersion, setBatchVersion] = useState(0);
  const withImages = new Set(state.assets.filter(a => (a.deferred || a.images.length) && /^(shots|productImages):/.test(a.storageKey))
    .map(a => a.storageKey.split(":")[1]));
  const missingImages = (row: WeiboCapture) => row.payload.warehouse === true && !withImages.has(row.goods);
  const count = state.captures.filter(c => withImages.has(c.goods)).length;
  const opening = useAsyncAction();
  const reviewSession = useRequestSession(state.revision);
  const startReview = () => void opening.run(async () => {
    const token = reviewSession.start();
    const pending = state.captures.filter(c => withImages.has(c.goods)).map(c => c.goods);
    const [saved, assets] = await Promise.all([
      weiboWorkbenchApi.reviews(),
      pending.length && state.assets.some(a => a.deferred)
        ? weiboWorkbenchApi.assets(state.revision, pending) : state.assets,
    ]);
    if (!reviewSession.isCurrent(token)) return;
    if (saved.revision !== state.revision) throw new Error("采集数据已更新，请刷新后重新审核。");
    const rows = reviewDrafts({ ...state, assets }, pricing.quote, saved.items);
    if (state.settings.collectionPlan?.autoApprove === true && form.autoApprove) {
      await autoApproveDrafts(rows, () => reviewSession.isCurrent(token));
      if (!reviewSession.isCurrent(token)) return;
    }
    setBatch(rows);
    setBatchVersion(v => v + 1);
    setReviewing(true);
  });
  const draft = useIdempotencyDraft();
  const [quoted, setQuoted] = useState("");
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

  const copySession = useRequestSession(JSON.stringify([selected, code, price, facts, copy, state.revision]));
  const collageSession = useRequestSession(state.revision);
  const filterNotice = useRef<HTMLDivElement>(null);
  const captures = useMemo(() => {
    if (!filter) return state.captures;
    const goods = new Set(filter.goods);
    return state.captures.filter(row => goods.has(row.goods));
  }, [filter, state.captures]);
  useEffect(() => {
    if (filter) setReviewing(false);
  }, [filter]);
  useEffect(() => {
    if (filter && !reviewing) filterNotice.current?.scrollIntoView?.({ block: "center" });
  }, [filter, reviewing]);
  const current = useMemo(() => captures.find(c => c.goods === selected) || null, [captures, selected]);

  const outdated = current && quoted !== pricing.quote(current);

  const outgoingImages = collage ? [collage] : chosen;
  let warning = "";
  if (current && copy) {
    try {
      checkEditedCopy(current, code, price, copy);
    } catch (error) {
      warning = error instanceof Error ? error.message : "请核对文案。";
    }
  }

  const makeCollage = (images: string[]) => void collageAction.run(async () => {
    const token = collageSession.start();
    if (!images.length) throw new Error("请先选择配图。");
    const result = images.length === 1 ? images[0] : await compose(images.map(src => ({ src })));
    if (collageSession.isCurrent(token)) setCollage(result);
  });

  const [previewImages, setPreviewImages] = useState<string[]>([]);
  const pick = (c: WeiboCapture) => void opening.run(async () => {
    if (collageAction.isPending() || copyAction.isPending() || enqueueAction.isPending()) return;
    const token = reviewSession.start();
    const assets = withImages.has(c.goods) && state.assets.some(a => a.deferred)
      ? await weiboWorkbenchApi.assets(state.revision, [c.goods]) : state.assets;
    if (!reviewSession.isCurrent(token)) return;
    const images = imagesFor({ ...state, assets }, c.goods);
    setPreviewImages(images);
    const next = previewCode(state, c.goods);
    const sale = pricing.quote(c);
    const safe = previewFacts(c);
    draft.reset();
    copySession.invalidate();
    copyAction.clearError();
    collageAction.clearError();
    enqueueAction.clearError();
    setSelected(c.goods);
    setQuoted(sale);
    setPrice(sale);
    setFacts(safe);
    setCode(next);
    setTopics(defaultTopics);
    setCopy("");
    setCollage("");
    setChosen(images);
    if (images.length) makeCollage(images);
    if (sale && safe) void copyAction.run(async () => { setCopy(listingCopy(c, next, sale, safe)); });
  });

  const genCopy = (ai: boolean) => copyAction.run(async () => {
    if (!current) return;
    const token = copySession.start();
    const result = ai
      ? await assistedCopy(current, code, price, facts, draft.get().key, () => copySession.isCurrent(token))
      : listingCopy(current, code, price, facts);
    if (result && copySession.isCurrent(token)) setCopy(result);
  });

  const enqueue = () => void enqueueAction.run(async () => {
    if (!current) return;
    listingCopy(current, code, price, facts);
    checkEditedCopy(current, code, price, copy);
    const urls = topics.split(/\s+/).map(t => t.trim()).filter(Boolean);
    if (!urls.length) throw new Error("请填写目标超话链接。");
    if (!chosen.length || (!collage && chosen.length > 20)) throw new Error("请选择 1 至 20 张配图。");
    const draft = { code: code.toUpperCase(), goods: current.goods, price, facts, copy, sync: false };
    return onSubmit("enqueue", { draft, urls, images: outgoingImages });
  });

  const toggleImage = (src: string) => { setCollage(""); setChosen(list => list.includes(src) ? list.filter(s => s !== src) : [...list, src]); };

  return <div className="weibo-ops">
    {pricing.error && <Typography.Text type="danger">{pricing.error}</Typography.Text>}
    <ErrorBanner error={opening.error} />
    {batch.length > 0 && <div hidden={!reviewing} ref={reviewing ? scrollToPreview : undefined}>
      <BatchReview key={batchVersion} initial={batch} quote={pricing.quote} close={() => setReviewing(false)}
        topics={defaultTopics} acting={acting} queued={new Set(state.jobs.map(job => job.goods))}
        enqueue={payload => onSubmit("enqueueReviewed", payload)}
        revision={state.revision} regenerate={() => reviewDrafts(state, pricing.quote)} />
    </div>}
    {filter && !reviewing && <div ref={filterNotice}>
      <Alert type="info" showIcon message={`任务 #${filter.task} · ${filter.label} · 当时 ${filter.goods.length} 件，当前匹配 ${captures.length} 件`}
        description={<Space wrap>
          <Typography.Text type="secondary">{batch.length ? "已有批量审核草稿，本次仅检测。" : automatic ? "合格后自动通过，保留已有审核。" : "仅检测，不修改审核状态。"}</Typography.Text>
          <HelpHint label="复检" text="复检">复检沿用已保存的定价。</HelpHint>
          <PermissionButton permission="weibo.collect" loading={checking}
            disabled={acting || !captures.length || opening.pending} onClick={() => recheck(batch.length > 0)}>重新检测</PermissionButton>
          {localChrome() && <PermissionButton permission="weibo.collect" type="primary" loading={checking}
            disabled={acting || chromeBusy || !captures.length || opening.pending || !!batch.length || !!selected}
            title={batch.length || selected ? "请先保存审核并刷新页面，避免丢失当前编辑" : "单件优先按商品编号查找，多件按采集页数查找，仅更新本组未审核的商品"}
            onClick={() => recheck(false, true)}>重新采集并复检</PermissionButton>}
          <PermissionButton permission="weibo.edit" onClick={clearFilter}>查看全部</PermissionButton>
        </Space>} />
      {feedback && <Alert showIcon type={checkFailed ? "error" : "info"} message={feedback} />}
    </div>}
    {!reviewing && <ListPanelCard className="ui-list-card--actions" title="采集结果" titleExtra={<span className="weibo-count">共 {captures.length} 件</span>} createAction={filter ? undefined : <Space wrap>
      <PermissionButton permission="weibo.edit" type="primary"
        loading={opening.pending} disabled={acting || checking || !count || copyAction.pending || collageAction.pending || enqueueAction.pending}
        onClick={() => batch.length ? setReviewing(true) : startReview()}>
        {batch.length ? "继续审核" : "批量预览"}（{count}）
      </PermissionButton>
      {!localChrome() && <PermissionButton permission="weibo.collect" disabled={acting || checking || chromeBusy}
        loading={acting} title="将本机助手的库存同步到商品管理，不重新采集或发布"
        onClick={() => void onSubmit("syncInventory", {})}>同步助手库存</PermissionButton>}
      <PermissionButton permission="weibo.collect" disabled={acting} onClick={() => void onSubmit("syncPrice", { pages: 1 })}>同步价格和状态</PermissionButton>
      <PermissionButton permission="weibo.collect" disabled={acting} onClick={() => void onSubmit("collect", { pages: 1 })}>重新采集</PermissionButton>
    </Space>}>
      <DataTable ariaLabel="采集结果" rowKey="goods" loading={false}
        columns={[
          { title: "商品编号", dataIndex: "goods", key: "goods" },
          { title: "原价", dataIndex: "original", key: "original", align: "right", render: (_: unknown, c: WeiboCapture) => String(c.payload?.original ?? "—") },
          { title: "折后提货价", dataIndex: "cost", key: "cost", align: "right", render: (_: unknown, c: WeiboCapture) => String(c.payload?.cost ?? "—") },
          { title: "展示价", dataIndex: "display", key: "display", align: "right", render: (_: unknown, c: WeiboCapture) => String(c.payload?.display ?? "—") },
          { title: "售价", dataIndex: "price", key: "price", align: "right", render: (_: unknown, c: WeiboCapture) => pricing.quote(c) || "—" },
          { title: "配图", dataIndex: "count", key: "count", render: (_: unknown, c: WeiboCapture) => Number(c.payload?.count ?? 0) },
          { title: "状态", dataIndex: "error", key: "status", render: (_: unknown, c: WeiboCapture) =>
            c.payload?.error ? <StatusTag status="error" label={String(c.payload.error)} /> :
              missingImages(c) ? <StatusTag status="warning" label="缺少截图" /> : <StatusTag status="success" label="已采集" /> },
          { title: "操作", key: "op", render: (_: unknown, c: WeiboCapture) =>
            !filter && localChrome() && missingImages(c) ?
              <PermissionButton permission="weibo.collect" size="small" loading={inspecting === c.goods}
                disabled={!!inspecting || acting || checking || chromeBusy || !!batch.length || !!selected || opening.pending}
                onClick={() => checkMissing(c.goods)}>核对缺图</PermissionButton> :
            <PermissionButton permission="weibo.edit" size="small" disabled={opening.pending || !!inspecting || checking || collageAction.pending || enqueueAction.pending || copyAction.pending} onClick={() => pick(c)}>生成预览</PermissionButton> },
        ]}
        key={filter ? filter.task + filter.label : "all"} rows={captures}
        emptyText={filter ? "当前采集列表中没有该任务的匹配商品。" : "暂无采集结果，请先点「只采集」。"} />
    </ListPanelCard>}

    {!reviewing && current && <section className="weibo-ops__editor" key={current.goods} ref={scrollToPreview}>
      <div className="weibo-ops__form">
        <Typography.Text type="secondary"><HelpHint label="本机预览" text="本机预览">本机预览不占用编号。</HelpHint> 修改定价规则后请重新生成预览。</Typography.Text>
        {outdated && <Typography.Text type="warning">定价已变化，请重新生成预览。</Typography.Text>}
        {!facts && <Typography.Text type="warning">缺少可公开的资料，请核对并补充游戏属性。</Typography.Text>}
        <Typography.Text className="weibo-ops__wide" type="secondary">
          {String(current.payload.game || "游戏待确认")}　营地 ID {String(current.payload.camp || "—")}　上架时间 {String(current.payload.listedAt || "—")}
        </Typography.Text>
        <div className="weibo-ops__head"><strong>作业：{current.goods}</strong></div>
        <ErrorBanner error={copyAction.error || collageAction.error || enqueueAction.error} />
        <div className="weibo-fields weibo-fields--pair">
          <label className="weibo-ops__field"><span>我方编号</span><Input value={code} onChange={e => { setCode(e.target.value); setCopy(""); }} placeholder="YYW001" /></label>
          <label className="weibo-ops__field"><span>发布售价</span><Input value={price} onChange={e => { setPrice(e.target.value); setCopy(""); }} placeholder="0.00" /></label>
          <label className="weibo-ops__field weibo-ops__wide"><span>公开资料</span><Input.TextArea value={facts} onChange={e => { setFacts(e.target.value); setCopy(""); draft.reset(); }} rows={3} /></label>
          <label className="weibo-ops__field weibo-ops__wide"><span>目标超话（每行一个）</span>
            <Input.TextArea value={topics} onChange={e => setTopics(e.target.value)} rows={2} placeholder={TOPIC_WANGZHE} /></label>
          <PermissionButton permission="weibo.edit" type="link" onClick={() => setTopics(t => t ? `${t}\n${TOPIC_WANGZHE}` : TOPIC_WANGZHE)}>添加王者荣耀交易</PermissionButton>
        </div>

        <div className="weibo-ops__section">
          <div className="weibo-ops__head"><strong>配图</strong><Typography.Text type="secondary">已选 {chosen.length} 张，超过 20 张需先拼图</Typography.Text></div>
          <div className="weibo-ops__thumbs">
            {previewImages.map((src, i) => (
              <button key={i} type="button" className={`weibo-ops__thumb ${chosen.includes(src) ? "is-on" : ""}`}
                disabled={collageAction.pending} onClick={() => toggleImage(src)} aria-label={`配图 ${i + 1}`}>
                <img src={src} alt={`配图 ${i + 1}`} />
              </button>
            ))}
          </div>
          <Space wrap>
            <PermissionButton permission="weibo.edit" onClick={() => makeCollage(chosen)} loading={collageAction.pending} disabled={!chosen.length}>拼成一张图</PermissionButton>
          </Space>
        </div>

        <div className="weibo-ops__section">
          <div className="weibo-ops__head"><strong>文案</strong></div>
          <Input.TextArea value={copy} onChange={e => setCopy(e.target.value)} rows={4} placeholder="生成后可编辑" />
          <Space wrap>
            <PermissionButton permission="weibo.edit" onClick={() => genCopy(false)} disabled={copyAction.pending}>生成文案</PermissionButton>
            <ConfirmButton permission="artwork.use" title="使用 AI 整理公开资料？"
              description="将在 AI 作图中保存描述任务，可能产生费用。不会入队或发布。"
              disabled={copyAction.pending || !facts || !price || !code} okText="确认生成"
              onConfirm={async () => { await genCopy(true); }}>AI 整理文案</ConfirmButton>
            <PermissionButton permission="weibo.publish" type="primary" onClick={enqueue} loading={enqueueAction.pending}
              disabled={!!warning || outgoingImages.length > 20 || !!outdated || acting || copyAction.pending || collageAction.pending || !copy || !chosen.length}>加入队列</PermissionButton>
          </Space>
        </div>
      </div>
      <WeiboPostPreview copy={copy} images={outgoingImages} pending={collageAction.pending}
        warning={outdated ? "定价已变化，请重新生成预览。" : warning} />
    </section>}
  </div>;
}
