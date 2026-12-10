import { MemoryRouter, useInRouterContext, useLocation, useMatch } from "react-router-dom";
import { H5PartyList } from "@h5/customers/H5PartyList";
import { H5LeadDetail } from "@h5/customers/H5LeadDetail";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { columnKey } from "../../shared/lib/listColumns";
import { h5CustomerColumns } from "@h5/customers/h5CustomerColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { SearchInput } from "../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
/** 客户需求池：记录需求事实，支持转单或关闭，不自动生成订单（CUS-02）。 */
import { Button, Checkbox, Form, Input, Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useState, type ReactNode } from "react";
import type { Lead } from "../../shared/api/types/customers";
import { BusinessActionModal, BusinessRegistrationForm, BusinessRegistrationSection, CompactActions, DataTable, ErrorBanner, InlineError, MoneyInput, MoneyText, PermissionButton, Select, StatRow, StatusTag } from "../../shared/ui";
import { moneyRules } from "../../shared/lib/validators";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext } from "../../shared/forms/configurable-field/context";
import { configurableLabel, useOptionSet, useOptionSetResource } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useCustomerLeadList } from "./useCustomerLeadList";
import { LeadOrderField } from "./LeadOrderField";
import { useCustomerLeadActions } from "./useCustomerLeadActions";
import { CustomerField } from "../../shared/forms/party-input/CustomerField";

const REQUEST_TYPE_LABEL: Record<string, string> = { FIND_ACCOUNT: "找号", SELL_ACCOUNT: "卖号", SPECIFIC_SEARCH: "指定搜索" };

