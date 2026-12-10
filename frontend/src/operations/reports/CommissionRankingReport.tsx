/** 按选定期间或单日展示已确认的人员分润排行。 */
import { Button } from "antd";
import { reportsApi } from "../../shared/api/reports.api";
import type { CommissionReport } from "../../shared/api/types/reporting";
import { useSession } from "../../shared/state/session";
import { ErrorBanner, MoneyText } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { type ReportRange, useReport } from "./shared";

function Ranking({ day, range, teamId, clearDay }: { day: string | null; range: ReportRange; teamId: number | null; clearDay: () => void }) {
  const from = day ?? range.params.from;
  const to = day ?? range.params.to;
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(teamId != null ? { team_id: teamId } : {}), all_people: true, limit: 1, offset: 0 }), [from, to, teamId],
  );
  return <section aria-label="分润排行榜">
    <h3>分润排行榜 · {day ?? "所选期间"}</h3>
    {day ? <Button onClick={clearDay}>查看所选期间排行</Button> : null}
    <p className="muted">按已确认的人员分润金额从高到低排列；待调整和未配置的订单不计入。</p>
    {teamId != null ? <p className="muted">按分润人员当前所属团队筛选。</p> : null}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {loading ? <p>加载中</p> : data?.people_summary?.length ? <ol>
      {data.people_summary.map((person) => <li key={person.user_id}>
        {person.user_name}（{person.order_count} 单）：<MoneyText value={person.profit_base} tone="auto" />
      </li>)}
    </ol> : !error ? <p className="muted">{day ? "当天" : "所选期间"}暂无已确认人员分润</p> : null}
    {data && ((data.pending_order_count ?? 0) > 0 || (data.unconfigured_order_count ?? 0) > 0)
      ? <p className="muted">待调整 {data.pending_order_count ?? 0} 单，未配置 {data.unconfigured_order_count ?? 0} 单。</p> : null}
  </section>;
}

export function CommissionRanking({ day, range, teamId, clearDay }: { day: string | null; range: ReportRange; teamId: number | null; clearDay: () => void }) {
  const { role, ownerScope } = useSession();
  const canViewAll = role === "admin" || ownerScope === "ALL";
  return <ListPanelCard title="分润排行榜" primaryControl={range.picker}>
    {canViewAll ? <Ranking day={day} range={range} teamId={teamId} clearDay={clearDay} /> : <p className="muted">全员分润排行榜仅对有全员数据权限的用户开放。</p>}
  </ListPanelCard>;
}
