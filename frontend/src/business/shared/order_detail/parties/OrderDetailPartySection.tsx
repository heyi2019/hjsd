import { DesktopOrderDetailContext } from "../DesktopOrderDetail";
import { OrderDetailDescriptions } from "../OrderDetailDescriptions";
import { Descriptions, Input, Space } from "antd";
import { useContext, useMemo } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
import type { OrderDraft } from "../editing/editor-types";
import type { PartyAddition } from "../editing/editor-types";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { ErrorBanner, PermissionButton, Select } from "@/shared/ui";
import { getPartySelectionDelta } from "./party-selection";
import { useOrderDetailParties } from "./useOrderDetailParties";
import {
  OrderDetailSection,
  type OrderDetailMeta,
} from "../OrderDetail.shared";

/** 板块6：参与方信息 = 参与方链接（客户 / 合作方）+ PARTICIPANT 自定义字段。复用既有渲染（meta.orderParties 与 orderExtras）。 */
export function OrderDetailPartySection({
  meta,
  detail,
  editing = false,
  orderDraft,
  partyDrafts,
  onOrderExtraChange,
  onPartyEdit,
}: {
  meta: OrderDetailMeta;
  detail?: AccountExecutionDetail | null;
  editing?: boolean;
  orderDraft?: OrderDraft;
  partyDrafts?: PartyAddition[];
  onOrderExtraChange?: (key: string, value: unknown) => void;
  onPartyEdit?: (orderId: number, addition: PartyAddition) => void;
}) {
  const expanded = useContext(DesktopOrderDetailContext);
  const mobile = useH5Viewport();
  const {
    order, customerRoles, counterpartyRole, customers, counterparties,
    customersReady, customersError, retryCustomers, searchCustomers,
    counterpartiesReady, counterpartiesError, retryCounterparties, searchCounterparties,
    selectedCustomers, selectedCustomersRef, setSelectedCustomers,
    selectedCounterpartyIds, selectedCounterpartyRef, setSelectedCounterpartyIds,
    newCustomerNames, setNewCustomerNames, newCounterpartyName,
    setSameNameMatches, matchesFor, customerOptions, counterpartyOptions,
    customerCreate, counterpartyCreate, customerCreateError, counterpartyCreateError,
    addCustomer, addCounterparty,
  } = useOrderDetailParties({ meta, detail, editing, partyDrafts, onPartyEdit });
  const displayFields = useMemo(() => {
    const participantFields = [
      ...(meta.orderParties !== "-" ? [{ key: "orderParties", label: "参与方", value: meta.orderParties, className: "order-detail__multiline" }] : []),
      ...meta.orderExtras
        .filter((field) => field.section === "PARTICIPANT")
        .map((field) => ({ key: `order-extra-${field.key}`, label: field.label, value: field.value, className: undefined })),
    ];
    return participantFields.length
      ? participantFields
      : [{ key: "empty-participant", label: "参与方", value: "-", className: undefined }];
  }, [meta.orderExtras, meta.orderParties]);

  const counterpartyMatches = matchesFor(counterpartyRole, newCounterpartyName);
  const displayedCounterparties = counterpartyMatches?.options ?? counterpartyOptions;
  const sameNameNotice = <div role="status">找到多个同名档案，请按档案编号选择</div>;

  return (
    <OrderDetailSection className="order-detail__section--party" title="参与方信息" mobileLazy={!editing}>
      <div className="order-detail__meta">
        {mobile && !editing ? <>
          {meta.orderParties !== "-" && meta.orderParties}
          <H5DetailFields fields={displayFields.filter((field) => field.key !== "orderParties")} />
        </> : <OrderDetailDescriptions columns={4}>
          {displayFields.map((field) => <Descriptions.Item key={field.key} className={field.className} label={field.label}>
            {editing && field.key.startsWith("order-extra-") ? (
              <Input
                aria-label={`编辑${field.label}`}
                value={String(orderDraft?.form_extra?.[field.key.replace("order-extra-", "")] ?? field.value ?? "")}
                onChange={(event) => onOrderExtraChange?.(field.key.replace("order-extra-", ""), event.target.value)}
              />
            ) : field.value}
          </Descriptions.Item>)}
        </OrderDetailDescriptions>}
        {editing && meta.orderId != null && (customerRoles.length > 0 || counterpartyRole) ? (
          <Space direction="vertical" className="order-detail__party-editor">
            <ErrorBanner error={customersError} onRetry={retryCustomers} />
            <ErrorBanner error={counterpartiesError} onRetry={retryCounterparties} />
            <ErrorBanner error={customerCreateError} />
            <ErrorBanner error={counterpartyCreateError} />
            {customerRoles.map(({ role, label }) => {
              const selected = selectedCustomers[role] ?? [];
              const matches = matchesFor(role, newCustomerNames[role] ?? "");
              const displayedCustomers = matches?.options ?? customerOptions;
              return <div className="order-detail__party-row" key={role}>
                <span className="order-detail__party-label">{label}</span>
                <Select
                  mode="multiple"
                  placement={mobile ? "topLeft" : undefined} listHeight={mobile ? 160 : undefined}
                  virtual={customers.length > 100}
                  popupMatchSelectWidth={customers.length > 100}
                  showSearch
                  filterOption={false}
                  aria-label={`选择${label}`}
                  disabled={!customersReady}
                  value={selected}
                  placeholder={expanded ? `选择${label}` : `输入或选择${label}，可多选`}
                  searchValue={newCustomerNames[role] ?? ""}
                  onFocus={() => searchCustomers(newCustomerNames[role] ?? "")}
                  onSearch={(value) => {
                    setSameNameMatches(null);
                    setNewCustomerNames((current) => ({ ...current, [role]: value }));
                    searchCustomers(value);
                  }}
                  popupRender={(menu) => <>
                    {matches && sameNameNotice}
                    {menu}
                    {!matches && newCustomerNames[role]?.trim() && <div className="order-detail__party-create" onMouseDown={(event) => event.preventDefault()}>
                      <PermissionButton permission="customer.create" disabled={!customersReady} loading={customerCreate.pending} type="link" onClick={() => void addCustomer(role)}>
                        {`新建${label}：${newCustomerNames[role].trim()}`}
                      </PermissionButton>
                    </div>}
                  </>}
                  options={displayedCustomers}
                  onChange={(ids: number[]) => {
                    const { added, removed } = getPartySelectionDelta(selected, ids);
                    setSameNameMatches(null);
                    selectedCustomersRef.current = { ...selectedCustomersRef.current, [role]: ids };
                    setSelectedCustomers((current) => ({ ...current, [role]: ids }));
                    setNewCustomerNames((current) => ({ ...current, [role]: "" }));
                    searchCustomers("");
                    added.forEach((id) => onPartyEdit?.(meta.orderId!, { entity_type: "customer", entity_id: id, role, display_name: displayedCustomers.find((option) => option.value === id)?.label }));
                    removed.forEach((id) => onPartyEdit?.(meta.orderId!, { entity_type: "customer", entity_id: id, role, operation: "remove" }));
                  }}
                />
              </div>;
            })}
            {counterpartyRole ? <div className="order-detail__party-row">
                <span className="order-detail__party-label">合作方</span>
                <Select
                  mode="multiple"
                  placement={mobile ? "topLeft" : undefined} listHeight={mobile ? 160 : undefined}
                  virtual={counterparties.length > 100}
                  popupMatchSelectWidth={counterparties.length > 100}
                  showSearch
                  filterOption={false}
                  aria-label="选择合作方"
                  disabled={!counterpartiesReady}
                  value={selectedCounterpartyIds}
                  placeholder={expanded ? "选择合作方" : "输入或选择合作方，可多选"}
                  searchValue={newCounterpartyName}
                  onSearch={searchCounterparties}
                  popupRender={(menu) => <>
                    {counterpartyMatches && sameNameNotice}
                    {menu}
                    {!counterpartyMatches && newCounterpartyName.trim() && <div className="order-detail__party-create" onMouseDown={(event) => event.preventDefault()}>
                      <PermissionButton permission="counterparty.create" disabled={!counterpartiesReady} loading={counterpartyCreate.pending} type="link" onClick={() => void addCounterparty()}>
                        {`新建合作方：${newCounterpartyName.trim()}`}
                      </PermissionButton>
                    </div>}
                  </>}
                  options={displayedCounterparties}
                  onChange={(ids: number[]) => {
                    const { added, removed } = getPartySelectionDelta(selectedCounterpartyIds, ids);
                    selectedCounterpartyRef.current = ids;
                    setSelectedCounterpartyIds(ids);
                    searchCounterparties("");
                    const rolesById = new Map<number, Set<string>>();
                    for (const item of order?.counterparties ?? []) {
                      if (Number.isNaN(item.id)) continue;
                      const roles = rolesById.get(item.id) ?? new Set<string>();
                      roles.add(item.role);
                      rolesById.set(item.id, roles);
                    }
                    for (const item of partyDrafts ?? []) {
                      if (item.entity_type !== "counterparty" || item.operation === "remove") continue;
                      const roles = rolesById.get(item.entity_id) ?? new Set<string>();
                      roles.add(item.role);
                      rolesById.set(item.entity_id, roles);
                    }
                    const rolesFor = (id: number) => {
                      return [...(rolesById.get(id) ?? [counterpartyRole])];
                    };
                    for (const id of added) {
                      const display_name = displayedCounterparties.find(option => option.value === id)?.label;
                      for (const role of rolesFor(id)) {
                        onPartyEdit?.(meta.orderId!, { entity_type: "counterparty", entity_id: id, role, display_name });
                      }
                    }
                    removed.forEach((id) => rolesFor(id).forEach((role) => onPartyEdit?.(meta.orderId!, { entity_type: "counterparty", entity_id: id, role, operation: "remove" })));
                  }}
                />
              </div> : null}
          </Space>
        ) : null}
      </div>
    </OrderDetailSection>
  );
}
