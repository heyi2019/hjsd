/** 每日经营内部视图与单日分润排行联动。 */
import { Tabs } from "antd";
import { useState } from "react";
import { teamsApi } from "../../shared/api/org.api";
import { normalizeError } from "../../shared/api/client";
import { useReferenceList } from "../../shared/hooks/useReferenceList";
import { useSession } from "../../shared/state/session";
import { useBusinessPeriod } from "../../shared/state/businessPeriod";
import { ErrorBanner } from "../../shared/ui";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { CommissionRanking } from "./CommissionRankingReport";
import { DailyPnl } from "./DailyPnlReport";
import type { ReportRange } from "./shared";

export function DailyCenter({ range }: { range: ReportRange }) {
  const [activeTab, setActiveTab] = useState("daily");
  const [rankingDay, setRankingDay] = useState<string | null>(null);
  const [teamId, setTeamId] = useState<number | null>(null);
  const periodState = useBusinessPeriod();
  const { role, ownerScope, teamIds } = useSession();
  const teams = useReferenceList("teams", teamsApi.list);
  const visibleTeams = teams.items.filter((team) => (role === "admin" || ownerScope === "ALL" || teamIds.includes(team.id)));
  const selectedTeam = teamId != null && visibleTeams.some((team) => team.id === teamId) ? teamId : null;
  const day = rankingDay && (!range.params.from || rankingDay >= range.params.from) && (!range.params.to || rankingDay <= range.params.to) ? rankingDay : null;
  const rankingPickerState = {
    ...periodState,
    period: day ? { from: day, to: day } : periodState.period,
    setPeriod: (period: { from: string; to: string }) => { setRankingDay(null); periodState.setPeriod(period); },
    useCurrentPeriod: () => { setRankingDay(null); periodState.useCurrentPeriod(); },
    usePreviousPeriod: () => { setRankingDay(null); periodState.usePreviousPeriod(); },
    useAllPeriods: () => { setRankingDay(null); periodState.useAllPeriods(); },
  };
  const dailyRange: ReportRange = { ...range, picker: <BusinessPeriodPicker label="报表日期区间" state={{ ...rankingPickerState, period: periodState.period }} showAll /> };
  const rankingRange: ReportRange = { ...range, picker: <BusinessPeriodPicker label="报表日期区间" state={rankingPickerState} showAll /> };
  const teamFilter = <ToolbarSelect aria-label="团队筛选" value={selectedTeam ?? 0} loading={teams.loading}
    onChange={(value) => setTeamId(Number(value) || null)}
    options={[{ value: 0, label: "全部团队" }, ...visibleTeams.map((team) => ({ value: team.id, label: `${team.name}${team.is_active ? "" : "（已停用）"}` }))]} />;
  return <div className="ui-stack">
    <ErrorBanner error={teams.error ? normalizeError(teams.error) : null} onRetry={() => { void teams.reload().catch(() => undefined); }} retrying={teams.loading} />
    <Tabs activeKey={activeTab} onChange={setActiveTab} items={[
      { key: "daily", label: "每日明细", children: activeTab === "daily" ? <DailyPnl range={dailyRange} teamId={selectedTeam} teamFilter={teamFilter} onSelectDay={(value) => { setRankingDay(value); setActiveTab("ranking"); }} /> : null },
      { key: "ranking", label: "分润排行榜", children: activeTab === "ranking" ? <CommissionRanking range={rankingRange} teamId={selectedTeam} teamFilter={teamFilter} day={day} clearDay={() => setRankingDay(null)} /> : null },
    ]} />
  </div>;
}
