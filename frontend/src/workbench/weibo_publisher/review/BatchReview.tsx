import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { ConfirmButton } from "@/shared/ui/ConfirmButton";
import { HelpHint } from "@/shared/ui/HelpHint";
import { Alert, Input, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import { weiboWorkbenchApi, type WeiboCapture, type WeiboState, type WeiboReview } from "@/shared/api/weiboWorkbench.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { weiboProductsApi } from "@/shared/api/weiboProducts.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { PermissionButton, PermissionGate } from "@/shared/ui/PermissionButton";
import { collage } from "../../../../../desktop/workbench/weibo_publisher/collage.js";
import { incrementCode } from "../../../../../desktop/workbench/weibo_publisher/listingDraft.js";
import { checkEditedCopy, listingCopy, previewCode, previewFacts } from "./listingPreview";
import { WeiboPostPreview } from "./WeiboPostPreview";

type Decision = WeiboReview["decision"];
type Draft = {
  item: WeiboCapture;
  saved?: WeiboReview;
  automatic?: boolean;
  code: string;
  price: string;
  copy: string;
  images: string[];
  chosen: string[];
  decision: Decision;
};

export function reviewDrafts(state: WeiboState, quote: (item: WeiboCapture) => string, saved: WeiboReview[] = []) {
  const byGoods = new Map(saved.map(row => [row.goods, row]));
  const assets = new Map(state.assets.filter(asset => asset.images.length).map(asset => [asset.storageKey, asset.images]));
  const existing = [...state.jobs, ...state.archives];
  const used = new Set(existing.map(row => row.code));
  const linked = new Set(existing.map(row => row.goods));
  const reserved = new Map<string, string>();
  for (const row of saved) {
    if (!linked.has(row.goods) && !used.has(row.code)) {
      reserved.set(row.goods, row.code);
      used.add(row.code);
    }
  }
  let next = previewCode(state, "");
  const drafts: Draft[] = [];
  // 数据库更新后返回行顺序可能变化，临时编号不能依赖物理顺序。
  for (const item of [...state.captures].sort((a, b) => a.goods.localeCompare(b.goods))) {
    const images = assets.get("shots:" + item.goods) ?? assets.get("productImages:" + item.goods);
    if (!images?.length) continue;
    while (used.has(next)) next = incrementCode(next);
    const code = linked.has(item.goods) ? previewCode(state, item.goods) : reserved.get(item.goods) ?? next;
    used.add(code);
    const price = quote(item);
    let copy = "";
    try {
      copy = listingCopy(item, code, price, previewFacts(item));
    } catch {
      // 资料不完整时保留商品，让审核人看到原因并标记需修改。
    }
    const stored = byGoods.get(item.goods);
    if (stored) {
      const chosen = images.filter((_, i) => stored.selected.includes(i));
      const sameCode = stored.code === code;
      drafts.push({item, code, price: stored.price, copy: sameCode ? stored.text : stored.text.replace(stored.code, code), images, chosen, saved: stored,
        decision: sameCode ? stored.decision : "待审核"});
    } else {
      drafts.push({item, code, price, copy, images, chosen: images, decision: "待审核"});
    }
  }
  return drafts;
}

// 仅在用户启用后执行。原稿和配图必须未修改，逐件处理以限制画布内存。
export async function autoApproveDrafts(rows: Draft[], active: () => boolean) {
  const stock = new Map((await weiboProductsApi.list()).items.map(row => [row.goods, row.capture]));
  for (const row of rows) {
    if (!active()) return;
    const {item, copy, code, price, chosen, images} = row;
    const source = stock.get(item.goods);
    if (row.decision !== "待审核" || (row.saved && row.saved.decision !== "待审核") || !price || !copy ||
        item.payload.error || item.payload.syncIssue || item.payload.shelfStatus !== "在售" ||
        source?.shelfStatus !== "在售" || source.syncIssue || source.cost !== item.payload.cost ||
        (source.camp && source.camp !== item.payload.camp) || !chosen.length || chosen.length !== images.length ||
        item.payload.count !== images.length || !images.every(src => /^data:image\/(jpeg|webp|png);base64,/.test(src))) continue;
    try {
      if (copy !== listingCopy(item, code, price, previewFacts(item))) continue;
      checkEditedCopy(item, code, price, copy);
      if (images.length > 1) await collage(images.map(src => ({src})));
      else {
        const image = new Image();
        image.src = images[0];
        await image.decode();
      }
      if (!active()) return;
      row.decision = "已通过";
      row.automatic = true;
    } catch {
      // 某件资料或截图无效时保留待审核，继续检查其他商品。
    }
  }
}

// 只合成本次查看的商品。切换后释放长图，草稿只引用已有截图。
function ReviewItem({ draft, update, move, position, total, stale }: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  move: (index: number) => void;
  position: number;
  total: number;
  stale: boolean;
}) {
  const { item, code, price, copy, chosen, images, decision } = draft;
  const session = useRequestSession(chosen);
  const [result, setResult] = useState<{ sources: string[]; src: string; error: string }>();
  useEffect(() => {
    if (chosen.length < 2) return;
    const token = session.start();
    const timer = window.setTimeout(async () => {
      try {
        const src = await collage(chosen.map(src => ({src})));
        if (session.isCurrent(token)) setResult({sources: chosen, src, error: ""});
      } catch {
        if (session.isCurrent(token)) setResult({sources: chosen, src: "", error: "拼图失败，请调整配图。"});
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [chosen, session]);

  const ready = result?.sources === chosen ? result : undefined;
  const pending = chosen.length > 1 && !ready;
  const output = chosen.length < 2 ? chosen : ready?.src ? [ready.src] : [];
  let warning = "";
  if (stale) warning = "定价已变化，请重新开始批量预览。";
  else if (item.payload.error || (item.payload.shelfStatus && item.payload.shelfStatus !== "在售"))
    warning = "请先核对货源状态。";
  else if (!/^YYW\d{1,12}$/.test(code)) warning = "请先核对我方编号。";
  else if (!price) warning = "缺少有效定价，请核对折后提货价。";
  else if (!copy.replace(code, "").replace("¥" + price, "").replace(/[🔥｜|\s]/gu, "")) warning = "请补充公开文案。";
  else {
    try {
      checkEditedCopy(item, code, price, copy);
    } catch (error) {
      warning = error instanceof Error ? error.message : "请核对文案。";
    }
  }
  const mark = (decision: Decision) => {
    update({decision});
    if (position + 1 < total) move(position + 1);
  };

  return <div className="weibo-ops__editor">
    <div className="weibo-ops__form">
      <Space wrap>
        <strong>{code} · ¥{price || "—"}</strong>
        <Typography.Text type="secondary">第 {position + 1} / {total} 件 · {decision}</Typography.Text>
      </Space>
      <Space wrap>
        <PermissionButton permission="weibo.edit" disabled={!position} onClick={() => move(position - 1)}>上一件</PermissionButton>
        <PermissionButton permission="weibo.edit" disabled={position + 1 >= total} onClick={() => move(position + 1)}>下一件</PermissionButton>
        <PermissionButton permission="weibo.edit" onClick={() => mark("需修改")}>需修改</PermissionButton>
        <PermissionButton permission="weibo.edit" type="primary" disabled={!!warning || pending || !output.length}
          onClick={() => mark("已通过")}>审核通过</PermissionButton>
      </Space>
      <Input.TextArea aria-label="审核文案" rows={6} value={copy} onChange={e => update({copy:e.target.value, decision:"待审核"})} />
      <Typography.Text type="secondary"><HelpHint label="配图" text={`已选 ${chosen.length} / ${images.length} 张`}>按原顺序自动拼图。</HelpHint></Typography.Text>
      {ready?.error && <Alert type="warning" message={ready.error} />}
      <div className="weibo-ops__thumbs">
        {images.map((src, i) => {
          const selected = chosen.includes(src);
          return <button key={i} type="button" className={`weibo-ops__thumb ${selected ? "is-on" : ""}`}
            aria-label={`审核配图 ${i + 1}`} aria-pressed={selected}
            onClick={() => update({chosen: images.filter(image => image === src ? !selected : chosen.includes(image)), decision:"待审核"})}>
            <img src={src} alt="" />
          </button>;
        })}
      </div>
    </div>
    <WeiboPostPreview copy={copy} images={output} warning={warning} pending={pending} />
  </div>;
}

function serialize(draft: Draft, current: boolean): WeiboReview {
  const { item, saved, code, price, copy, images, chosen, decision } = draft;
  const selected = images.flatMap((src, i) => chosen.includes(src) ? [i] : []);
  return {goods: item.goods, version: saved?.version ?? null, code, price, text: copy, selected, decision, current};
}

export function BatchReview({ initial, quote, close, revision, regenerate, topics, acting, enqueue, queued }: {
  topics: string;
  acting: boolean;
  queued: Set<string>;
  enqueue: (payload: Record<string, unknown>) => Promise<void>;
  initial: Draft[];
  quote: (item: WeiboCapture) => string;
  close: () => void;
  revision: string;
  regenerate: () => Draft[];
}) {
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [drafts, setDrafts] = useState(initial);
  const [position, setPosition] = useState(() => Math.max(0, initial.findIndex(row => row.saved?.current)));
  const [dirty, setDirty] = useState(() => initial.some(row => row.automatic || !row.saved || row.saved.code !== row.code));
  const [restored, setRestored] = useState(() => initial.filter(row => row.saved).length);
  const action = useAsyncAction();
  const session = useRequestSession(revision);
  const move = (index: number) => {
    if (index !== position) setDirty(true);
    setPosition(index);
  };
  const restart = () => {
    const versions = new Map(drafts.map(row => [row.item.goods, row.saved]));
    setDrafts(regenerate().map(row => ({...row, saved: versions.get(row.item.goods)})));
    setPosition(0);
    setDirty(true);
    setRestored(0);
    action.clearError();
  };
  const save = () => void action.run(async () => {
    const token = session.start();
    const items = drafts.map((row, i) => serialize(row, i === position));
    const result = await weiboWorkbenchApi.saveReviews(revision, items);
    if (!session.isCurrent(token)) return;
    setDrafts(rows => rows.map((row, i) => ({...row, saved: {...items[i], version: result.version}})));
    setDirty(false);
    setRestored(0);
  });
  const draft = drafts[position];
  if (!draft) return <PermissionButton permission="weibo.edit" onClick={close}>无可预览商品，返回采集结果</PermissionButton>;
  const stale = drafts.some(row => row.price !== quote(row.item));
  const passed = drafts.filter(row => row.decision === "已通过").length;
  const automatic = drafts.filter(row => row.automatic).length;
  const approved = drafts.filter(row => row.decision === "已通过" && row.saved?.version && !queued.has(row.item.goods));
  const targets = [...new Set(topics.trim().split(/\s+/).filter(Boolean))];
  const validTopics = targets.length > 0 && targets.every(url => /^https:\/\/(?:www\.)?weibo\.com\/p\/100808[0-9a-f]{32}\/?$/.test(url));
  const canQueue = !!approved.length && !dirty && !stale && validTopics && !acting && !action.pending;
  const confirmQueue = async () => {
    if (!canQueue || action.isPending()) return;
    await action.run(() => enqueue({revision, topics:targets.join("\n"),
      items:approved.map(row => ({goods:row.item.goods, version:row.saved!.version}))}));
  };
  const revise = drafts.filter(row => row.decision === "需修改").length;
  return <section aria-label="批量审核" className="weibo-ops">
    <Space wrap>
      <strong>批量预览 · {drafts.length} 件</strong>
      <Typography.Text>{stale ? "定价已变化，审核结果暂不可用" : `待审核 ${drafts.length - passed - revise} · 已通过 ${passed} · 需修改 ${revise}`}</Typography.Text>
      <PermissionButton permission="weibo.edit" loading={action.pending} disabled={stale || !dirty}
        onClick={save}>保存审核</PermissionButton>
      <ConfirmButton permission="weibo.publish" title={`确认将 ${approved.length} 件已通过商品加入队列？`}
        description={`目标超话 ${targets.length} 个，跳过已有商品。本次不会发布微博。`}
        disabled={!canQueue} okText="确认入队" onConfirm={confirmQueue}>已通过入队</ConfirmButton>
      {stale && <PermissionGate permission="weibo.edit">
        <PermissionButton permission="weibo.edit" disabled={action.pending} onClick={() => setConfirmRestart(true)}>重新开始批量预览</PermissionButton>
        <ConfirmDialog open={confirmRestart} title="按当前价格重新生成？" danger
          description="将清除本批编辑内容和审核结果。" okText="重新生成" cancelText="继续编辑"
          onCancel={() => setConfirmRestart(false)} onConfirm={async () => {
            if (action.isPending()) return;
            restart();
            setConfirmRestart(false);
          }} />
      </PermissionGate>}
      <PermissionButton permission="weibo.edit" disabled={action.pending} onClick={close}>收起审核</PermissionButton>
    </Space>
    <ErrorBanner error={action.error} />
    {passed > 0 && !approved.length && !dirty && <Typography.Text type="secondary">已通过的商品均已在队列或发布记录中。</Typography.Text>}
    {automatic > 0 && <Typography.Text type="secondary">本次自动通过 {automatic} 件，请核对图文后保存审核。</Typography.Text>}
    {!!passed && !validTopics && <Typography.Text type="warning">入队前请在采集设置填写目标超话主页链接。</Typography.Text>}
    <Typography.Text type="secondary">
      {restored > 0 && `已恢复 ${restored} 件。 `}{dirty ? "有未保存的审核内容或进度。" : "已保存至当前 ERP 账号。"}
      保存后可跨设备继续审核，不入队、不发布。
    </Typography.Text>
    <fieldset className="weibo-ops weibo-ops__review" disabled={action.pending}>
      <Space wrap>
        {drafts.map((row, i) => <PermissionButton key={row.item.goods} permission="weibo.edit" size="small"
          aria-current={position === i} type={position === i ? "primary" : "default"} onClick={() => move(i)}>
          {row.code} · {stale ? "待核价" : row.decision}
        </PermissionButton>)}
      </Space>
      <ReviewItem key={draft.item.goods} draft={draft} position={position} total={drafts.length} stale={stale}
        move={move} update={patch => {
          setDirty(true);
          setDrafts(rows => rows.map((row, i) => i === position ? {...row, automatic:false, ...patch} : row));
        }} />
    </fieldset>
  </section>;
}
