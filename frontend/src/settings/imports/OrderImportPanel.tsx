import { Alert, Typography } from "antd";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { Select, HelpHint, PermissionButton } from "@/shared/ui";
import { useSession } from "@/shared/state/session";
import { OrderImportHistory } from "./OrderImportHistory";
import { OrderImportOptions } from "./OrderImportOptions";
import { OrderImportPreview } from "./OrderImportPreview";
import { ImportActions, ImportFile, ImportSteps } from "./ImportControls";
import { useOrderImport } from "./useOrderImport";
import "./OrderImportPanel.css";

export function OrderImportPanel({ templateOnly = false }: { templateOnly?: boolean } = {}) {
  const { dataOwnerKey } = useSession();
  return <OrderImportWorkspace templateOnly={templateOnly} key={dataOwnerKey} />;
}

function OrderImportWorkspace({ templateOnly }: { templateOnly: boolean }) {
  const mobile = useH5Viewport();
  const { arrange, view: listView } = useListViewColumns("ORDER_IMPORT_HISTORY", !mobile && !templateOnly);
  const state = useOrderImport(!templateOnly, mobile, listView?.page_size ?? 10);
  const { pools, poolId, changePool, file, mode, previousPreview, result, error, previewing, executing,
    downloading, revertingId, blocked, changeFile, download, check, execute } = state;
  const templateControls = <OrderImportOptions state={state} mobile={mobile} templateOnly={templateOnly} />;
  if (templateOnly) return <ListCard className="order-import-panel settings-record-card" title={mobile ? undefined : "导入模板"}>{templateControls}</ListCard>;
  const preview = state.preview ?? previousPreview;
  const historyContent = <OrderImportHistory state={state} mobile={mobile} arrange={arrange} />;
  const instructions = <div>回收价仅回收可填，提号价仅提号可填，代挂利润仅代挂可填，其他业务类型对应列必须留空。已售订单填写售卖时间、售卖操作人；回收和提号须填售出金额，代挂售出金额选填、代挂利润必填（可为 0）。收入、支出用于登记订单台账的资金收支，不重复填写主表买卖收支和返点；买号返点、卖号返点单独填写。四项金额空白或 0 不入账，使用主表资金账户。有金额时须填写对应的收入时间、支出时间、买号返点时间或卖号返点时间，支持 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss，仅填日期时按当天 00:00 入账并预览；无金额时对应时间留空。收入操作人、支出操作人、买号返点操作人、卖号返点操作人可分别下拉选择姓名，留空沿用入库操作人。{mode === "details" && "主表按基础信息、入库、出库、资金收支、返点分组；新版从第 3 行填写，明细表的主表行号按实际 Excel 行号填写。"}</div>;
  return <>
    <ListCard className={mobile ? "order-import-panel settings-record-card h5-order-import" : "order-import-panel settings-record-card"} headingLevel={2} title={<><HelpHint label="订单导入" text="订单导入">支持 CSV 和 XLSX；主表含库存列时会创建并关联库存，状态按售出信息自动判断。已有订单可选择补库存，预检通过后再导入。代挂订单填写代挂利润；回收、提号利润根据订单收入和支出自动计算，不填写代挂利润。订单号和库存编号在预检时自动生成。</HelpHint></>}>
      <div className="ui-stack">
        <ImportSteps file={file} ready={!blocked} done={!!result} />
        {mobile ? <H5Disclosure summary={<><H5SettingsIcon name="note" size={17} />文件填写说明</>} className="order-import-guide">{instructions}</H5Disclosure> : instructions}
        <div className="import-layout">
        <div className="ui-stack import-setup">
        {templateControls}
        <div className="ui-stack order-import-account">
          <span>{mobile ? <>主表资金账户<span>（生成收支时必选）</span></> : "主表资金账户（生成收支时必选）"}</span>
          <Select prefix={mobile ? <H5SettingsIcon name="wallet" size={19} /> : undefined}
            aria-label="主表资金账户" placeholder="请选择资金账户" allowClear
            disabled={executing || pools.loading} loading={pools.loading} value={poolId} onChange={changePool}
            options={activePoolList(pools.items).map(pool => ({ value: pool.id, label: pool.name }))} />
          {Boolean(pools.error) && <Typography.Link onClick={() => void pools.reload().catch(() => undefined)}>账户加载失败，重新加载</Typography.Link>}
        </div>
        <div className="import-source">
          <PermissionButton permission="order.import" icon={mobile && <H5SettingsIcon name="download" size={16} />}
            onClick={download} loading={downloading} disabled={executing}>下载导入模板</PermissionButton>
          <ImportFile subject="订单" csv file={file} disabled={executing} change={changeFile} />
        </div>
        </div>
        <div className="ui-stack import-preview">
          {preview ? <OrderImportPreview state={state} preview={preview} /> :
            !result && <div className="import-empty">选择订单文件并预检后，在这里核对导入明细</div>}
        </div></div>
        {error && <Alert type="error" showIcon message={error} />}
        <ImportActions permission="order.import" previewing={previewing} executing={executing}
          canCheck={!!file && !pools.loading && revertingId === null} ready={!blocked && revertingId === null}
          check={check} execute={execute} />
        {result && <Alert type="success" showIcon message={`导入完成：新建 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`} description={<span>库存新增 {result.inventories_created}；操作新增 {result.events_created}、匹配 {result.events_matched}；资金新增 {result.cashflows_created}、匹配 {result.cashflows_matched}；返点新增 {result.rebates_created}、更新 {result.rebates_updated}。{result.cashflows_renumbered.length > 0 && <> 流水编号对应：{result.cashflows_renumbered.map((item) => `${item.source} → ${item.current}`).join("、")}。</>}</span>} />}
        {!mobile && <>
          <Typography.Title level={3} className="ui-section-heading">导入记录</Typography.Title>
          {historyContent}
        </>}
      </div>
    </ListCard>
    {mobile && <ListCard className="order-import-panel settings-record-card h5-order-history" headingLevel={3}
      title="导入记录" role="region" aria-label="导入记录">
      {historyContent}
    </ListCard>}
  </>;
}
