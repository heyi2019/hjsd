import { PermissionButton } from "@/shared/ui/PermissionButton";
import { validCommission } from "./reportValidation";
/** 按选定期间或单日展示已确认的人员分润排行。 */
import { useEffect, useState, type ReactNode } from "react";
import { reportsApi } from "../../shared/api/reports.api";
import type { CommissionReport } from "../../shared/api/types/reporting";
import { useSession } from "../../shared/state/session";
import { ErrorBanner, HelpHint, MoneyText } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { type ReportRange, useReport } from "./shared";
import "./CommissionRankingReport.css";

function Ranking({ day, range, teamId, teamFilter, clearDay }: { day: string | null; range: ReportRange; teamId: number | null; teamFilter: ReactNode; clearDay: () => void }) {
  const from = day ?? range.params.from;
  const to = day ?? range.params.to;
  const [personId, setPersonId] = useState(0);
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(teamId != null ? { team_id: teamId } : {}), all_people: true, limit: 1, offset: 0 }), [from, to, teamId],
    validCommission,
  );
  useEffect(() => { setPersonId(0); }, [from, to, teamId]);
  const people = new Map((data?.people ?? []).map((person) => [person.user_id, { name: person.user_name, active: person.is_active }]));
  for (const person of data?.people_summary ?? []) {
    if (!people.has(person.user_id)) people.set(person.user_id, { name: person.user_name, active: true });
  }
  const ranked = (data?.people_summary ?? []).map((person, index) => ({ ...person, rank: index + 1 }))
    .filter((person) => personId === 0 || person.user_id === personId);
  const amounts = (data?.people_summary ?? []).map((person) => Number(person.profit_base)).filter(Number.isFinite);
  const low = Math.min(0, ...amounts);
  const high = Math.max(0, ...amounts);
  const span = high - low || 1;
  const position = (amount: number) => (amount - low) / span * 1000;
  const zero = position(0);
  const personFilter = <ToolbarSelect aria-label="人员筛选" value={personId} disabled={loading || !!error}
    onChange={(value) => setPersonId(Number(value) || 0)} showSearch optionFilterProp="label"
    options={[{ value: 0, label: "全部人员" }, ...Array.from(people, ([id, person]) => ({ value: id, label: `${person.name}${person.active ? "" : "（已停用）"}` }))]} />;
  return <ListPanelCard className="commission-ranking-panel" title="分润排行榜" primaryControl={range.picker} filters={<>{teamFilter}{personFilter}</>} activeFilterCount={Number(teamId != null) + Number(personId !== 0)}>
    <section aria-label="分润排行榜">
    <h3 aria-label={`分润排行榜 · ${day ?? "所选期间"}`}>分润排行榜 · {day ?? "所选期间"}<HelpHint label="分润排行榜">按已确认的人员分润金额从高到低排列；待调整和未配置的订单不计入。条形长度表示分润金额；零线左侧为负值。{teamId != null ? "按分润人员当前所属团队筛选。" : ""}</HelpHint></h3>
    {day ? <PermissionButton permission="report.read" onClick={clearDay}>查看所选期间排行</PermissionButton> : null}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {loading ? <p>加载中</p> : ranked.length ? <ol className="commission-ranking-chart">
      {ranked.map((person) => {
        const amount = Number(person.profit_base);
        const end = position(Number.isFinite(amount) ? amount : 0);
        return <li key={person.user_id} value={person.rank}><div className="commission-ranking-chart__row">
          <span>{person.user_name}（{person.order_count} 单）：</span>
          <svg role="img" aria-label={`${person.user_name} 分润 ${person.profit_base}`} viewBox="0 0 1000 24" preserveAspectRatio="none">
            <line x1={zero} x2={zero} y1="0" y2="24" className="commission-ranking-chart__zero" />
            <rect x={Math.min(zero, end)} y="5" width={Math.abs(end - zero)} height="14" className={amount < 0 ? "commission-ranking-chart__negative" : "commission-ranking-chart__positive"} />
          </svg>
          <MoneyText value={person.profit_base} tone="auto" />
        </div></li>;
      })}
    </ol> : !error ? <p className="muted">{personId ? "该人员在" : ""}{day ? "当天" : "所选期间"}暂无已确认人员分润</p> : null}
    {data && ((data.pending_order_count ?? 0) > 0 || (data.unconfigured_order_count ?? 0) > 0)
      ? <p className="muted">待调整 {data.pending_order_count ?? 0} 单，未配置 {data.unconfigured_order_count ?? 0} 单。</p> : null}
    </section>
  </ListPanelCard>;
}

export function CommissionRanking({ day, range, teamId, teamFilter, clearDay }: { day: string | null; range: ReportRange; teamId: number | null; teamFilter: ReactNode; clearDay: () => void }) {
  const { role, ownerScope } = useSession();
  const canViewAll = role === "admin" || ownerScope === "ALL";
  if (canViewAll) return <Ranking day={day} range={range} teamId={teamId} teamFilter={teamFilter} clearDay={clearDay} />;
  return <ListPanelCard className="commission-ranking-panel" title="分润排行榜" primaryControl={range.picker} filters={teamFilter} activeFilterCount={Number(teamId != null)}>
    <p className="muted">全员分润排行榜仅对有全员数据权限的用户开放。</p>
  </ListPanelCard>;
}
