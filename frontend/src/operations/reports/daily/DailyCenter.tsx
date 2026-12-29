import { PageLoading } from "@/shared/ui/PageLoading";
/** 每日经营内部视图与单日分润排行联动。 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { Tabs } from "antd";
import { Suspense, useRef, useState, type ElementRef } from "react";
import { teamsApi } from "../../../shared/api/org.api";
import { normalizeError } from "../../../shared/api/client";
import { useReferenceList } from "../../../shared/hooks/useReferenceList";
import { useSession } from "../../../shared/state/session";
import { useBusinessPeriod } from "../../../shared/state/businessPeriod";
import { ErrorBanner } from "../../../shared/ui";
import { BusinessPeriodPicker } from "../../../shared/ui/BusinessPeriodPicker";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
import { CommissionRanking } from "../commission/CommissionRankingReport";
import { AnalysisReport } from "../../reportEntry";
import { DailyPnl } from "./DailyPnlReport";
import type { ReportRange } from "../shared";

export function DailyCenter({ range }: { range: ReportRange }) {
  if (import.meta.env.MODE === "guest") return <DailyPnl range={range} teamId={null} teamFilter={null} />;
  return <TeamDailyCenter range={range} />;
}

function TeamDailyCenter({ range }: { range: ReportRange }) {
  const mobile = useH5Viewport();
  const [activeTab, setActiveTab] = useState("daily");
  const [rankingDay, setRankingDay] = useState<string | null>(null);
  const [teamId, setTeamId] = useState<number | null>(null);
  const periodState = useBusinessPeriod();
  const { role, ownerScope, teamIds, can } = useSession();
  const teams = useReferenceList("teams", teamsApi.list);
  const visibleTeams = teams.items.filter((team) => (role === "admin" || ownerScope === "ALL" || teamIds.includes(team.id)));
  const team = visibleTeams.find(item => item.id === teamId);
  const selectedTeam = team?.id ?? null;
  const showPerformance = can("report.performance.read") && can("finance.read");
  const day = rankingDay && (!range.params.from || rankingDay >= range.params.from) && (!range.params.to || rankingDay <= range.params.to) ? rankingDay : null;
  const clearRankingDay = () => setRankingDay(null);
  const dailyRange: ReportRange = {
    ...range,
    showAll: range.showAll && (() => { clearRankingDay(); range.showAll?.(); }),
    picker: <BusinessPeriodPicker showPresetsOutsideFilter label="报表日期区间" state={periodState} onSelect={clearRankingDay} />,
  };
  const rankingRange: ReportRange = day ? { ...dailyRange, params: { from: day, to: day }, picker: <BusinessPeriodPicker showPresetsOutsideFilter label="报表日期区间"
    state={{ ...periodState, period: { from: day, to: day } }} onSelect={clearRankingDay} /> } : dailyRange;
  const teamFocus = useRef<ElementRef<typeof ToolbarSelect>>(null);
  const teamFilter = (dailyView: boolean) => <><ToolbarSelect ref={(activeTab === "daily") === dailyView ? teamFocus : undefined} aria-label="团队筛选" value={selectedTeam ?? 0} loading={teams.loading}
    onChange={(value) => setTeamId(Number(value) || null)}
    options={[{ value: 0, label: "全部团队" }, ...visibleTeams.map((team) => ({ value: team.id, label: `${team.name}${team.is_active ? "" : "（已停用）"}` }))]} />{selectedTeam != null && <span className="muted">{dailyView ? "按订单负责人筛选" : "按分润人员筛选"}</span>}</>;
  const clearTeam = selectedTeam == null ? undefined : () => setTeamId(null);
  const daily = <DailyPnl range={dailyRange}
    teamId={selectedTeam} teamName={team?.name} teamFilter={teamFilter(true)} teamFocus={teamFocus} onClearTeam={clearTeam} onSelectDay={(value) => { setRankingDay(value); setActiveTab("ranking"); }} />;
  const ranking = activeTab === "ranking" && <CommissionRanking range={rankingRange}
    teamId={selectedTeam} teamName={team?.name} teamFilter={teamFilter(false)} teamFocus={teamFocus} clearTeam={clearTeam} day={day} clearDay={() => setRankingDay(null)} />;
  const performance = activeTab === "performance" && showPerformance && <div className="ui-stack">
    <Suspense fallback={<PageLoading />}>
      <AnalysisReport dimension="ranking"
        titleOverride={day ? `业绩排行榜 · ${day}` : "业绩排行榜"} range={rankingRange}
        teamId={selectedTeam} teamName={team?.name} teamFilter={teamFilter(false)} />
    </Suspense>
  </div>;
  const rankingScope = activeTab !== "daily" && <div aria-label="当前排行范围">
      {day ?? ((range.params.from || range.params.to) ? `${range.params.from ?? "起始"} 至 ${range.params.to ?? "今天"}` : "全部期间")}
      {" · "}{visibleTeams.find(team => team.id === selectedTeam)?.name ?? "全部团队"}
      {selectedTeam != null && "（按分润人员）"}
      {activeTab === "performance" && day && <PermissionButton permission="report.performance.read" type="link"
        onClick={clearRankingDay}>查看所选期间排行</PermissionButton>}
    </div>;
  return <div className="ui-stack">
    <ErrorBanner error={teams.error ? normalizeError(teams.error) : null} onRetry={() => { void teams.reload().catch(() => undefined); }} retrying={teams.loading} />
    <Tabs className={mobile ? "report-subtabs" : undefined} activeKey={activeTab} onChange={setActiveTab} items={[
      { key: "daily", label: "每日明细", children: daily },
      { key: "ranking", label: "分润排行榜", children: activeTab === "ranking" && <div className="ui-stack">{rankingScope}{ranking}</div> },
      ...(showPerformance ? [{ key: "performance", label: "业绩排行榜", children: activeTab === "performance" && <div className="ui-stack">{rankingScope}{performance}</div> }] : []),
     ]} />
  </div>;
}
