import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
import { H5DisclosureGroup } from "@h5/shared/ui/H5Disclosure";
import { H5AccountHeading, H5AccountSummary } from "@h5/finance/reconciliation/H5Reconciliation";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReloadOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { Collapse, Descriptions, Empty, Flex, Skeleton } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { readAccountCheck } from "./accountCheckEntry";
import type { AccountCheckResult } from "../../shared/api/types/finance";
import { hundredths, isDecimalString } from "../../shared/lib/money";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { ErrorBanner, HelpHint, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";

const fields = [
  ["opening", "期初余额"], ["inflow", "流入"], ["outflow", "流出"],
  ["transfer_in", "转入"], ["transfer_out", "转出"], ["adjustment", "余额校准"],
  ["calculated_balance", "推算余额"], ["system_balance", "系统余额"], ["difference", "差额"],
] as const;

const detailFields = fields.filter(([key]) => key !== "system_balance");

function detailTone(key: string, value: string) {
  if (hundredths(value) === 0n) return "plain";
  if (key === "inflow" || key === "transfer_in") return "income";
  if (key === "outflow" || key === "transfer_out") return "expense";
  return "plain";
}

const explanation = "仅核对系统内流水与余额。实际余额有差异时，可在新增对账中校准。";

export function AccountCheckPanel({ active, onAccount, onTransferRepaired, onSettled }: {
  active: boolean;
  onSettled?: (ready: true) => void;
  onAccount?: (account: { id: number; name: string; start: string; end: string }) => void;
  onTransferRepaired?: () => void;
}) {
  const mobile = useH5Viewport();
  const request = useRecoverableQuery(active);
  const [data, setData] = useState<AccountCheckResult>();
  const [error, setError] = useState<NormalizedError | null>(null);
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<string>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(async () => {
    const token = request.start();
    setRefreshing(true);
    setError(null);
    try {
      const result = await readAccountCheck();
      if (!result?.start || !result.as_of || !Array.isArray(result.items) || !result.items.every(row =>
        row?.pool_name && Number.isSafeInteger(row.pool_id) && Number.isSafeInteger(row.flow_count)
        && typeof row.matched === "boolean" && Array.isArray(row.invalid_transfer_flows)
        && fields.every(([key]) => isDecimalString(row[key])))) throw new Error("账户核对数据不完整");
      if (request.isCurrent(token)) setData(result);
    } catch (err) {
      if (!request.isCurrent(token)) return;
      request.onFailure(token, err, reload);
      setData(undefined);
      setError(normalizeError(err));
    } finally {
      if (request.isCurrent(token)) {
        setRefreshing(false);
        // 与核对结果或错误一起提交，避免列表骨架晚一帧出现。
        onSettled?.(true);
      }
    }
  }, [request, onSettled]);
  useEffect(() => { if (active) void reload(); }, [active, reload, revision]);
  function afterRepair() {
    onTransferRepaired?.();
    setRevision(value => value + 1);
  }
  const loading = !active || (!data && !error);
  const period = active && data && `${data.start} 至 ${data.as_of}`;
  const check = <PermissionButton permission="reconciliation.read" type={mobile ? "link" : "default"}
    icon={<ReloadOutlined aria-hidden />} loading={loading || refreshing} onClick={reload}>重新核对</PermissionButton>;
  function renderRows(data: AccountCheckResult) {
    const query = keyword.trim().toLowerCase();
    const rows = mobile ? data.items : data.items.filter(row =>
      row.pool_name.toLowerCase().includes(query) && (!status || row.matched === (status === "matched"))
    ).sort((a, b) => Number(a.matched) - Number(b.matched));
    if (!rows.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的账户" />;
    const items = rows.map(row => ({
      key: String(row.pool_id),
      label: mobile ? <H5AccountSummary row={row} /> : <Flex className="account-check__row" align="center" wrap gap="small">
        <strong>{row.pool_name}</strong>
        <span className={(hundredths(row.system_balance) ?? 0n) < 0n ? "account-check__negative" : undefined}>
          <MoneyText value={row.system_balance} />
        </span>
        <StatusTag status={row.matched ? "MATCHED" : "OPEN"} color={row.matched ? "success" : "warning"} label={row.matched ? "账内一致" : "需核查"} />
        <span className="muted">{row.flow_count} 笔流水{row.invalid_transfer_flows.length > 0 &&
          <strong className="account-check__invalid">划转异常 {row.invalid_transfer_flows.length} 笔</strong>}</span>
      </Flex>,
      children: <>
        {mobile ? <dl className="h5-check-values">{detailFields.map(([key, label]) =>
          <div key={key}><dt>{label}</dt><dd><MoneyText value={row[key]} /></dd></div>)}</dl> :
        <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }} items={detailFields.map(([key, label]) =>
          ({ key, label, children: <MoneyText value={row[key]} tone={detailTone(key, row[key])} /> }))} /> }
        {onAccount && <button type="button" className="funds-detail-link" data-check-pool={mobile ? undefined : row.pool_id} onClick={() => onAccount({ id: row.pool_id, name: row.pool_name, start: data.start, end: data.as_of })}>查看此账户对账记录</button>}
        {row.invalid_transfer_flows.length > 0 && <p className="account-check__warning">划转配对异常：{row.invalid_transfer_flows.map((number, index) => <span key={number}>{index > 0 && "、"}
          <CashflowRecordLink number={number} poolId={row.pool_id} poolName={row.pool_name}
            copyLabel={mobile ? undefined : "流水号"} onTransferRepaired={mobile ? onTransferRepaired ?? reload : afterRepair} /></span>)}</p>}
      </>,
    }));
    return mobile ? <H5DisclosureGroup mobile ghost items={items} /> :
      <Collapse items={items} activeKey={expanded} onChange={setExpanded} />;
  }
  const total = data?.items.length ?? 0;
  const matched = data?.items.filter(row => row.matched).length ?? 0;
  const content = <div aria-busy={refreshing} ref={node => { if (node) node.inert = refreshing; }}>
    <ErrorBanner error={error} />
    {loading && <Skeleton active title={false} paragraph={{ rows: mobile ? 2 : 3 }} />}
    {active && data && <Flex vertical gap={0}>
      {mobile && period && <H5AccountHeading period={period} count={data.items.length} />}
      {data.items.length === 0 ? (mobile ? "暂无可见账户" : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可见账户" />) : <>
        {!mobile && <DesktopToolbar className="account-check__tools" criteria={<>
          <SearchField aria-label="核对账户搜索" placeholder="搜索账户名称" allowClear value={keyword} onChange={event => setKeyword(event.target.value)} />
          <ToolbarSelect aria-label="自动核对状态" placeholder="全部核对状态" allowClear value={status} onChange={setStatus}
            options={[{ value: "review", label: "需核查" }, { value: "matched", label: "账内一致" }]} />
          <Flex wrap gap="small">
            <span>账户总数 {total}</span><span>账内一致 {matched}</span>
            <strong className={total > matched ? "account-check__invalid" : undefined}>需核查 {total - matched}</strong>
          </Flex>
        </>} />}
        {!mobile && <div className="account-check__columns" aria-hidden="true">
          <span>资金账户</span><span>系统余额（元）</span><span>核对状态</span><span>流水笔数</span>
        </div>}
        {renderRows(data)}
      </>}
    </Flex>}
  </div>;
  if (mobile) return <ListPanelCard className="account-check-panel" title="账户自动核对">
    <section className="h5-account-check">
      <div className="h5-finance-heading">
        <h2 aria-label="账户自动核对"><SafetyCertificateOutlined aria-hidden /><HelpHint label="账户自动核对" text="账户自动核对">{explanation}</HelpHint></h2>
        {check}
      </div>
      {content}
    </section>
  </ListPanelCard>;
  const heading = <div className="account-check__heading">
    <h2 className="ui-card-heading" aria-label="账户自动核对"><HelpHint label="账户自动核对" text="账户自动核对">{explanation}</HelpHint></h2>
    {period && <span>{period}</span>}
  </div>;
  return <ListCard className="account-check-panel" title={heading} size="small" extra={check}>{content}</ListCard>;
}
