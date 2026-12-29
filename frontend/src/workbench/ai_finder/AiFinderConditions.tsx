import { Alert, Input } from "antd";
import { useState } from "react";
import type { AiFinderFilters } from "@/shared/api/aiFinder.api";
import { MoneyInput, PermissionButton } from "@/shared/ui";
import { moneyValidationError } from "@/shared/lib/validators";

export function AiFinderConditions({ initial, pending, onConfirm }: {
  initial: AiFinderFilters;
  pending: boolean;
  onConfirm: (filters: AiFinderFilters) => void;
}) {
  const [game, setGame] = useState(initial.game ?? "");
  const [platform, setPlatform] = useState(initial.platform ?? "");
  const [region, setRegion] = useState(initial.region ?? "");
  const [min, setMin] = useState(initial.price_min?.toString() ?? "");
  const [max, setMax] = useState(initial.price_max?.toString() ?? "");
  const [keywords, setKeywords] = useState(initial.keywords.join("，"));
  const [exclude, setExclude] = useState(initial.exclude_keywords.join("，"));
  const [error, setError] = useState("");
  const submit = () => {
    const invalid = (min.trim() && moneyValidationError(min, "预算下限")) || (max.trim() && moneyValidationError(max, "预算上限"));
    if (invalid) { setError(invalid); return; }
    const lower = min.trim() === "" ? null : Number(min);
    const upper = max.trim() === "" ? null : Number(max);
    if ((lower !== null && (!Number.isFinite(lower) || lower < 0)) ||
        (upper !== null && (!Number.isFinite(upper) || upper < 0)) ||
        (lower !== null && upper !== null && lower > upper)) {
      setError("请填写有效的预算，最低金额不能超过最高金额");
      return;
    }
    const words = (value: string) => value.split(/[，,、\n]/).map((word) => word.trim()).filter(Boolean);
    const required = [...new Set(words(keywords))];
    const excluded = [...new Set(words(exclude))];
    const conflict = required.find(word => excluded.includes(word));
    if (conflict) {
      setError(`“${conflict}”不能同时要求包含和排除`);
      return;
    }
    setError("");
    onConfirm({ game: game.trim() || null, platform: platform.trim() || null, region: region.trim() || null,
      price_min: lower, price_max: upper, keywords: required, exclude_keywords: excluded });
  };
  return <div className="ai-finder__conditions">
    <strong>修改识别条件</strong>
    <span>可修改识别结果，多个要求用逗号分开。搜索结果可能仅满足部分需要包含的条件，请查看每个账号的未命中项。</span>
    {error && <Alert type="error" showIcon message={error} />}
    <div className="ai-finder__condition-grid" onChange={() => setError("")}>
      <label><span>游戏</span><Input aria-label="游戏" value={game} onChange={(event) => setGame(event.target.value)} disabled={pending} /></label>
      <label><span>平台</span><Input aria-label="平台" value={platform} onChange={(event) => setPlatform(event.target.value)} disabled={pending} /></label>
      <label><span>区服</span><Input aria-label="区服" value={region} onChange={(event) => setRegion(event.target.value)} disabled={pending} /></label>
      <label><span>预算下限（元）</span><MoneyInput aria-label="预算下限（元）" value={min} onChange={(event) => setMin(event.target.value)} disabled={pending} /></label>
      <label><span>预算上限（元）</span><MoneyInput aria-label="预算上限（元）" value={max} onChange={(event) => setMax(event.target.value)} disabled={pending} /></label>
      <label><span>需要包含</span><Input aria-label="需要包含" value={keywords} onChange={(event) => setKeywords(event.target.value)} disabled={pending} /></label>
      <label><span>需要排除</span><Input aria-label="需要排除" value={exclude} onChange={(event) => setExclude(event.target.value)} disabled={pending} /></label>
    </div>
    <PermissionButton permission="ai-finder.use" type="primary" loading={pending} onClick={submit}>按修改条件重新找号</PermissionButton>
  </div>;
}
