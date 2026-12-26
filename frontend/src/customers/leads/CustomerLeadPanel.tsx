import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { useH5Back } from "@h5/shared/ui/useH5Back";
import { LeadDetailFields, pendingLeadLabel } from "./LeadDetailFields";
import { usePartyDetail } from "../shared/usePartyDetail";
import { leadsApi } from "@/shared/api/customers.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { appMessage } from "@/shared/ui/appFeedback";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { CloseCircleOutlined, ProfileOutlined, SwapOutlined } from "@ant-design/icons";
import { ListKeywordFilters } from "@/shared/ui/ListKeywordFilters";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { H5PartyList } from "@h5/customers/shared/H5PartyList";
import { H5LeadDetail } from "@h5/customers/leads/H5LeadDetail";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "../../shared/lib/listColumns";
import { useH5CustomerNavigation } from "@h5/customers/shared/useH5CustomerNavigation";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { CustomerListEmpty } from "../shared/CustomerListEmpty";
import { CustomerListSearch } from "../shared/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
/** 客户需求池：记录需求事实，支持转单或关闭，不自动生成订单（CUS-02）。 */
import { ListFilterResetButton } from "../../shared/ui/ListFilterResetButton";
import { Alert, Descriptions, Segmented, Form, Input, Space } from "antd";
import { ExpandedDetailSection } from "@/shared/ui/ExpandedDetailSection";
import type { ColumnsType } from "antd/es/table";
import { useMemo, useState, type ReactNode } from "react";
import type { Lead, LeadTodo } from "../../shared/api/types/customers";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, DataTable, ErrorBanner, InlineError, MoneyText, PermissionButton, Select, StatRow, StatusTag } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary } from "../../shared/forms/configurable-field/context";
import { configurableLabel, useOptionSet, useOptionSetResource } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useCustomerLeadList } from "./useCustomerLeadList";
import { LeadOrderConfirmation, LeadOrderField, LeadOrderReference } from "./LeadOrderField";
import { useCustomerLeadActions } from "./useCustomerLeadActions";
import { LeadRegistrationModal } from "./LeadRegistrationModal";

import { LeadFollowupModal } from "./LeadFollowupModal";
import { LeadFollowupHistory } from "./LeadFollowupHistory";

const REQUEST_TYPE_LABEL: Record<string, string> = { FIND_ACCOUNT: "找号", SELL_ACCOUNT: "卖号", SPECIFIC_SEARCH: "指定搜索" };
// 加载期静态兜底：与下方 openStatusLabel 的「待跟进」默认文案一致。
const LEAD_STATUS_FALLBACK = [{ value: "OPEN", label: "待跟进" }];

function LeadActionSummary({ lead }: { lead: Lead }) {
  return <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
    <Descriptions.Item label="需求编号">{lead.lead_no}</Descriptions.Item>
    <Descriptions.Item label="需求客户">{lead.customer_display_name || lead.customer_id || "待关联客户"}</Descriptions.Item>
    <Descriptions.Item label="需求目标" span="filled">{lead.target || "—"}</Descriptions.Item>
  </Descriptions>;
}

