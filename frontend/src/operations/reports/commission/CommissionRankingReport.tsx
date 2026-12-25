/** 按选定期间或单日展示已确认的人员分润排行。 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CommissionRankingOrdersModal } from "./CommissionRankingOrdersModal";
import { RightOutlined } from "@ant-design/icons";
import { Card, Empty, Skeleton, Tooltip } from "antd";
import { useEffect, useMemo, useRef, useState, type ElementRef, type ReactNode } from "react";
import { reportsApi } from "../../../shared/api/reports.api";
import type { CommissionReport } from "../../../shared/api/types/reporting";
import { money } from "../../../shared/lib/format";
import { isDecimalString } from "../../../shared/lib/money";
import { useSession } from "../../../shared/state/session";
import { ErrorBanner, HelpHint, MoneyText, PermissionButton } from "../../../shared/ui";
import { ListFilterFocusScope } from "@/shared/ui/ListFilterFocus";
import type { FilterFocusTarget } from "@/shared/ui/ListFilterResetButton";
import { ListFilterBar } from "@/shared/ui/toolbar/ListFilterBar";
import { useListFilterExpansion } from "@/shared/ui/toolbar/useListFilterExpansion";
import { ListPanelCard } from "../../../shared/ui/ListPanelCard";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
import { validCommission } from "../reportValidation";
import { MonthlyAmountTrend } from "../charts/MonthlyAmountTrend";
import { reportMonthPeriod, ReportEmpty, type ReportRange, useReport } from "../shared";
import "./CommissionRankingReport.css";
import "@h5/operations/reports/commission/H5Commission.css";

type RankingProps = {
  day: string | null;
  range: ReportRange;
  teamId: number | null;
  teamName?: string;
  teamFilter: ReactNode;
  teamFocus?: FilterFocusTarget;
  clearDay: () => void;
  clearTeam?: () => void;
};

function Ranking({ day, range, teamId, teamName, teamFilter, teamFocus, clearDay, clearTeam }: RankingProps) {
  const mobile = useH5Viewport();
  const from = day ?? range.params.from;
  const to = day ?? range.params.to;
  const [selected, setSelected] = useState<{ id: number; name: string; month?: string } | null>(null);
  const [personId, setPersonId] = useState(0);
  const { expanded, onToggle } = useListFilterExpansion();
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(teamId != null ? { team_id: teamId } : {}), all_people: true, limit: 1, offset: 0 }), [from, to, teamId],
    validCommission,
  );
  useEffect(() => { setPersonId(0); setSelected(null); }, [from, to, teamId]);
  // 仅在报表更新时计算全榜名次和坐标范围，筛选不改变原始金额。
  const { all, low, high, personOptions } = useMemo(() => {
    const people = new Map((data?.people ?? []).map((person) => [person.user_id, { name: person.user_name, active: person.is_active }]));
    let low = 0;
    let high = 0;
    const all = (data?.people_summary ?? []).map((person, index) => {
      if (!people.has(person.user_id)) people.set(person.user_id, { name: person.user_name, active: true });
      const amount = isDecimalString(person.profit_base) ? Number(person.profit_base) : NaN;
      if (Number.isFinite(amount)) {
        low = Math.min(low, amount);
        high = Math.max(high, amount);
      }
      return { ...person, rank: index + 1, amount };
    });
    const personOptions = [{ value: 0, label: "全部人员" }, ...Array.from(people, ([id, person]) => ({ value: id, label: `${person.name}${person.active ? "" : "（已停用）"}` }))];
    return { all, low, high, personOptions };
  }, [data]);
  const ranked = personId === 0 ? all : all.filter((person) => person.user_id === personId);
  const person = personId ? ranked[0] : undefined;
  const period = selected?.month ? reportMonthPeriod(selected.month, { from, to }) : { from, to };
  const span = high - low || 1;
  const position = (amount: number) => (amount - low) / span * 1000;
  const zero = position(0);
  const personFocus = useRef<ElementRef<typeof ToolbarSelect>>(null);
  const personFilter = <ToolbarSelect ref={personFocus} aria-label="人员筛选" value={personId} disabled={loading || !!error}
    onChange={(value) => setPersonId(Number(value) || 0)} showSearch optionFilterProp="label"
    options={personOptions} />;
  const title = `分润排行榜 · ${day ?? "所选期间"}`;
  const help = <HelpHint label="分润排行榜">按已确认的人员分润金额从高到低排列，待调整和未配置的订单不计入。条形长度表示分润金额，零线左侧为负值。{teamId != null ? "按分润人员当前所属团队筛选。" : ""}</HelpHint>;
  const resetDay = day && <PermissionButton permission="report.read" onClick={clearDay}>查看所选期间排行</PermissionButton>;
  const empty = `${personId ? "该人员在" : ""}${day ? "当天" : "所选期间"}暂无已确认人员分润`;
  const legend = !loading && !error && !personId && ranked.length > 0 && <div className="commission-ranking-legend">
    {high > 0 && <span>正分润</span>}
    {low < 0 && <span className="commission-ranking-legend__negative">负分润</span>}
    分润金额（元）
  </div>;
  const content = <section aria-label="分润排行榜">
    {mobile ? <header className="h5-ranking-header">
      <h3 aria-label={title}>分润排行榜 · <span>{day ?? "所选期间"}{help}</span></h3>
      {day && <PermissionButton permission="report.read" type="link" onClick={clearDay} aria-label="查看所选期间排行">
        期间排行<RightOutlined aria-hidden="true" />
      </PermissionButton>}
    </header> : <div className="commission-ranking-heading">
      <h2 className="ui-card-heading" aria-label={title}>{title}{help}</h2>
      {resetDay}
      {legend}
    </div>}
    {mobile && legend}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {loading ? mobile ? <p>加载中</p> : <Skeleton active title={false} paragraph={{ rows: 3 }} /> : person ? <>
      <p><PermissionButton type="link" permission="report.read" onClick={() => setSelected({ id: personId, name: person.user_name })}>{person.user_name}</PermissionButton>
        （{person.order_count} 单） · <MoneyText value={person.profit_base} tone="auto" /> 元</p>
      {!(from && from === to) && <MonthlyAmountTrend key={personId} title="个人已确认分润月度走势" months={person.months ?? []}
        inspect={month => setSelected({ id: personId, name: person.user_name, month })} />}
    </> : ranked.length ? <ol className="commission-ranking-chart">
      {ranked.map((person) => {
        const known = Number.isFinite(person.amount);
        const end = known ? position(person.amount) : zero;
        const readout = `第 ${person.rank} 名 · ${person.user_name} · ${person.order_count} 单 · ${known ? money(person.profit_base) + " 元" : "暂无金额"}`;
        const row = <div className="commission-ranking-chart__row" tabIndex={mobile ? undefined : 0}>
          <span><PermissionButton type="link" className="report-value-link" permission="report.read" onClick={() => setSelected({ id: person.user_id, name: person.user_name })}>{person.user_name}</PermissionButton><small className="commission-ranking-chart__orders">（{person.order_count} 单）{!mobile && "："}</small></span>
          {known ? <svg role="img" aria-label={`${person.user_name} 分润 ${person.profit_base}`} viewBox="0 0 1000 24" preserveAspectRatio="none">
            <rect x={Math.min(zero, end)} y="5" width={Math.abs(end - zero)} height="14" rx="6" className={person.amount < 0 ? "commission-ranking-chart__negative" : "commission-ranking-chart__positive"} />
            <line x1={zero} x2={zero} y1="0" y2="24" className="commission-ranking-chart__zero" />
          </svg> : <span className="muted">暂无金额</span>}
          <MoneyText value={known ? person.profit_base : null} tone={mobile ? "auto" : "plain"} strong={!mobile} />
        </div>;
        return <li key={person.user_id} value={person.rank}>
          {mobile ? <><span className="analysis-rank" data-rank={person.rank} aria-label={`第 ${person.rank} 名`}>{person.rank}</span>{row}</> : <Tooltip title={readout} trigger={["hover", "focus"]}>{row}</Tooltip>}
        </li>;
      })}
    </ol> : !error && (mobile ? <ReportEmpty message={empty} range={day ? { ...range, showAll: undefined } : range} clearTeam={clearTeam} teamFocus={teamFocus} personFocus={personFocus} clearPerson={personId ? () => setPersonId(0) : undefined} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={<ReportEmpty message={empty} range={day ? { ...range, showAll: undefined } : range} clearTeam={clearTeam} teamFocus={teamFocus} personFocus={personFocus} clearPerson={personId ? () => setPersonId(0) : undefined} />} />)}
    {personId === 0 && data && ((data.pending_order_count ?? 0) > 0 || (data.unconfigured_order_count ?? 0) > 0)
      ? <p className="muted">{teamId == null ? "全部人员" : "当前团队全部人员"}：待调整 {data.pending_order_count ?? 0} 单，未配置 {data.unconfigured_order_count ?? 0} 单。</p> : null}
    {selected && <CommissionRankingOrdersModal person={selected} from={period.from} to={period.to} teamId={teamId} teamName={teamName} onClose={() => setSelected(null)} onChanged={reload} />}
  </section>;
  const filterCount = Number(teamId != null) + Number(personId !== 0);
  return mobile ? <ListPanelCard className="commission-ranking-panel" title="分润排行榜" periodControl={range.picker} primaryControl={range.toolbarAction}
    filters={<>{teamFilter}{personFilter}</>} activeFilterCount={filterCount}>
    {content}
  </ListPanelCard> : <ListFilterFocusScope>
    <Card className="commission-ranking-panel glass">
      <ListFilterBar mobile={false} periodControl={range.picker} filters={<>{teamFilter}{personFilter}</>}
        activeFilterCount={filterCount} collapseDesktopFilters expanded={expanded} onToggle={onToggle} />
      {content}
    </Card>
  </ListFilterFocusScope>;
}

export function CommissionRanking(props: RankingProps) {
  const { range, teamId, teamFilter } = props;
  const { role, ownerScope } = useSession();
  const canViewAll = role === "admin" || ownerScope === "ALL";
  if (canViewAll) return <Ranking {...props} />;
  return <ListPanelCard desktopLayout="report" className="commission-ranking-panel" title="分润排行榜" periodControl={range.picker} primaryControl={range.toolbarAction} filters={teamFilter} activeFilterCount={Number(teamId != null)} collapseDesktopFilters>
    <p className="muted">全员分润排行榜仅对有全员数据权限的用户开放。</p>
  </ListPanelCard>;
}
