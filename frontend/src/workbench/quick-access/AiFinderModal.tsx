import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { FileSearchOutlined } from "@ant-design/icons";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";
import { Alert, Empty, Input, Modal, Spin, Typography } from "antd";
import { useCallback, useEffect, useId, useState } from "react";
import { aiFinderApi, type AiFinderCollection, type AiFinderDetail as Detail, type AiFinderItem, type AiFinderFilters, type AiFinderResult } from "../../shared/api/aiFinder.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { ErrorBanner, PermissionButton } from "../../shared/ui";
import { AiFinderDetail } from "./AiFinderDetail";
import { AiFinderConditions } from "./AiFinderConditions";
import "./AiFinderModal.css";

const EXAMPLES = ["王者荣耀 安卓QQ 3000以内 皮肤多", "和平精英 苹果微信 段位高", "光遇 1000以内"];

function verifiedItem(item: AiFinderItem, groups?: AiFinderCollection[]): AiFinderItem {
  if (!groups?.length) return item;
  const matched: string[] = [];
  const missed: string[] = [];
  const pending: string[] = [];
  const classify = (label: string, original: string[]) => {
    const word = label.replace(/^(必须|排除):/, "");
    const group = groups.find((entry) => entry.terms.includes(word));
    if (!group) original.push(label);
    else if (group.complete === null) pending.push(label);
    else if (group.complete !== label.startsWith("排除:")) matched.push(label);
    else missed.push(label);
  };
  item.matched_conditions.forEach((label) => classify(label, matched));
  item.missed_conditions.forEach((label) => classify(label, missed));
  item.unverified_conditions?.forEach((label) => classify(label, pending));
  const total = matched.length + missed.length;
  return {
    ...item, matched_conditions: matched, missed_conditions: missed, unverified_conditions: pending,
    match_score: pending.length ? null : total ? Math.round(100 * matched.length / total) : item.match_score,
  };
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
  const [requirement, setRequirement] = useState("");
  const [result, setResult] = useState<AiFinderResult | null>(null);
  const [original, setOriginal] = useState<AiFinderFilters>();
  const [editingConditions, setEditingConditions] = useState(false);
  const [verified, setVerified] = useState<Record<number, AiFinderCollection[]>>({});
  const onVerified = useCallback((detail: Detail) => {
    setVerified((previous) => ({ ...previous, [detail.id]: detail.collections ?? [] }));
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

  return (
    <Modal
      wrapClassName={mobile ? undefined : "desktop-ai-finder"}
      title={
        <OverlayTitle icon={<FileSearchOutlined />}>
          <div className="ai-finder__title">
            <span>AI 找号</span>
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
      width={fullscreen ? "100vw" : 760}
      style={fullscreen ? { top: 0, height: "100vh", maxWidth: "100vw" } : undefined}
      styles={fullscreen ? { body: { height: "calc(100vh - 55px)", overflow: "hidden" } } : undefined}
      destroyOnHidden
    >
      <div className={`ai-finder${fullscreen ? " ai-finder--fullscreen" : ""}`}>
        <div className="ai-finder__prompt">
          {!mobile && <label htmlFor={requirementId}>找号要求</label>}
          <Typography.Text type="secondary">用一句话描述你要找的号，AI 会自动筛选选号站的账号。</Typography.Text>
        </div>
        <div className="ai-finder__input">
          <Input.TextArea
            id={requirementId}
            autoFocus={!mobile}
            value={requirement}
            onChange={(event) => { setRequirement(event.target.value); setEditingConditions(false); setResult(null); }}
            placeholder="例如：王者荣耀 安卓QQ 3000以内 皮肤多"
            autoSize={{ minRows: 2, maxRows: 4 }}
            maxLength={500}
            disabled={action.pending}
            onPressEnter={(event) => {
              if (!event.shiftKey) {
                event.preventDefault();
                void search();
              }
            }}
          />
          <PermissionButton
            permission="order.create"
            type="primary"
            loading={action.pending}
            disabled={!requirement.trim()}
            onClick={() => void search()}
          >
            开始找号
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

        {action.pending && <div className="ai-finder__loading"><Spin /> 正在识别需求并筛选账号…</div>}

        {result && (
          <>
            <div className="ai-finder__summary">
              <Typography.Text>
                识别条件：<strong>{conditionSummary || "未识别到具体条件"}</strong>
              </Typography.Text>
              <button type="button" className="ai-finder__expand" onClick={() => setEditingConditions((value) => !value)}>
                {editingConditions ? "收起条件" : "修改条件"}
              </button>
              <Typography.Text type="secondary">{result.items.some((item) => item.match_score === null)
                ? `扫描 ${result.scanned} 个账号，找到 ${result.matched} 个候选`
                : `扫描 ${result.scanned} 个候选，命中 ${result.matched} 个`}</Typography.Text>
              {result.items.length > 0 && result.items.some((item) => item.match_score === null) && (
                <Typography.Text>部分要求待核实，请查看账号详情。</Typography.Text>
              )}
              {result.items.length > 0 && result.items.every((item) => item.match_score !== null) && (
                <Typography.Text>
                  要求命中度：
                  <strong className="ai-finder__best-score">{Math.max(...result.items.map((item) => item.match_score ?? 0))}%</strong>
                  <span className="ai-finder__hint">（按你提的要求逐项核对，越高越贴合）</span>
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
                {result.items.map((original) => {
                  const item = verifiedItem(original, verified[original.id]);
                  const expanded = expandedId === item.id;
                  return (
                    <div key={item.id} className={`ai-finder__card${expanded ? " ai-finder__card--expanded" : ""}`}>
                      <div className="ai-finder__card-row">
                        {item.image && <img className="ai-finder__thumb" src={item.image} alt="" />}
                        <div className="ai-finder__detail">
                          <div className="ai-finder__card-head">
                            <Typography.Text strong>{item.title}</Typography.Text>
                            <span className="ai-finder__score" title={item.match_score === null ? "部分要求待核实" : `命中：${item.matched_conditions.join("、") || "无"}`}>
                              {item.match_score === null ? "待核实" : `命中 ${item.match_score}%`}
                            </span>
                            <Typography.Text className="ai-finder__price">¥{item.price}</Typography.Text>
                          </div>
                          {item.skin_count != null && <Typography.Text type="secondary">皮肤数量：{item.skin_count}</Typography.Text>}
                          {item.matched_conditions.length > 0 && (
                            <div className="ai-finder__matched">已命中：{item.matched_conditions.join("、")}</div>
                          )}
                          {item.missed_conditions.length > 0 && (
                            <div className="ai-finder__missed">未满足：{item.missed_conditions.join("、")}</div>
                          )}
                          {(item.unverified_conditions?.length ?? 0) > 0 && (
                            <div className="ai-finder__missed">待核实：{item.unverified_conditions?.join("、")}</div>
                          )}
                          <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }} className="ai-finder__desc">
                            {item.sub_title}
                          </Typography.Paragraph>
                          <button
                            type="button"
                            className="ai-finder__expand"
                            onClick={() => setExpandedId(expanded ? null : item.id)}
                          >
                            {expanded ? "收起详情" : "查看详情（不用跳站）"}
                          </button>
                        </div>
                      </div>
                      {expanded && <AiFinderDetail onVerified={onVerified} itemId={item.id} fullscreen={fullscreen} />}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