type CustomerLeadPanelProps = { leadNo?: string; active?: boolean; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode };
export function CustomerLeadPanel(props: CustomerLeadPanelProps) {
  const routed = useInRouterContext();
  return routed ? <CustomerLeadPanelContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CustomerLeadPanelContent {...props} /></MemoryRouter>;
}
function CustomerLeadPanelContent({ leadNo, active = true, createdPeriod, onClearCreatedPeriod, createdPicker }: CustomerLeadPanelProps) {
  const { mobile, openH5, h5Id, parent } = useH5CustomerNavigation("leads");
  const h5DetailId = mobile ? h5Id ?? leadNo : undefined;
  const sourceParent = parent === "/customers" ? "/customers?tab=leads" : parent;
  const closeSource = useH5Back(sourceParent);
  const sourceSelection = useMemo(() => !mobile && leadNo ? { id: leadNo } : null, [leadNo, mobile]);
  const source = usePartyDetail(sourceSelection, leadsApi.getByNumber);
  const [scheduleOnly, setScheduleOnly] = useState(false);
  const [followup, setFollowup] = useState<Lead | null>(null);
  const [detailRevision, setDetailRevision] = useState(0);
  const { can } = useSession();
  const canActOnLead = can("lead.convert") || can("lead.close") || can("lead.update");
  const leadTypes = useOptionSetResource("LEAD_TYPE", active);
  const leadTypesReady = Boolean(leadTypes.options?.some((option) => !option.disabled));
  const leadStatuses = useOptionSet("LEAD_STATUS") ?? LEAD_STATUS_FALLBACK;
  const openStatusLabel = leadStatuses?.find((item) => item.value === "OPEN")?.label;
  const { todo, setTodo, openOnly, setOpenOnly, rows, total, summary, loading, summaryLoading, error, summaryError, searchInput, setSearchInput,
    keyword, setKeyword, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, setError, load, loadList, loadSummary } = useCustomerLeadList(active, createdPeriod);
  const { activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(active && (canActOnLead || can("lead.create")));
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const employeeBanner = <ErrorBanner error={employeeError ? { message: "员工目录加载失败，请重新加载" } : null} onRetry={() => void reloadEmployees().catch(() => undefined)} retrying={employeesLoading} />;
  const actions = useCustomerLeadActions({ employeesReady, leadTypesReady, load: async () => { await load(); setDetailRevision((value) => value + 1); }, clearListError: () => setError(null) });

  const { closeFormId, convertFormId, customerSearch, convertCustomerSearch, openEdit, closeTarget, setCloseTarget,
    convertTarget, setConvertTarget, closeConfig, convertConfig, closeLabels, convertLabels, countExtra,
    write, confirmationOrder, closeForm, convertForm, openCreate, closeLead, convertLead } = actions;
  const { arrange: arrangeColumns } = useListViewColumns("LEAD");
  const claim = useAsyncAction();
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const claimButton = (row: Lead) => row.status === "OPEN" && row.followup_user_id == null &&
    <PermissionButton permission="lead.update" size="small" className="lead-followup-action"
      loading={claim.pending && claimingId === row.id} disabled={loading || claim.pending} onClick={() => void claim.run(async () => {
        setClaimingId(row.id);
        try {
          if (!row.revision) throw new Error("需求资料版本缺失，请刷新后重新核对");
          await leadsApi.claim(row.id, row.revision);
          appMessage.success("已认领，可在我的待办中查看");
        } finally {
          await load();
          setDetailRevision(value => value + 1);
          setClaimingId(null);
        }
      })}>我来跟进</PermissionButton>;
  const openFollowup = (row: Lead, schedule = false) => { setScheduleOnly(schedule); setFollowup(row); };
  const scheduleButton = (row: Lead) => row.status === "OPEN" && !row.next_followup_date
    && row.followup_user_id != null && (!h5DetailId || rows.some(item => item.id === row.id && item.followup_user_id === row.followup_user_id))
    && <PermissionButton permission="lead.update" size="small" className="lead-followup-action"
      disabled={loading} onClick={() => openFollowup(row, true)}>约日期</PermissionButton>;
  const dueDate = (row: Lead) => todo === "OVERDUE" && row.overdue_days
    ? `${row.next_followup_date} · 逾期 ${row.overdue_days} 天` : row.next_followup_date;
  const dueLabel = (label: string, count?: number) => <span><span>{label}</span> {summaryLoading || summaryError || count == null ? "—" : count}</span>;
  const leadActions = (row: Lead) => !canActOnLead ? null : <Space size={2} wrap>
    <PermissionButton permission="lead.update" size="small" onClick={() => openEdit(row)}>{row.status === "OPEN" && (!row.customer_id || !row.request_type || !row.target) ? "补资料" : "编辑"}</PermissionButton>
    {todo === "UNASSIGNED" && claimButton(row)}
    {todo === "UNDATED" && scheduleButton(row)}
    {row.status === "OPEN" && <>
      <PermissionButton permission="lead.update" size="small" onClick={() => openFollowup(row)}>记跟进</PermissionButton>
      {(row.customer_id != null || can("customer.read")) && <PermissionButton permission="lead.convert" size="small" disabled={row.customer_disabled || row.pending_order_hidden} type={mobile ? "primary" : "default"}
        onClick={() => { write.clearError(); if (!row.customer_id) convertCustomerSearch.open(); setConvertTarget(row); }}>
        {row.customer_disabled ? "客户已拉黑，不可转单" : row.pending_conversion ? "补关联" : "转单"}
      </PermissionButton>}
      <PermissionButton permission="lead.close" size="small" disabled={row.pending_order_hidden} onClick={() => { write.clearError(); setCloseTarget(row); }}>{row.pending_order_hidden ? "无原订单查看权限，无法关闭" : "关闭"}</PermissionButton>
    </>}
  </Space>;
  // 转单中的关联进度优先，普通需求沿用业务字典。OPEN 在资金域有不同含义。
  const leadStatus = (row: Lead) => {
    const pending = pendingLeadLabel(row);
    const label = pending || (row.status === "OPEN" ? openStatusLabel || "待跟进" : undefined);
    const color = pending ? "orange" : row.status === "OPEN" ? "blue" : row.status === "CONVERTED" ? "green" : undefined;
    return <StatusTag status={row.status} optionSet="LEAD_STATUS" label={label} color={mobile ? color : undefined} />;
  };
  const columns: ColumnsType<Lead> = [
    { title: "需求编号", dataIndex: "lead_no" },
    { title: "客户", dataIndex: "customer_display_name", render: (v: string, row) => v || row.customer_id || "待关联客户" },
    { title: "需求类型", dataIndex: "request_type", render: (v: string | null) => configurableLabel("LEAD_TYPE", v, REQUEST_TYPE_LABEL) },
    { title: "预算", dataIndex: "budget", align: "right", render: (v: string | null) => v ? <MoneyText value={v} /> : "-" },
    { title: "目标", dataIndex: "target", className: "customer-lead-target" },
    { title: "状态", dataIndex: "status", render: (_, row) => leadStatus(row) },
    { title: "跟进人", dataIndex: "followup_user_name", render: value => value || "未指定" },
    { title: "下次跟进日期", dataIndex: "next_followup_date", render: (_, row) => dueDate(row) || "未安排" },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name", render: operatorDisplayName },
    { title: "操作", key: "actions", render: (_v, row) => leadActions(row) },
  ];

  const closeExtraCount = countExtra(closeConfig.config);
  const convertExtraCount = countExtra(convertConfig.config);
  const closeActions = (
    <CompactActions divider={!mobile} cancelDisabled={write.pending}>
      <PermissionButton permission="lead.close" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={closeFormId} loading={write.pending} disabled={!employeesReady}>确认关闭</PermissionButton>
    </CompactActions>
  );

  const convertActions = (
    <CompactActions divider={!mobile} cancelDisabled={write.pending}>
      <PermissionButton permission="lead.convert" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={convertFormId} loading={write.pending} disabled={!employeesReady}>{confirmationOrder ? "确认跨客户转单" : "确认转单"}</PermissionButton>
    </CompactActions>
  );
  const filterOpen = (value: boolean) => { setOpenOnly(value); setPage(1); };
  const emptyText = <CustomerListEmpty subject="需求" unavailable={Boolean(error)}
    filtered={Boolean(keyword.trim() || createdPeriod || openOnly || todo)}
    onClear={!createdPeriod || onClearCreatedPeriod ? () => {
      setTodo(undefined);
      setOpenOnly(false);
      setSearchInput("");
      setKeyword("");
      if (!todo) onClearCreatedPeriod?.();
      setPage(1);
    } : undefined}
  />;
  const visible = arrangeColumns(columns);
  const visibleKeys = visibleFieldKeys(visible);
  const desktopColumns: typeof columns = [];
  for (const column of mobile ? [] : visible) {
    const key = columnKey(column);
    if (key === "actions" && !canActOnLead) continue;
    desktopColumns.push(column);
    if (key === "status") desktopColumns.push({
      title: "订单利润", key: "list_profit", align: "right", fixed: column.fixed,
      render: (_, row) => row.order_profit == null ? "—" : <MoneyText value={row.order_profit} />,
    });
  }
  return <section className="ui-stack">
    <InlineError error={claim.error} />
    <div hidden={Boolean(h5DetailId)} className="ui-stack">
    <Segmented block={mobile} className={mobile ? "h5-lead-views" : undefined} aria-label="需求视图" value={todo === "UNASSIGNED" ? "unassigned" : todo ? "mine" : "all"} options={[{ value: "all", label: "全部需求" }, { value: "mine", label: "我的待办" }, { value: "unassigned", label: "未分配待跟进" }]}
      onChange={value => { setTodo(value === "mine" ? "ALL" : value === "unassigned" ? "UNASSIGNED" : undefined); setOpenOnly(false); setPage(1); }} />
    <ListPanelCard desktopLayout="summary" titleExtra={!mobile && rows && !error ? <span className="desk-count">共 {total} 条</span> : null}
      title="客户需求池"
      className="customer-lead-shell"
      filterClassName="customer-list-filters"
      h5CreateInToolbar
      activeFilterCount={Number(!todo && Boolean(createdPeriod))}
      createAction={
        <ListActionButton permission="lead.create" loading={customerSearch.loading} disabled={Boolean(error)} onClick={() => void openCreate()}>{mobile ? "新建" : "新增需求"}</ListActionButton>
      }
      notices={
        <>
          <ErrorBanner error={error} onRetry={() => void loadList()} />
          <ErrorBanner error={summaryError} onRetry={() => void loadSummary()} />
        </>
      }
      primaryControl={
        <CustomerListSearch type="search" aria-label="搜索客户需求" maxLength={128} value={searchInput}
          title="搜索需求编号 / 客户 / 需求目标" placeholder="搜需求编号、客户或目标"
          setSearchInput={setSearchInput} setKeyword={setKeyword} setPage={setPage} />
      }
      shortcuts={<ListKeywordFilters scope="LEAD" value={keyword} onChange={(next) => { setSearchInput(next); setKeyword(next); setPage(1); }} />}
      sortAction={!todo && <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />}
      filters={
        <>
          {!todo && createdPicker}
        </>
      }
      stats={!todo &&
        <StatRow illustrations={[["list", "blue"], ["clock", "orange"]]} items={[{ label: "需求总数", kind: "count", amount: summaryLoading ? null : summaryError ? "不可用" : summary ? String(summary.total_count) : null }, { label: "待跟进", onClick: () => filterOpen(true), kind: "count", amount: summaryLoading ? null : summaryError ? "不可用" : summary ? String(summary.open_count) : null, tone: "warn" }]} />
      }
    >
      {todo && todo !== "UNASSIGNED" && <Segmented<LeadTodo> className="lead-todo-dates" aria-label="待办日期" value={todo} options={[
        { value: "ALL", label: "全部待办" }, { value: "TODAY", label: dueLabel("今天要跟", summary?.today_count) }, { value: "OVERDUE", label: dueLabel("已逾期", summary?.overdue_count) }, { value: "UNDATED", label: "未排期" },
      ]} onChange={value => { setTodo(value); setPage(1); }} />}
      {openOnly && <ListFilterResetButton label="清除待跟进筛选" onReset={() => filterOpen(false)} />}
      {mobile ? <H5PartyList numberInHeading rows={error ? [] : rows} name={(row) => visibleKeys.has("customer_display_name") && row.customer_display_name ? row.customer_display_name : "需求详情"}
        number={(row) => visibleKeys.has("lead_no") ? row.lead_no : ""}
        status={visibleKeys.has("status") ? leadStatus : undefined} description={row => visibleKeys.has("target") && row.target}
        rowAction={todo && can("lead.update") && visibleKeys.has("actions") ? row => todo === "UNASSIGNED" ? claimButton(row) : <>
          {todo === "UNDATED" && scheduleButton(row)}
          <PermissionButton permission="lead.update" className="lead-followup-action" size="small" disabled={loading} onClick={() => openFollowup(row)}>记跟进</PermissionButton></> : undefined}
        followup={row => <>
          {visibleKeys.has("followup_user_name") && row.followup_user_name && <span>跟进人 {row.followup_user_name}</span>}
          {visibleKeys.has("next_followup_date") && row.next_followup_date && <span>下次跟进 {dueDate(row)}</span>}
        </>}
        budget={row => visibleKeys.has("budget") ? row.budget : null}
        hideMissingProfit profit={row => visibleKeys.has("status") && row.status === "CONVERTED" ? row.order_profit : null} profitLabel="订单利润" loading={loading}
        emptyText={emptyText} page={page} pageSize={pageSize} total={error ? 0 : total}
        onPageChange={(next, size) => { setPage(next); setPageSize(size); }} onReload={() => load()} onOpen={(row) => openH5(`/customers/leads/${row.id}`)} /> : (
      <DataTable<Lead>
        loadFailed={Boolean(error)}
        h5Summary={["customer_display_name", "status", "lead_no", "budget", "list_profit", "actions"]}
        columns={desktopColumns}
        rows={error ? [] : rows}
        loading={loading}
        page={page}
        pageSize={pageSize}
        total={error ? 0 : total}
        controlledPaging
        expandable={visibleKeys.has("lead_no") ? {
          rowExpandable: row => Boolean(row.lead_no),
          expandedRowRender: row => <><ExpandedDetailSection title="需求详情" icon={<ProfileOutlined />}
            identifier={{ label: "需求编号", value: row.lead_no }}
            fields={[
              { key: "customer_display_name", label: "客户", value: row.customer_display_name || row.customer_id || "待关联客户" },
              { key: "request_type", label: "需求类型", value: configurableLabel("LEAD_TYPE", row.request_type, REQUEST_TYPE_LABEL) },
              { key: "budget", label: "预算", value: row.budget ? <MoneyText value={row.budget} yuan /> : "—" },
              { key: "status", label: "状态", value: leadStatus(row) },
              { key: "converted_order_no", label: "关联订单", value: row.converted_order_no && <LeadOrderReference lead={row} /> },
              { key: "target", label: "目标", span: "full" as const, value: row.target },
            ].filter(field => visibleKeys.has(field.key === "converted_order_no" ? "status" : field.key) && field.value)}
          /><LeadFollowupHistory key={detailRevision} id={row.id} /></>,
        } : undefined}
        emptyText={emptyText}
        pagination={error ? false : undefined}
        onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
      />
      )}
    </ListPanelCard></div>
    {h5DetailId && <H5LeadDetail key={`${h5DetailId}:${detailRevision}`}
      id={h5DetailId} parent={leadNo ? sourceParent : parent} status={leadStatus} actions={leadActions} />}
    {sourceSelection && <FeatureModal open presentation="detail" title="需求详情" onCancel={closeSource}
      footer={(_, { CancelBtn }) => <CancelBtn />} cancelText="关闭">
      {source.detailError ? <ErrorBanner error={source.detailError} onRetry={source.loadDetail} />
        : source.detailLoading ? <div role="status">正在加载需求详情…</div>
        : source.detailData && <LeadDetailFields row={source.detailData} status={leadStatus} />}
    </FeatureModal>}
    {followup && <LeadFollowupModal key={followup.id} lead={followup} scheduleOnly={scheduleOnly} onClose={() => setFollowup(null)} onSaved={() => {
      setFollowup(null); setDetailRevision(value => value + 1); void load();
    }} />}
    {actions.createOpen && <LeadRegistrationModal actions={actions} employees={employees} employeesReady={employeesReady}
      employeeBanner={employeeBanner} leadTypes={leadTypes} />}
    {closeTarget ? <BusinessRegistrationModal
        desktopMinWidth={900}
      h5FormCards h5Sheet="adaptive"
      desktopPresentation={{ icon: <CloseCircleOutlined aria-hidden /> }}
      wrapClassName="customer-form-modal registration-design"
      cancelButtonProps={{ disabled: write.pending }}
      title="关闭客户需求" fieldCount={2 + closeExtraCount} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; write.clearError(); closeForm.resetFields(); setCloseTarget(null); }}
      footer={!mobile && closeConfig.ready ? closeActions : null}
      formProps={{
        disabled: write.pending,
        id: closeFormId,
        scope: "LEADCLOSE",
        form: closeForm,
        onFinish: closeLead,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {employeeBanner}
          <LeadActionSummary lead={closeTarget} />
          <FieldConfigBoundary scope="LEADCLOSE" state={closeConfig} labels={closeLabels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <BusinessRegistrationSection title="关闭信息" h5Icon={<CloseCircleOutlined />} h5Submit={!closeExtraCount && closeActions}>
      <CfgItem name="reason" label="关闭原因" rules={[{ required: true, whitespace: true, message: "请输入关闭原因" }]}><Input.TextArea rows={3} /></CfgItem>
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-close" afterFields={mobile && closeActions} />
    </BusinessRegistrationModal> : null}
    {convertTarget ? <BusinessRegistrationModal
        desktopMinWidth={900}
      h5FormCards h5Sheet="adaptive"
      desktopPresentation={{ icon: <SwapOutlined aria-hidden /> }}
      wrapClassName="customer-form-modal registration-design"
      cancelButtonProps={{ disabled: write.pending }}
      title="需求转单" fieldCount={2 + Number(Boolean(confirmationOrder)) + Number(!convertTarget.customer_id) + convertExtraCount} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; write.clearError(); convertCustomerSearch.close(); convertForm.resetFields(); setConvertTarget(null); }}
      footer={!mobile && convertConfig.ready ? convertActions : null}
      formProps={{
        disabled: write.pending,
        id: convertFormId,
        scope: "LEADCONVERT",
        form: convertForm,
        initialValues: { order_id: convertTarget.converted_order_no ?? undefined },
        onFinish: convertLead,
        onValuesChange: (changes) => {
          if ("order_id" in changes || "convert_customer_id" in changes) { write.clearError(); convertForm.setFieldValue("confirm_cross", false); }
        },
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {employeeBanner}
          <ErrorBanner error={convertCustomerSearch.error} onRetry={convertCustomerSearch.retry} retrying={convertCustomerSearch.loading} />
          <LeadActionSummary lead={convertTarget} />
          {convertTarget.converted_order_no && convertTarget.converted_order_cancelled &&
            <Alert type="warning" showIcon message={`原关联订单 ${convertTarget.converted_order_no} 已取消，请选择其他订单。`} />}
          <FieldConfigBoundary scope="LEADCONVERT" state={convertConfig} labels={convertLabels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <BusinessRegistrationSection title="转单信息" h5Icon={<SwapOutlined />} h5Submit={!convertExtraCount && convertActions}>
      {!convertTarget.customer_id && <Form.Item name="convert_customer_id" label="补充客户" rules={[{ required: true, message: "请选择本单客户后再转单" }]}>
        <Select labelInValue showSearch placeholder="输入客户编号、姓名或联系方式搜索" filterOption={false} loading={convertCustomerSearch.loading} onSearch={convertCustomerSearch.schedule}
          options={convertCustomerSearch.customers.map((customer) => ({ value: customer.id, label: `${customer.customer_no} · ${customer.display_name}` }))} />
      </Form.Item>}
      <LeadOrderField key={convertTarget.id} lead={convertTarget} />
      {confirmationOrder && <LeadOrderConfirmation lead={convertTarget} orderNo={confirmationOrder}
        customer={convertForm.getFieldValue("convert_customer_id")?.label} />}
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-convert" afterFields={mobile && convertActions} />
    </BusinessRegistrationModal> : null}
  </section>;
}
