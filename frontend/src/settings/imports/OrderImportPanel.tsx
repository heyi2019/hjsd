/** 统一导入工作区：订单、工作室运营与历史工资导入共用本目录，由 panelRegistry 的 ImportWorkspace 按页签装载。 */
import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { useMemo, useState } from "react";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import type { ColumnsType } from "antd/es/table";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { activePoolList } from "../../shared/lib/referenceOptions";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { Alert, Checkbox, Radio, Space, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import type { EditableDetail, EditableEvent, ImportHistory, ImportRow, ImportSection } from "../../shared/api/orderImport.api";
import { Select, ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton } from "../../shared/ui";
import { OrderImportFinancePreview } from "./OrderImportFinancePreview";
import { OrderImportRowEditor } from "./OrderImportRowEditor";
import { OrderImportTemplate } from "./OrderImportTemplate";
import { useSession } from "../../shared/state/session";
import { useOrderImport } from "./useOrderImport";
import "./OrderImportPanel.css";

const SECTION_OPTIONS: { label: string; value: ImportSection }[] = [
  { label: "订单详情", value: "details" },
  { label: "操作明细", value: "events" },
  { label: "资金明细", value: "cashflows" },
  { label: "返点明细", value: "rebates" },
];
const ACTION_LABEL: Record<ImportRow["action"], string> = { create: "新建", update: "更新", inventory: "补库存", skip: "跳过", error: "有错误" };


function ImportDetailErrors({ errors }: { errors: { sheet: string; row?: number | null; message: string }[] }) {
  const [paging, setPaging] = useState({ errors, page: 1 });
  const page = paging.errors === errors ? paging.page : 1;
  const pageSize = 20;
  const offset = (page - 1) * pageSize;
  return <section className="ui-stack" aria-label="预检明细错误">
    {errors.length > pageSize && <Typography.Text strong>共 {errors.length} 条明细错误</Typography.Text>}
    {errors.slice(offset, offset + pageSize).map((item, index) =>
      <Alert key={offset + index} type="error" message={item.sheet + (item.row ? " 第 " + item.row + " 行" : "") + "：" + item.message} />
    )}
    {errors.length > pageSize && <ListPagination aria-label="预检明细错误分页" current={page} pageSize={pageSize}
      total={errors.length} showSizeChanger={false} onChange={next => setPaging({ errors, page: next })} />}
  </section>;
}

export function OrderImportPanel({ templateOnly = false }: { templateOnly?: boolean } = {}) {
  const { dataOwnerKey } = useSession();
  return <OrderImportWorkspace templateOnly={templateOnly} key={dataOwnerKey} />;
}

function OrderImportWorkspace({ templateOnly }: { templateOnly: boolean }) {
  const mobile = useH5Viewport();
  const { arrange, view: listView } = useListViewColumns("ORDER_IMPORT_HISTORY", !mobile && !templateOnly);
  const {
    pools, poolId, changePool, mapping, applyPreset, file, mode, sections, existing, preview: checkedPreview, previousPreview, result, error, previewing, executing, downloading,
    history, historyTotal, historyPage, historyPageSize, changeHistoryPage,
    historyError, historyUnavailable, historyLoading, refreshHistory, revertingId, blocked,
    changeMode, changeSections, changeExisting, changeFile, download, check, applyEdit, execute, revert,
  } = useOrderImport(!templateOnly, mobile, listView?.page_size ?? 10);
  const preview = checkedPreview ?? previousPreview;
  const columns: ColumnsType<ImportHistory> = [
    { title: "导入时间", dataIndex: "imported_at", render: (value: string) => formatDateTimeMinute(value) },
    { title: "文件", dataIndex: "file_name" },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", render: operatorDisplayName },
    { title: "处理结果", key: "result", render: (_, row) => `新建 ${row.created} · 更新 ${row.updated} · 跳过 ${row.skipped}` },
    { title: "状态", key: "status", render: (_, row) => row.status === "reverted" ? "已撤回" : "已导入" },
    { title: "操作", key: "actions", render: (_, row) => row.reversible ? <ConfirmButton
      permission="order.import.revert"
      title="确认撤回本次导入？"
      description="本次导入生成的数据将撤回；后续发生变更的记录不能直接撤回。"
      okText="确认撤回"
      disabled={executing || revertingId !== null || historyLoading}
      onConfirm={() => revert(row.id)}
    >撤回</ConfirmButton> : <Typography.Text type="secondary">{row.status === "reverted" ? "—" : row.reason || "不可撤回"}</Typography.Text> },
  ];
  const orderNumbers = useMemo(
    () => new Map(preview?.rows.map(row => [String(row.row), row.order_no])),
    [preview?.rows],
  );
  const errorsFor = useMemo(() => {
    const sheets = new Map<string, Map<number, string[]>>();
    for (const { sheet, row, message } of preview?.detail_errors ?? []) {
      if (row == null) continue;
      const rows = sheets.get(sheet) ?? new Map<number, string[]>();
      const messages = rows.get(row) ?? [];
      messages.push(message);
      rows.set(row, messages);
      sheets.set(sheet, rows);
    }
    return (sheet: string, row: number) => sheets.get(sheet)?.get(row) ?? [];
  }, [preview?.detail_errors]);
  const mobileSetup = mobile && !templateOnly;
  const templateControls = <div className="ui-stack order-import-options">
        <Space wrap className="order-import-scope">
          <span>{mobileSetup ? "导入范围" : "导入范围："}</span>
          <Radio.Group value={mode} disabled={executing || existing === "inventory"} onChange={(event) => changeMode(event.target.value)}>
            <Radio value="ledger">订单关键信息</Radio>
            <Radio value="details">带详情导入</Radio>
          </Radio.Group>
        </Space>
        {mode === "details" && <Checkbox.Group options={SECTION_OPTIONS} value={sections} disabled={executing} onChange={(values) => changeSections(values as ImportSection[])} />}
        <Space wrap className="order-import-existing">
          <span>{mobileSetup ? "已有订单" : "已有订单："}</span>
          <Radio.Group value={existing} disabled={executing} onChange={(event) => changeExisting(event.target.value)}>
            <Radio value="skip">跳过已有订单</Radio>
            <Radio value="update">更新已有订单</Radio>
            <Radio value="inventory">已有订单补库存</Radio>
          </Radio.Group>
        </Space>
        <OrderImportTemplate expanded={templateOnly} preset={{ mode, sections, existing, mapping }} apply={applyPreset}
          disabled={executing || revertingId !== null} />
  </div>;
  if (templateOnly) return <ListCard className="order-import-panel settings-record-card" title={mobile ? undefined : "导入模板"}>{templateControls}</ListCard>;
  const historyContent = <>
    <ErrorBanner error={historyError ? { message: historyError } : null} onRetry={historyUnavailable ? () => void refreshHistory() : undefined} retrying={historyLoading} />
    <DataTable<ImportHistory> loadFailed={historyUnavailable} className="settings-summary-records" h5Summary={["file_name", "imported_at", "status"]}
      size="small" rowKey={(row) => String(row.id)} rows={history} loading={historyLoading}
      controlledPaging page={historyPage} pageSize={historyPageSize} total={historyTotal} onPageChange={changeHistoryPage}
      emptyText={historyUnavailable ? "导入记录不可用，请重新加载" : "暂无导入记录"} scroll={mobile ? { x: 820 } : undefined} columns={arrange(columns)} />
  </>;
  const currentStep = !file ? 0 : blocked && !result ? 1 : 2;
  const instructions = <div>回收价仅回收可填，提号价仅提号可填，代挂利润仅代挂可填，其他业务类型对应列必须留空。已售订单填写售卖时间、售卖操作人；回收和提号须填售出金额，代挂售出金额选填、代挂利润必填（可为 0）。收入、支出用于登记订单台账的资金收支，不重复填写主表买卖收支和返点；买号返点、卖号返点单独填写。四项金额空白或 0 不入账，使用主表资金账户。有金额时须填写对应的收入时间、支出时间、买号返点时间或卖号返点时间，支持 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss，仅填日期时按当天 00:00 入账并预览；无金额时对应时间留空。收入操作人、支出操作人、买号返点操作人、卖号返点操作人可分别下拉选择姓名，留空沿用入库操作人。{mode === "details" && "主表按基础信息、入库、出库、资金收支、返点分组；新版从第 3 行填写，明细表的主表行号按实际 Excel 行号填写。"}</div>;
  return <>
    <ListCard className={mobile ? "order-import-panel settings-record-card h5-order-import" : "order-import-panel settings-record-card"} headingLevel={2} title={<><HelpHint label="订单导入" text="订单导入">支持 CSV 和 XLSX；主表含库存列时会创建并关联库存，状态按售出信息自动判断。已有订单可选择补库存，预检通过后再导入。代挂订单填写代挂利润；回收、提号利润根据订单收入和支出自动计算，不填写代挂利润。订单号和库存编号在预检时自动生成。</HelpHint></>}>
      <div className="ui-stack">
        {mobile ? <>
          <ol className="order-import-steps" aria-label="导入进度">
            {["选择文件", "预检文件", result ? "导入完成" : "确认导入"].map((label, index) =>
              <li key={index} aria-current={index === currentStep ? "step" : undefined}
                data-complete={index < currentStep || Boolean(result)}>
                <span aria-hidden>{index < currentStep || result ? "✓" : index + 1}</span>{label}
              </li>)}
          </ol>
          <H5Disclosure summary={<><H5SettingsIcon name="note" size={17} />文件填写说明</>} className="order-import-guide">{instructions}</H5Disclosure>
        </> : instructions}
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
        <Space wrap className="order-import-actions">
          <PermissionButton permission="order.import" icon={mobile && <H5SettingsIcon name="download" size={16} />}
            onClick={download} loading={downloading} disabled={executing}>下载导入模板</PermissionButton>
          <label>
            <span className="order-import-file ui-file-picker">
              <span className="order-import-file__button" aria-hidden="true">
                {mobile && <H5SettingsIcon name="upload" size={16} />}选择文件
              </span>
              {!mobile && <span className="order-import-file__name" aria-hidden="true">{file?.name ?? "尚未选择"}</span>}
              <input aria-label="选择订单文件" type="file" accept=".csv,.xlsx" disabled={executing} onChange={(event) => changeFile(event.target.files?.[0] ?? null)} />
            </span>
          </label>
          {mobile && file && <span className="order-import-file__name">{file.name}</span>}
          <PermissionButton permission="order.import" icon={mobile && <H5SettingsIcon name="inspect" size={16} />}
            onClick={check} loading={previewing} disabled={!file || pools.loading || executing || revertingId !== null}>预检文件</PermissionButton>
          <PermissionButton permission="order.import" type="primary" icon={mobile && <H5SettingsIcon name="check" size={16} />}
            onClick={execute} loading={executing} disabled={blocked || previewing || revertingId !== null}>确认导入</PermissionButton>
        </Space>
        {error && <Alert type="error" showIcon message={error} />}
        </div>
        <div className="ui-stack import-preview">
        {!preview && <div className="import-empty">选择订单文件并预检后，在这里核对导入明细</div>}
        {preview && <>
          <Alert type={blocked ? "warning" : "info"} showIcon message={previousPreview ? "当前显示上次预览，请重新预检后再导入" : blocked ? (preview.choices ? "预检发现问题，可修改预览中开放的字段后重新预检" : "预检发现问题，请修正文件后重新预检") : "预检完成，确认后执行导入"} description="预检后仍会在写入时校验业务状态；如果资料变化或明细来源不完整，整批不会写入。" />
          {preview.detail_errors.length > 0 && <ImportDetailErrors errors={preview.detail_errors} />}
          <DataTable<ImportRow> h5Summary={["position", "order_no", "stock_no", "action", "issues"]}
            size="small" rowKey={(row) => `${row.sheet}-${row.row}`} rows={preview.rows} pageSize={20} scroll={{ x: 700 }} columns={[
            { title: "位置", key: "position", render: (_, row) => <Space wrap>
              {`${row.sheet} 第 ${row.row} 行`}
              {row.edit_index !== undefined && row.values && <OrderImportRowEditor
                index={row.edit_index} row={row} values={row.values} choices={preview.choices ?? {}}
                disabled={executing || previewing} onApply={applyEdit} />}
            </Space> },
            { title: "订单号", dataIndex: "order_no" },
            { title: "库存编号", dataIndex: "stock_no", render: (value) => value || "—" },
            { title: "处理", key: "action", render: (_, row) => <Space direction="vertical" size={2}>
              {!row.order_no && !row.errors.length ? "待预检" : ACTION_LABEL[row.action]}
              {row.values && <Typography.Text type="secondary">{Object.entries(row.values)
                .filter(([, value]) => value.trim().length > 0)
                .map(([field, value]) => `${field} ${value}`).join(" · ")}</Typography.Text>}
            </Space> },
            { title: "问题与提示", key: "issues", render: (_, row) => <Space direction="vertical" size={4}>{row.errors.map((item, i) => <Typography.Text type="danger" key={`e${i}`}>{item}</Typography.Text>)}{row.warnings.map((item, i) => <Typography.Text type="secondary" key={`w${i}`}>{item}</Typography.Text>)}</Space> },
          ]} />
          {!!preview.editable_events?.length && <>
            <Typography.Title level={4}>操作明细</Typography.Title>
            <DataTable<EditableEvent> size="small" rowKey="edit_index" rows={preview.editable_events}
              pageSize={20}
              h5Summary={["event_no", "action", "date", "edit"]} scroll={{ x: 860 }} columns={[
                { title: "事件号", dataIndex: "event_no" },
                { title: "动作", dataIndex: "action" },
                { title: "金额", dataIndex: "amount" },
                { title: "动作日期", key: "date", render: (_, row) => row.values["动作时间"] || "—" },
                { title: "操作人", key: "operator", render: (_, row) => row.values["操作人"] || "—" },
                { title: "备注", key: "note", render: (_, row) => row.values["备注"] || "—" },
                { title: "操作", key: "edit", render: (_, row) => <OrderImportRowEditor
                  index={`events:${row.edit_index}`} values={row.values} choices={preview.choices ?? {}}
                  row={{ row: row.row, errors: errorsFor(row.sheet, row.row) }}
                  disabled={executing || previewing} onApply={applyEdit} /> },
              ]} />
          </>}
          <OrderImportFinancePreview preview={preview} errorsFor={errorsFor} disabled={executing || previewing} onApply={applyEdit} />
          {!!preview.editable_details?.length && <>
            <Typography.Title level={4}>订单详情</Typography.Title>
            <DataTable<EditableDetail> size="small" rowKey="edit_index" rows={preview.editable_details}
              pageSize={20}
              h5Summary={["source", "linked", "note", "edit"]} columns={[
                { title: "详情行", key: "source", render: (_, row) => `第 ${row.row} 行` },
                { title: "关联订单", key: "linked", render: (_, row) => {
                  const line = row.values["主表行号"];
                  return line ? `主表第 ${line} 行 · ${orderNumbers.get(line) || "待核对"}` : "待关联";
                } },
                { title: "订单备注", key: "note", render: (_, row) => row.values["订单备注"] || "—" },
                { title: "操作", key: "edit", render: (_, row) => <OrderImportRowEditor
                  index={`details:${row.edit_index}`} values={row.values} choices={preview.choices ?? {}}
                  row={{ row: row.row, errors: errorsFor(row.sheet, row.row) }}
                  disabled={executing || previewing} onApply={applyEdit} /> },
              ]} />
          </>}
        </>}
        </div></div>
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
