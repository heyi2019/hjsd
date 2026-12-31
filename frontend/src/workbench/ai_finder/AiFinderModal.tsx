import { EvidencePreview } from "@/shared/forms/evidence/EvidencePreview";
import { HelpHint } from "@/shared/ui/HelpHint";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { ArrowRightOutlined } from "@ant-design/icons";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";
import { Alert, Empty, Input, Spin, Typography } from "antd";
import { useCallback, useEffect, useId, useState } from "react";
import { aiFinderApi, type AiFinderItem, type AiFinderDetail as Detail, type AiFinderFilters, type AiFinderResult } from "@/shared/api/aiFinder.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner, MoneyText, PermissionButton } from "@/shared/ui";
import { finderRecommendations } from "./finderRecommendations";
import { AiFinderDetail } from "./AiFinderDetail";
import { AiFinderConditions } from "./AiFinderConditions";
import "./AiFinderModal.css";

const EXAMPLES = ["王者荣耀 安卓QQ 3000以内 皮肤多", "和平精英 苹果微信 段位高", "光遇 1000以内"];

function FinderCover({ src, title }: { src: string; title: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="ai-finder__cover" aria-label={`预览封面 ${title}`} onClick={() => setOpen(true)}>
      <img className="ai-finder__thumb" src={src} alt="" />
    </button>
    {open && <EvidencePreview source={src} onClose={() => setOpen(false)} />}
  </>;
}

function FinderIcon() {
  const paint = useId();
  return <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32">
    <defs><linearGradient id={paint} x2=".6" y2="1">
      <stop stopColor="var(--chart-2)" /><stop offset="1" stopColor="var(--color-primary)" />
    </linearGradient></defs>
    <path fill={`url(#${paint})`} fillRule="evenodd"
      d="M23.9 20.5 31 27.6 27.6 31l-7.1-7.1a13 13 0 1 1 3.4-3.4ZM14 5l-2.8 5.6L5 11.5l4.5 4.4L8.4 22l5.6-2.9 5.6 2.9-1.1-6.1 4.5-4.4-6.2-.9Z" />
  </svg>;
}

function summarize(filters?: AiFinderFilters) {
  return filters
    ? [
        filters.game,
        filters.platform,
        filters.region,
        filters.price_min != null ? `${filters.price_min}元以上` : null,
        filters.price_max != null ? `${filters.price_max}元以内` : null,
        ...filters.keywords,
        ...filters.exclude_keywords.map((word) => `排除：${word}`),
      ].filter(Boolean).join(" · ")
    : "";
}

export function AiFinderModal({ open, onClose, mobile }: { open: boolean; mobile?: boolean; onClose: () => void }) {
  useOverlayFocusReturn(open && !mobile);
  const [requirement, setRequirement] = useState("");
  const [result, setResult] = useState<AiFinderResult | null>(null);
  const [original, setOriginal] = useState<AiFinderFilters>();
  const [editingConditions, setEditingConditions] = useState(false);
  const [verified, setVerified] = useState<Record<number, Partial<AiFinderItem>>>({});
  const onVerified = useCallback((detail: Detail) => {
    setVerified((previous) => ({ ...previous, [detail.id]: {
      ...detail.verification, price_basis: detail.price_basis ?? null,
      ...(detail.price ? { price: detail.price } : {}),
    } }));
  }, []);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const action = useAsyncAction();
  const session = useRequestSession(open);
  useEffect(() => {
    if (!open) {
      setEditingConditions(false);
      setResult(null);
      setOriginal(undefined);
    }
  }, [open]);

  const search = useCallback(async (confirmed?: AiFinderFilters) => {
    const value = requirement.trim();
    if (!value || action.isPending()) return;
    const token = session.start();
    if (!confirmed) { setResult(null); setEditingConditions(false); }
    await action.run(async () => {
      const data = await aiFinderApi.search(value, 20, confirmed);
      if (!session.isCurrent(token)) return;
      setVerified({});
      if (!confirmed) setOriginal(data.filters);
      setResult(data);
      setEditingConditions(false);
      setExpandedId(null);
    });
  }, [requirement, action, session]);

  const requirementId = useId();
  const conditionSummary = summarize(result?.filters);
  const originalSummary = summarize(original);
  const matches = result?.items.map((item) => ({ ...item, ...verified[item.id] })) ?? [];
  const recommendations = finderRecommendations(matches);
  const originals = new Map(result?.items.map(item => [item.id, item]));
  const hasPending = matches.some((item) => item.match_score === null);

  return (
    <FeatureModal presentation="workspace"
      wrapClassName={mobile ? undefined : "desktop-ai-finder"}
      title={
        <OverlayTitle icon={<FinderIcon />}>
          <div className="ai-finder__title">
            <span><HelpHint label="AI 找号" text="AI 找号">AI 会自动筛选选号站的账号。</HelpHint></span>
            <button
              type="button"
              className="ai-finder__fullscreen"
              aria-label={fullscreen ? "退出全屏" : "放大到全屏"}
              title={fullscreen ? "退出全屏" : "放大到全屏"}
              onClick={() => setFullscreen((value) => !value)}
            >
              {fullscreen ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                </svg>
              )}
            </button>
          </div>
        </OverlayTitle>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={fullscreen ? "100vw" : mobile ? 760 : 844}
      destroyOnHidden
    >
      <div className={`ui-stack ai-finder${fullscreen ? " ai-finder--fullscreen" : ""}`}>
        <div className="ai-finder__prompt">
          {!mobile && <label htmlFor={requirementId}>找号要求</label>}
          <Typography.Text type="secondary">用一句话描述你要找的号。</Typography.Text>
          {!!requirement.length && <Typography.Text type="secondary">{requirement.length} / 500</Typography.Text>}
        </div>
        <div className="ai-finder__input">
          <Input.TextArea
            id={requirementId}
            aria-label="找号要求"
            autoFocus={!mobile}
            value={requirement}
            onChange={(event) => { action.clearError(); setRequirement(event.target.value); setEditingConditions(false); setResult(null); }}
            placeholder="例如：王者荣耀 安卓QQ 3000以内 皮肤多"
            autoSize={{ minRows: 2, maxRows: 4 }}
            maxLength={500}
            disabled={action.pending}
            onPressEnter={(event) => {
              if (!event.nativeEvent.isComposing && event.keyCode !== 229 && !event.shiftKey) {
                event.preventDefault();
                void search();
              }
            }}
          />
          <PermissionButton
            permission="ai-finder.use"
            type="primary"
            loading={action.pending}
            disabled={!requirement.trim()}
            onClick={() => void search()}
          >
            开始找号{!mobile && <ArrowRightOutlined aria-hidden />}
          </PermissionButton>
        </div>
        <div className="ai-finder__examples">
          <span>试试：</span>
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              className="ai-finder__example"
              disabled={action.pending}
              onClick={() => { setRequirement(example); setEditingConditions(false); setResult(null); }}
            >
              {example}
            </button>
          ))}
        </div>
        <ErrorBanner error={action.error} />
        {result?.notice && <Alert type="info" showIcon message={result.notice} />}

        {action.pending && <div role="status" className="ai-finder__loading"><Spin /> 正在识别需求并筛选账号…</div>}

        {result && (
          <>
            <div className="ai-finder__summary">
              <Typography.Text>
                识别条件：<strong>{conditionSummary || "未识别到具体条件"}</strong>
              </Typography.Text>
              <button type="button" className="ai-finder__expand" onClick={() => setEditingConditions((value) => !value)}>
                {editingConditions ? "收起条件" : "修改条件"}
              </button>
              <Typography.Text type="secondary">{hasPending || recommendations.some(row => row.misses > 0)
                ? `扫描 ${result.scanned} 个账号，找到 ${result.matched} 个候选`
                : `扫描 ${result.scanned} 个候选，命中 ${result.matched} 个`}</Typography.Text>
              {result.items.length > 0 && hasPending && (
                <Typography.Text>部分要求待核实，请查看账号详情。</Typography.Text>
              )}
              {result.items.length > 0 && !hasPending && (
                <Typography.Text>
                  <HelpHint label="要求命中度" text="要求命中度">按你提的要求逐项核对，越高越贴合。</HelpHint>：
                  <strong className="ai-finder__best-score">{Math.max(...matches.map((item) => item.match_score ?? 0))}%</strong>
                </Typography.Text>
              )}
            </div>
            {original && <AiFeedback key={conditionSummary} feature="finder"
              gameName={result.filters.game ?? undefined} input={requirement.trim()} output={originalSummary || "未识别到具体条件"}
              correction={originalSummary === conditionSummary ? undefined : conditionSummary} />}
            {editingConditions && <AiFinderConditions initial={result.filters} pending={action.pending} onConfirm={(value) => void search(value)} />}
            {result.items.length === 0 ? (
              <Empty description="没有符合条件的账号，试试放宽要求" />
            ) : (
              <div className="ai-finder__results">
                {recommendations.map(({ item, relaxed, count, lowest, bestPrice }) => {
                  const expanded = expandedId === item.id;
                  return (
                    <div key={item.id} className={`ai-finder__card${expanded ? " ai-finder__card--expanded" : ""}`}>
                      <div className="ai-finder__card-row">
                        {item.image && <FinderCover key={item.image} src={item.image} title={item.title} />}
                        <div className="ai-finder__detail">
                          <div className="ai-finder__card-head">
                            <Typography.Text strong>{item.title}</Typography.Text>
                            <span className="ai-finder__score" title={item.match_score === null ? "部分要求待核实" : `命中：${item.matched_conditions.join("、") || "无"}`}>
                              {item.match_score === null ? "待核实" : `命中 ${item.match_score}%`}
                            </span>
                            <Typography.Text className="ai-finder__price">¥{item.price}</Typography.Text>
                          </div>
                          {item.skin_count != null && <Typography.Text type="secondary">皮肤数量：{item.skin_count}</Typography.Text>}
                          {count > 1 && item.price_basis && (
                            <div className="ai-finder__comparison">
                              同条件比价 · {item.price_basis.area} {item.price_basis.server} · {item.price_basis.identity} · {count} 个账号
                              {bestPrice ? <strong> · 同条件最低价</strong> : <> · 最低 ¥<MoneyText value={lowest} /></>}
                            </div>
                          )}
                          {item.matched_conditions.length > 0 && (
                            <div className="ai-finder__matched">已命中：{item.matched_conditions.join("、")}</div>
                          )}
                          {item.missed_conditions.length > 0 && (
                            <div className="ai-finder__missed">{relaxed ? "推荐备选，已放宽偏好：" : "未满足："}{item.missed_conditions.join("、")}</div>
                          )}
                          {(item.unverified_conditions?.length ?? 0) > 0 && (
                            <div className="ai-finder__missed">待核实：{item.unverified_conditions?.join("、")}</div>
                          )}
                          <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }} className="ai-finder__desc">
                            {item.sub_title}
                          </Typography.Paragraph>
                          <H5DisclosureButton
                            className={mobile ? undefined : "ai-finder__expand"}
                            expanded={expanded}
                            onClick={() => setExpandedId(expanded ? null : item.id)}
                          >
                            {expanded ? "收起详情" : "查看详情（不用跳站）"}
                          </H5DisclosureButton>
                        </div>
                      </div>
                      {expanded && <AiFinderDetail onVerified={onVerified} item={originals.get(item.id)!} fullscreen={fullscreen} mobile={mobile} />}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </FeatureModal>
  );
}
