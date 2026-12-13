import { Alert, Empty, Input, Modal, Spin, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { aiFinderApi, type AiFinderCollection, type AiFinderDetail as Detail, type AiFinderItem, type AiFinderFilters, type AiFinderResult } from "../../shared/api/aiFinder.api";
import { AI_FINDER_TRAINING_TYPES } from "../../shared/lib/labels";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { ErrorBanner, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { AiFinderDetail } from "./AiFinderDetail";
import { AiFinderConditions } from "./AiFinderConditions";
import "./AiFinderModal.css";

const EXAMPLES = ["王者荣耀 安卓QQ 3000以内 皮肤多", "和平精英 苹果微信 段位高", "光遇 1000以内"];

type LastSearch = { requirement: string; matched: number; game: string | null };

/** 仅在两次搜索只差一个词时提取改写词对，避免把无关改写学成简称。 */
function diffSingleToken(before: string, after: string): { alias: string; canonical: string } | null {
  const from = before.trim().split(/\s+/).filter(Boolean);
  const to = after.trim().split(/\s+/).filter(Boolean);
  if (from.length !== to.length) return null;
  const changes: Array<[string, string]> = [];
  for (let i = 0; i < from.length; i += 1) {
    if (from[i] !== to[i]) changes.push([from[i], to[i]]);
  }
  if (changes.length !== 1) return null;
  const [alias, canonical] = changes[0];
  if (!alias || !canonical || alias.length > 30 || canonical.length > 30) return null;
  return { alias, canonical };
}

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

export function AiFinderModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [requirement, setRequirement] = useState("");
  const [result, setResult] = useState<AiFinderResult | null>(null);
  const [editingConditions, setEditingConditions] = useState(false);
  const [verified, setVerified] = useState<Record<number, AiFinderCollection[]>>({});
  const onVerified = useCallback((detail: Detail) => {
    setVerified((previous) => ({ ...previous, [detail.id]: detail.collections ?? [] }));
  }, []);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [learningItemId, setLearningItemId] = useState<number | null>(null);
  const [learning, setLearning] = useState({ canonical: "", alias: "", type: "item" });
  const action = useAsyncAction();
  const session = useRequestSession(open);
  const lastSearch = useRef<LastSearch | null>(null);

  useEffect(() => {
    if (!open) {
      setEditingConditions(false);
      setResult(null);
      return;
    }
    let current = true;
    void aiFinderApi.glossary.candidates.list()
      .then((list) => { if (current) setPendingCount(list.length); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [open]);

  const search = useCallback(async (confirmed?: AiFinderFilters) => {
    const value = requirement.trim();
    if (!value || action.isPending()) return;
    const token = session.start();
    if (!confirmed) { setResult(null); setEditingConditions(false); }
    await action.run(async () => {
      const data = await aiFinderApi.search(value, 20, confirmed);
      if (!session.isCurrent(token)) return;
      const previous = lastSearch.current;
      const pair = previous && previous.matched === 0 && data.matched > 0
        && previous.game === data.filters.game
        ? diffSingleToken(previous.requirement, value)
        : null;
      if (pair) {
        void aiFinderApi.glossary.candidates.suggest({
          ...pair, game: data.filters.game ?? "", type: "term",
        }).then(() => aiFinderApi.glossary.candidates.list())
          .then((list) => { if (session.isCurrent(token)) setPendingCount(list.length); })
          .catch(() => undefined);
      }
      lastSearch.current = { requirement: value, matched: data.matched, game: data.filters.game };
      setVerified({});
      setResult(data);
      setEditingConditions(false);
      setExpandedId(null);
    });
  }, [requirement, action, session]);

  const openLearning = (itemId: number) => {
    const selected = typeof window === "undefined" ? "" : window.getSelection()?.toString().trim() ?? "";
    setLearning({ canonical: selected.length > 0 && selected.length <= 50 ? selected : "", alias: "", type: "item" });
    setLearningItemId(itemId);
  };

  const submitLearning = async (game: string | null) => {
    const canonical = learning.canonical.trim();
    const alias = learning.alias.trim();
    if (!canonical || !alias || alias === canonical) {
      appMessage.warning("请填写标准词和训练词，且两者不能相同");
      return;
    }
    try {
      await aiFinderApi.glossary.candidates.suggest({
        alias, canonical, game: game ?? "", type: learning.type,
      });
      const list = await aiFinderApi.glossary.candidates.list();
      setPendingCount(list.length);
      setLearningItemId(null);
      appMessage.success("已加入训练样本，到「设置 > AI 设置 > 模型训练」确认后生效");
    } catch {
      appMessage.warning("训练样本上报失败，请稍后重试");
    }
  };

  const filters = result?.filters;
  const conditionSummary = filters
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

  return (
    <Modal
      title={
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
        <Typography.Text type="secondary">用一句话描述你要找的号，AI 会自动筛选选号站的账号。</Typography.Text>
        <div className="ai-finder__input">
          <Input.TextArea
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
        {pendingCount > 0 && (
          <Alert type="info" showIcon message={`发现 ${pendingCount} 个新训练样本`}
            description="到「设置 > AI 设置 > 模型训练」确认后才生效" />
        )}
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
                          <button
                            type="button"
                            className="ai-finder__learn-trigger"
                            onClick={() => openLearning(item.id)}
                          >
                            学这个词
                          </button>
                          {learningItemId === item.id && (
                            <div className="ai-finder__learn">
                              <Typography.Text type="secondary">选中描述词会自动填入标准词，也可以直接输入。</Typography.Text>
                              <div className="ai-finder__learn-row">
                                <Input
                                  value={learning.canonical}
                                  onChange={(event) => setLearning((prev) => ({ ...prev, canonical: event.target.value }))}
                                  placeholder="标准词，如：天鹅之梦" aria-label="学习标准词" maxLength={50}
                                />
                                <Input
                                  value={learning.alias}
                                  onChange={(event) => setLearning((prev) => ({ ...prev, alias: event.target.value }))}
                                  placeholder="训练词，如：天鹅" aria-label="学习训练词" maxLength={50}
                                />
                                <Select
                                  value={learning.type}
                                  onChange={(value) => setLearning((prev) => ({ ...prev, type: value }))}
                                  options={AI_FINDER_TRAINING_TYPES}
                                  className="ai-finder__learn-type"
                                  aria-label="训练词分组"
                                />
                                <button type="button" className="ai-finder__learn-submit"
                                  onClick={() => void submitLearning(filters?.game ?? null)}>加入训练</button>
                                <button type="button" className="ai-finder__learn-cancel"
                                  onClick={() => setLearningItemId(null)}>取消</button>
                              </div>
                            </div>
                          )}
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