type CustomerLeadPanelProps = { active?: boolean; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode };
export function CustomerLeadPanel(props: CustomerLeadPanelProps) {
  const routed = useInRouterContext();
  return routed ? <CustomerLeadPanelContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CustomerLeadPanelContent {...props} /></MemoryRouter>;
}
function CustomerLeadPanelContent({ active = true, createdPeriod, onClearCreatedPeriod, createdPicker }: CustomerLeadPanelProps) {
  const mobile = useH5Viewport();
  const match = useMatch("/customers/leads/:id");
  const location = useLocation();
  const openH5 = useH5ListNavigation(mobile ? match?.pathname : undefined);
  const h5Id = mobile && match && Number.isSafeInteger(Number(match.params.id)) && Number(match.params.id) > 0 ? Number(match.params.id) : undefined;
  const [detailRevision, setDetailRevision] = useState(0);
  const { can } = useSession();
  const canActOnLead = can("customer.create") || can("customer.update");
  const leadTypes = useOptionSetResource("LEAD_TYPE", active);
  const leadTypesReady = Boolean(leadTypes.options?.some((option) => !option.disabled));
  const leadStatuses = useOptionSet("LEAD_STATUS");
  const openStatusLabel = leadStatuses?.find((item) => item.value === "OPEN")?.label;
  const { rows, total, summary, loading, summaryLoading, error, summaryError, searchInput, setSearchInput,
    keyword, setKeyword, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, setError, load, loadList, loadSummary } = useCustomerLeadList(active, createdPeriod);
  const { activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions();
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const employeeBanner = <ErrorBanner error={employeeError ? { message: "员工目录加载失败，请重新加载" } : null} onRetry={() => void reloadEmployees().catch(() => undefined)} retrying={employeesLoading} />;
  const {
    createFormId, closeFormId, convertFormId, customerSearch, convertCustomerSearch, createOpen, setCreateOpen, editTarget, openEdit,
    config, configReady, configError, retryConfig, activeExtraCount, leadTypesUsable,
    closeTarget, setCloseTarget, convertTarget, setConvertTarget, closeConfig, convertConfig,
    closeLabels, convertLabels, countExtra, write, confirmationOrder, editConfirmationOrder,
    createForm, closeForm, convertForm, openCreate, createLead, closeLead, convertLead,
  } = useCustomerLeadActions({ employeesReady, leadTypesReady, load: async () => { await load(); setDetailRevision((value) => value + 1); }, clearListError: () => setError(null) });

  useEffect(() => {
    if (!createOpen || createForm.isFieldTouched("request_type") || createForm.getFieldValue("request_type") !== undefined) return;
    const defaultType = leadTypes.options?.find((option) => option.is_default && !option.disabled);
    if (defaultType) createForm.setFieldValue("request_type", defaultType.value);
  }, [createOpen, createForm, leadTypes.options]);

  const { arrange: arrangeColumns } = useListViewColumns("LEAD");
  const leadActions = (row: Lead) => !canActOnLead ? null : <Space size={2}>
    {(row.status !== "OPEN" || !row.customer_id || !row.request_type || !row.target) && <PermissionButton permission="customer.update" size="small" onClick={() => openEdit(row)}>{row.status === "OPEN" ? "补资料" : "编辑"}</PermissionButton>}
    {row.status === "OPEN" && <><PermissionButton permission="customer.create" size="small" onClick={() => { write.clearError(); if (!row.customer_id) convertCustomerSearch.open(); setConvertTarget(row); }}>{row.pending_conversion ? "补关联" : "转单"}</PermissionButton><PermissionButton permission="customer.update" size="small" onClick={() => { write.clearError(); setCloseTarget(row); }}>关闭</PermissionButton></>}
  </Space>;
  const columns: ColumnsType<Lead> = [
    { title: "需求编号", dataIndex: "lead_no" },
    { title: "客户", dataIndex: "customer_display_name", render: (v: string, row) => v || row.customer_id || "待关联客户" },
    { title: "需求类型", dataIndex: "request_type", render: (v: string | null) => configurableLabel("LEAD_TYPE", v, REQUEST_TYPE_LABEL) },
    { title: "预算", dataIndex: "budget", align: "right", render: (v: string | null) => v ? <MoneyText value={v} /> : "-" },
    { title: "目标", dataIndex: "target" },
    { title: "状态", dataIndex: "status", render: (v: string, row) => (
      <>
        <StatusTag status={v} optionSet="LEAD_STATUS" label={row.pending_conversion ? (row.customer_id ? "待关联订单" : "待关联客户") : v === "OPEN" && !openStatusLabel ? "待跟进" : undefined} />
        {!mobile && <div><Typography.Text type="secondary"><small><span>订单利润</span> {row.order_profit == null ? "—" : <MoneyText value={row.order_profit} />}</small></Typography.Text></div>}
      </>
    ) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name", render: operatorDisplayName },
    { title: "操作", key: "actions", render: (_v, row) => leadActions(row) },
  ];

  const createAction = (
    <PermissionButton permission={editTarget ? "customer.update" : "customer.create"} type="primary" htmlType="submit" form={createFormId} loading={write.pending} disabled={customerSearch.loading || !configReady || !employeesReady || !leadTypesUsable}>{editTarget ? "保存资料" : "创建需求"}</PermissionButton>
  );

  const closeActions = (
    <CompactActions cancelDisabled={write.pending}>
      <PermissionButton permission="customer.update" type="primary" htmlType="submit" form={closeFormId} loading={write.pending} disabled={!employeesReady}>确认关闭</PermissionButton>
    </CompactActions>
  );

  const convertActions = (
    <CompactActions cancelDisabled={write.pending}>
      <PermissionButton permission="customer.create" type="primary" htmlType="submit" form={convertFormId} loading={write.pending} disabled={!employeesReady}>{confirmationOrder ? "确认跨客户转单" : "确认转单"}</PermissionButton>
    </CompactActions>
  );
  const h5Columns = new Set(arrangeColumns(columns).map(columnKey));
  return <section className="ui-stack">
    <div hidden={Boolean(h5Id)}><ListPanelCard
      title="客户需求池"
      className="customer-lead-shell"
      filterClassName="customer-list-filters"
      activeFilterCount={Number(Boolean(createdPeriod))}
      createAction={
        <PermissionButton permission="customer.create" type="primary" loading={customerSearch.loading} disabled={Boolean(error)} onClick={() => void openCreate()}>{mobile ? "新建" : "新增需求"}</PermissionButton>
      }
      notices={
        <>
          <ErrorBanner error={error} onRetry={() => void loadList()} />
          <ErrorBanner error={summaryError} onRetry={() => void loadSummary()} />
        </>
      }
      primaryControl={
        <SearchInput type="search" className="ui-filter-search" aria-label="搜索客户需求" maxLength={128} allowClear value={searchInput}
          placeholder="搜索需求编号 / 客户 / 需求目标"
          onChange={(event) => { setSearchInput(event.target.value); if (!event.target.value) { setKeyword(""); setPage(1); } }}
          onSearch={(value) => { setKeyword(value); setPage(1); }} />
      }
      filters={
        <>
          {createdPicker}
          <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />
        </>
      }
      stats={
        <StatRow items={[{ label: "需求总数", kind: "count", amount: summaryLoading ? null : summaryError ? "不可用" : summary ? String(summary.total_count) : null }, { label: "待跟进", kind: "count", amount: summaryLoading ? null : summaryError ? "不可用" : summary ? String(summary.open_count) : null, tone: "warn" }]} />
      }
    >
      {mobile ? <H5PartyList rows={error ? [] : rows} name={(row) => h5Columns.has("customer_display_name") ? row.customer_display_name || String(row.customer_id) : "需求详情"} number={(row) => h5Columns.has("lead_no") ? row.lead_no : ""}
        statusSet="LEAD_STATUS" showStatus={h5Columns.has("status")} profit={(row) => row.order_profit} profitLabel="订单利润" loading={loading}
        emptyText={error ? "客户需求数据不可用，请点击重新加载" : "暂无客户需求"} page={page} pageSize={pageSize} total={error ? 0 : total}
        onPageChange={(next, size) => { setPage(next); setPageSize(size); }} onReload={() => void load()} onOpen={(row) => openH5(`/customers/leads/${row.id}`)} /> : (
      <DataTable<Lead>
        h5Summary={["customer_display_name", "status", "lead_no", "budget", "list_profit", "actions"]}
        columns={mobile ? h5CustomerColumns(arrangeColumns(columns).filter((column) => column.key !== "actions" || canActOnLead), "订单利润", row => row.order_profit) : arrangeColumns(columns)}
        rows={error ? [] : rows}
        loading={loading}
        page={page}
        pageSize={pageSize}
        total={error ? 0 : total}
        controlledPaging
        emptyText={error ? "客户需求数据不可用，请点击重新加载" : keyword.trim() || createdPeriod ? <div>
          <div>没有符合条件的客户需求，请调整筛选条件</div>
          {(!createdPeriod || onClearCreatedPeriod) && <Button type="link" onClick={() => { setSearchInput(""); setKeyword(""); onClearCreatedPeriod?.(); setPage(1); }}>清空需求筛选条件</Button>}
        </div> : "暂无客户需求"}
        pagination={error ? false : undefined}
        onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
      />
      )}
    </ListPanelCard></div>
    {h5Id && <H5LeadDetail key={`${h5Id}:${detailRevision}`} id={h5Id} parent={location.state?.h5Parent ?? `/customers${location.search}`} fieldDefs={Object.values(config).filter((field) => field.is_custom)}
      actions={leadActions} />}
    {createOpen ? <BusinessActionModal
      h5Card
      wrapClassName="customer-form-modal"
      title={editTarget ? editTarget.status === "OPEN" ? "补充需求资料" : "编辑客户需求" : "新增客户需求"}
      fieldCount={6 + activeExtraCount}
      open={createOpen}
      closable={!write.pending}
      maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; customerSearch.close(); write.clearError(); createForm.resetFields(); setCreateOpen(false); }}
      footer={null}
      h5FooterAction={createAction}
    >
      <InlineError error={write.error} />
      {employeeBanner}
      <ErrorBanner error={leadTypes.error} onRetry={leadTypes.retry} retrying={leadTypes.loading} />
      <ErrorBanner error={customerSearch.error} onRetry={customerSearch.retry} retrying={customerSearch.loading} />
      <FieldConfigContext.Provider value={config}>
        <BusinessRegistrationForm id={createFormId} scope="LEAD" form={createForm} onFinish={createLead} disabled={write.pending}
          onValuesChange={(changes) => { if ("order_id" in changes || "customer_id" in changes || "customer_input" in changes) { write.clearError(); createForm.setFieldValue("confirm_cross", false); } }}>
          <FieldConfigStatus scope="LEAD" ready={configReady} error={configError} retry={retryConfig} />
          <BusinessRegistrationSection title="需求信息">
          <CustomerField permission="customer.create" required alwaysActive={Boolean(editTarget && !editTarget.customer_id)} selectedId={editTarget?.customer_id} selectedLabel={editTarget?.customer_display_name} />
          <CfgItem name="request_type" label="需求类型" alwaysActive={Boolean(editTarget && !editTarget.request_type)} rules={[{ required: true, message: "请选择需求类型" }]}><Select options={leadTypes.options ?? []} loading={leadTypes.loading} disabled={!leadTypesReady || write.pending} /></CfgItem>
          <CfgItem name="budget" label="预算" rules={moneyRules("预算")}><MoneyInput /></CfgItem>
          <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
          {editTarget?.status === "CONVERTED" && <LeadOrderField key={editTarget.id} lead={editTarget} optional />}
          {editConfirmationOrder && <Form.Item name="confirm_cross" valuePropName="checked" preserve={false} className="business-registration-section__field--full"
            rules={[{ validator: async (_, checked) => { if (!checked) throw new Error("请先核对并勾选跨客户转单确认"); } }]}>
            <Checkbox>已核对，确认关联其他客户的订单 {editConfirmationOrder}</Checkbox>
          </Form.Item>}
          <CfgItem name="target" label="需求目标" className="business-registration-section__field--full" alwaysActive={Boolean(editTarget && !editTarget.target)} rules={[{ required: true, whitespace: true, message: "请输入需求目标" }]}><Input.TextArea rows={3} /></CfgItem>
          <CfgItem name="note" fixedLabel="需求备注" className="business-registration-section__field--full"><Input.TextArea rows={2} /></CfgItem>
          </BusinessRegistrationSection>
          <CustomFieldSection testIdSuffix="lead-create" />
          {!mobile && createAction}
        </BusinessRegistrationForm>
      </FieldConfigContext.Provider>
    </BusinessActionModal> : null}
    {closeTarget ? <BusinessActionModal
      h5Card
      wrapClassName="customer-form-modal"
      title="关闭客户需求" fieldCount={2 + countExtra(closeConfig.config)} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; write.clearError(); closeForm.resetFields(); setCloseTarget(null); }}
      footer={null}
      h5FooterAction={closeActions}
    >
      <InlineError error={write.error} />
      {employeeBanner}
      <FieldConfigContext.Provider value={closeConfig.config}><SectionLabelsContext.Provider value={closeLabels}>
        <FieldConfigStatus scope="LEADCLOSE" ready={closeConfig.ready} error={closeConfig.error} retry={closeConfig.retry} />
        {closeConfig.ready && (
        <BusinessRegistrationForm
          disabled={write.pending}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} id={closeFormId} scope="LEADCLOSE" form={closeForm} onFinish={closeLead}>
          <BusinessRegistrationSection title="关闭信息">
          <CfgItem name="reason" label="关闭原因" rules={[{ required: true, whitespace: true, message: "请输入关闭原因" }]}><Input.TextArea rows={3} /></CfgItem>
          <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
          </BusinessRegistrationSection>
          <CustomFieldSection testIdSuffix="lead-close" />
          {!mobile && closeActions}
        </BusinessRegistrationForm>
        )}
      </SectionLabelsContext.Provider></FieldConfigContext.Provider>
    </BusinessActionModal> : null}
    {convertTarget ? <BusinessActionModal
      h5Card
      wrapClassName="customer-form-modal"
      title="需求转单" fieldCount={3 + Number(Boolean(confirmationOrder)) + Number(!convertTarget.customer_id) + countExtra(convertConfig.config)} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; write.clearError(); convertCustomerSearch.close(); convertForm.resetFields(); setConvertTarget(null); }}
      footer={null}
      h5FooterAction={convertActions}
    >
      <InlineError error={write.error} />
      {employeeBanner}
      <ErrorBanner error={convertCustomerSearch.error} onRetry={convertCustomerSearch.retry} retrying={convertCustomerSearch.loading} />
      <FieldConfigContext.Provider value={convertConfig.config}><SectionLabelsContext.Provider value={convertLabels}>
        <FieldConfigStatus scope="LEADCONVERT" ready={convertConfig.ready} error={convertConfig.error} retry={convertConfig.retry} />
        {convertConfig.ready && (
        <BusinessRegistrationForm
          disabled={write.pending}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} id={convertFormId} scope="LEADCONVERT" form={convertForm} onFinish={convertLead}
          onValuesChange={(changes) => {
            if ("order_id" in changes) { write.clearError(); convertForm.setFieldValue("confirm_cross", false); }
          }}>
          <BusinessRegistrationSection title="转单信息">
          <Form.Item label="需求客户">{convertTarget.customer_display_name || convertTarget.customer_id || "待关联"}</Form.Item>
          {!convertTarget.customer_id && <Form.Item name="convert_customer_id" label="补充客户" rules={[{ required: true, message: "请选择本单客户后再转单" }]}>
            <Select showSearch placeholder="输入客户编号、姓名或联系方式搜索" filterOption={false} loading={convertCustomerSearch.loading} onSearch={convertCustomerSearch.schedule}
              options={convertCustomerSearch.customers.map((customer) => ({ value: customer.id, label: `${customer.customer_no} · ${customer.display_name}` }))} />
          </Form.Item>}
          <LeadOrderField key={convertTarget.id} lead={convertTarget} />
          {confirmationOrder && <Form.Item name="confirm_cross" valuePropName="checked" preserve={false} className="ui-grid-full"
            rules={[{ validator: async (_, checked) => {
              if (!checked) throw new Error("请先核对并勾选跨客户转单确认");
            } }]}>
            <Checkbox>已核对，确认关联其他客户的订单 {confirmationOrder}</Checkbox>
          </Form.Item>}
          <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
          </BusinessRegistrationSection>
          <CustomFieldSection testIdSuffix="lead-convert" />
          {!mobile && convertActions}
        </BusinessRegistrationForm>
        )}
      </SectionLabelsContext.Provider></FieldConfigContext.Provider>
    </BusinessActionModal> : null}
  </section>;
}
