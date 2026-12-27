import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
import { H5DisclosureGroup } from "@h5/shared/ui/H5Disclosure";
import { H5AccountHeading, H5AccountSummary } from "@h5/finance/reconciliation/H5Reconciliation";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReloadOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { Descriptions, Empty, Flex, Skeleton } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import type { AccountCheckResult } from "../../shared/api/types/finance";
import { isDecimalString } from "../../shared/lib/money";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { ErrorBanner, HelpHint, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";

const fields = [
  ["opening", "期初余额"], ["inflow", "流入"], ["outflow", "流出"],
  ["transfer_in", "转入"], ["transfer_out", "转出"], ["adjustment", "余额校准"],
  ["calculated_balance", "推算余额"], ["system_balance", "系统余额"], ["difference", "差额"],
] as const;

const detailFields = fields.filter(([key]) => key !== "system_balance");

const explanation = "仅核对系统内流水与余额。实际余额有差异时，可在新增对账中校准。";

export function AccountCheckPanel({ active, onAccount, onTransferRepaired }: {
  active: boolean;
  onAccount?: (account: { id: number; name: string; start: string; end: string }) => void;
  onTransferRepaired?: () => void;
}) {
  const mobile = useH5Viewport();
  const request = useRecoverableQuery(active);
  const [data, setData] = useState<AccountCheckResult>();
  const [error, setError] = useState<NormalizedError | null>(null);
  const reload = useCallback(async () => {
    const token = request.start();
    setData(undefined);
    setError(null);
    try {
      const result = await reconciliationsApi.internalCheck();
      if (!result?.start || !result.as_of || !Array.isArray(result.items) || !result.items.every(row =>
        row?.pool_name && Number.isSafeInteger(row.pool_id) && Number.isSafeInteger(row.flow_count)
        && typeof row.matched === "boolean" && Array.isArray(row.invalid_transfer_flows)
        && fields.every(([key]) => isDecimalString(row[key])))) throw new Error("账户核对数据不完整");
      if (request.isCurrent(token)) setData(result);
    } catch (err) {
      if (!request.isCurrent(token)) return;
      request.onFailure(token, err, reload);
      setError(normalizeError(err));
    }
  }, [request]);
  useEffect(() => { if (active) void reload(); }, [active, reload]);
  const loading = !active || (!data && !error);
  const period = active && data && `${data.start} 至 ${data.as_of}`;
  const check = <PermissionButton permission="reconciliation.read" type={mobile ? "link" : "default"}
    icon={<ReloadOutlined aria-hidden />} loading={loading} onClick={reload}>重新核对</PermissionButton>;
  const content = <>
    <ErrorBanner error={error} />
    {loading && <Skeleton active title={false} paragraph={{ rows: mobile ? 2 : 3 }} />}
    {active && data && <Flex vertical gap={0}>
      {mobile && period && <H5AccountHeading period={period} count={data.items.length} />}
      {data.items.length === 0 ? (mobile ? "暂无可见账户" : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可见账户" />) : <>
        {!mobile && <div className="account-check__columns" aria-hidden="true">
          <span>资金账户</span><span>系统余额（元）</span><span>核对状态</span><span>流水笔数</span>
        </div>}
        <H5DisclosureGroup mobile={mobile} ghost={mobile} items={data.items.map(row => ({
          key: String(row.pool_id),
          label: mobile ? <H5AccountSummary row={row} /> : <Flex className="account-check__row" align="center" wrap gap="small">
            <strong>{row.pool_name}</strong>
            <MoneyText value={row.system_balance} />
            <StatusTag status={row.matched ? "MATCHED" : "OPEN"} color={row.matched ? "success" : "warning"} label={row.matched ? "账内一致" : "需核查"} />
            <span className="muted">{row.flow_count} 笔流水</span>
          </Flex>,
          children: <>
            {mobile ? <dl className="h5-check-values">{detailFields.map(([key, label]) =>
              <div key={key}><dt>{label}</dt><dd><MoneyText value={row[key]} /></dd></div>)}</dl> :
            <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }} items={detailFields.map(([key, label]) =>
              ({ key, label, children: <MoneyText value={row[key]} /> }))} />}
            {onAccount && <button type="button" className="funds-detail-link" onClick={() => onAccount({ id: row.pool_id, name: row.pool_name, start: data.start, end: data.as_of })}>查看此账户对账记录</button>}
            {row.invalid_transfer_flows.length > 0 && <p className="account-check__warning">划转配对异常：{row.invalid_transfer_flows.map((number, index) => <span key={number}>{index > 0 && "、"}
              <CashflowRecordLink number={number} poolId={row.pool_id} poolName={row.pool_name}
                onTransferRepaired={onTransferRepaired ?? reload} /></span>)}</p>}
          </>,
        }))} />
      </>}
    </Flex>}
  </>;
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
