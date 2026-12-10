/** 按选定期间或单日展示已确认的人员分润排行。 */
import { Button } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { reportsApi } from "../../shared/api/reports.api";
import type { CommissionReport } from "../../shared/api/types/reporting";
import { useSession } from "../../shared/state/session";
import { ErrorBanner, MoneyText } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { type ReportRange, useReport } from "./shared";

function Ranking({ day, range, teamId, teamFilter, clearDay }: { day: string | null; range: ReportRange; teamId: number | null; teamFilter: ReactNode; clearDay: () => void }) {
  const from = day ?? range.params.from;
  const to = day ?? range.params.to;
  const [personId, setPersonId] = useState(0);
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(teamId != null ? { team_id: teamId } : {}), all_people: true, limit: 1, offset: 0 }), [from, to, teamId],
  );
  useEffect(() => { setPersonId(0); }, [from, to, teamId]);
  const people = new Map((data?.people ?? []).map((person) => [person.user_id, { name: person.user_name, active: person.is_active }]));
  for (const person of data?.people_summary ?? []) {
    if (!people.has(person.user_id)) people.set(person.user_id, { name: person.user_name, active: true });
  }
  const ranked = (data?.people_summary ?? []).map((person, index) => ({ ...person, rank: index + 1 }))
    .filter((person) => personId === 0 || person.user_id === personId);
  const personFilter = <ToolbarSelect aria-label="人员筛选" value={personId} disabled={loading || !!error}
    onChange={(value) => setPersonId(Number(value) || 0)} showSearch optionFilterProp="label"
    options={[{ value: 0, label: "全部人员" }, ...Array.from(people, ([id, person]) => ({ value: id, label: `${person.name}${person.active ? "" : "（已停用）"}` }))]} />;
  return <ListPanelCard title="分润排行榜" primaryControl={range.picker} filters={<>{teamFilter}{personFilter}</>} activeFilterCount={Number(teamId != null) + Number(personId !== 0)}>
    <section aria-label="分润排行榜">
    <h3>分润排行榜 · {day ?? "所选期间"}</h3>
    {day ? <Button onClick={clearDay}>查看所选期间排行</Button> : null}
    <p className="muted">按已确认的人员分润金额从高到低排列；待调整和未配置的订单不计入。</p>
    {teamId != null ? <p className="muted">按分润人员当前所属团队筛选。</p> : null}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {loading ? <p>加载中</p> : ranked.length ? <ol>
      {ranked.map((person) => <li key={person.user_id} value={person.rank}>
        {person.user_name}（{person.order_count} 单）：<MoneyText value={person.profit_base} tone="auto" />
      </li>)}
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
  return <ListPanelCard title="分润排行榜" primaryControl={range.picker} filters={teamFilter} activeFilterCount={Number(teamId != null)}>
    <p className="muted">全员分润排行榜仅对有全员数据权限的用户开放。</p>
  </ListPanelCard>;
}
