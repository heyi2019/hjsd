import { OrderDetailDescriptions } from "./OrderDetailDescriptions";
import { Descriptions, Input, Space } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OrderDraft } from "./editing/editor-types";
import type { PartyAddition } from "./editing/editor-types";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import { customersApi, counterpartiesApi } from "../../../shared/api/customers.api";
import { appMessage } from "../../../shared/ui/appFeedback";
import { normalizeError } from "../../../shared/api/client";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { ErrorBanner, PermissionButton, Select } from "../../../shared/ui";
import { usePartyOptions } from "./usePartyOptions";
import { buildCustomerOptions, getPartySelectionDelta, resolvePartySelection } from "./party-selection";
import {
  OrderSectionHeading,
  type OrderDetailMeta,
} from "./OrderDetail.shared";

type SameNameMatches = { name: string; role: string; options: { value: number; label: string }[] };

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
  const order = detail?.orders.find((item) => item.order_id === meta.orderId);
  const customerRoles = order?.order_type === "DG"
    ? [{ role: "CONSIGNOR", label: "委托方" }]
    : order?.order_type === "TH"
      ? [{ role: "BUYER", label: "买家" }]
      : [{ role: "SELLER", label: "卖家" }, { role: "BUYER", label: "买家" },
        ...(order?.customers?.some((item) => item.role === "INSTALLMENT_CUSTOMER") ? [{ role: "INSTALLMENT_CUSTOMER", label: "分期客户" }] : [])];
  const counterpartyRole = order?.order_type === "DG" ? "PLATFORM" : order?.order_type === "TH" ? "PEER" : null;
  const [customerCreateError, setCustomerCreateError] = useState<{ message: string; code?: string } | null>(null);
  const [counterpartyCreateError, setCounterpartyCreateError] = useState<{ message: string; code?: string } | null>(null);
  const [selectedCustomers, setSelectedCustomers] = useState<Record<string, number[]>>({});
  const selectedCustomersRef = useRef(selectedCustomers);
  selectedCustomersRef.current = selectedCustomers;
  const [selectedCounterpartyIds, setSelectedCounterpartyIds] = useState<number[]>([]);
  const selectedCounterpartyRef = useRef(selectedCounterpartyIds);
  selectedCounterpartyRef.current = selectedCounterpartyIds;
  const [newCustomerNames, setNewCustomerNames] = useState<Record<string, string>>({});
  const [newCounterpartyName, setNewCounterpartyName] = useState("");
  const [sameNameMatches, setSameNameMatches] = useState<SameNameMatches | null>(null);
  const matchesFor = (role: string | null, name: string) =>
    sameNameMatches && sameNameMatches.role === role && sameNameMatches.name === name.trim() ? sameNameMatches : null;
  const { customers, setCustomers, customersReady, customersError, retryCustomers, searchCustomers,
    counterparties, setCounterparties, counterpartiesReady, counterpartiesError, retryCounterparties,
    searchCounterparties: searchCounterpartyOptions } = usePartyOptions(
      editing, meta.orderId, counterpartyRole, selectedCustomersRef, selectedCounterpartyRef,
    );
  const searchCounterparties = (keyword: string) => {
    setSameNameMatches(null);
    setNewCounterpartyName(keyword);
    searchCounterpartyOptions(keyword);
  };
  useEffect(() => { setNewCounterpartyName(""); }, [editing, counterpartyRole, meta.orderId]);
  const customerOptions = useMemo(() => buildCustomerOptions([
    ...(order?.customers ?? []),
    ...(partyDrafts ?? []).filter((item) => item.entity_type === "customer" && item.display_name).map((item) => ({ id: item.entity_id, display_name: item.display_name! })),
  ], customers), [order?.customers, customers, partyDrafts]);
  const counterpartyOptions = useMemo(() => {
    const selected = new Set(selectedCounterpartyIds);
    const available = new Set(counterparties.map((item) => item.id));
    const historical = [...(order?.counterparties ?? []), ...(partyDrafts ?? []).filter((item) => item.entity_type === "counterparty" && item.display_name).map((item) => ({ id: item.entity_id, display_name: item.display_name! }))].filter((item) => {
      if (!selected.has(item.id) || available.has(item.id)) return false;
      available.add(item.id);
      return true;
    });
    return [
      ...historical.map((item) => ({ value: item.id, label: item.display_name })),
      ...counterparties.map((item) => ({ value: item.id, label: `${item.counterparty_no} · ${item.display_name}` })),
    ];
  }, [order?.counterparties, counterparties, selectedCounterpartyIds, partyDrafts]);
  const customerCreate = useKeyedAsyncAction("order-party-customer", String(meta.orderId ?? "closed"));
  const counterpartyCreate = useKeyedAsyncAction("order-party-counterparty", String(meta.orderId ?? "closed"));
  const session = useRequestSession(editing ? meta.orderId : null);

  useEffect(() => {
    setNewCustomerNames({});
    setCustomerCreateError(null);
    setCounterpartyCreateError(null);
    setSameNameMatches(null);
  }, [editing, meta.orderId]);

  useEffect(() => {
    if (!editing) return;
    const { customerIds, counterpartyIds } = resolvePartySelection(order?.customers ?? [], order?.counterparties ?? [], partyDrafts ?? []);
    selectedCustomersRef.current = customerIds;
    setSelectedCustomers(customerIds);
    selectedCounterpartyRef.current = counterpartyIds;
    setSelectedCounterpartyIds(counterpartyIds);
  }, [editing, order, partyDrafts]);

  const addCustomer = async (role: string) => {
    const name = (newCustomerNames[role] ?? "").trim();
    const orderId = meta.orderId;
    if (!name || !orderId || !customersReady) return;
    const submittedSession = session.current();
    await customerCreate.run(async () => {
      setCustomerCreateError(null);
      try {
        const candidates = await customersApi.options(name, true);
        if (!session.isCurrent(submittedSession)) return;
        if (candidates.length > 1) {
          setSameNameMatches({ name, role, options: buildCustomerOptions([], candidates) });
          return;
        }
        const [existing] = candidates;
        const customer = existing
          ?? (await customersApi.create({ display_name: name })).customer;
        if (!session.isCurrent(submittedSession)) {
          if (!existing) appMessage.warning("客户已创建，订单已切换，请重新选择");
          return;
        }
        setCustomers((current) => current.some((item) => item.id === customer.id) ? current : [...current, customer]);
        if (!selectedCustomersRef.current[role]?.includes(customer.id)) {
          selectedCustomersRef.current = { ...selectedCustomersRef.current, [role]: [...(selectedCustomersRef.current[role] ?? []), customer.id] };
          setSelectedCustomers((current) => ({ ...current, [role]: [...(current[role] ?? []), customer.id] }));
          onPartyEdit?.(orderId, { entity_type: "customer", entity_id: customer.id, role, display_name: customer.display_name });
        }
        setNewCustomerNames((current) => ({ ...current, [role]: "" }));
        searchCustomers("");
      } catch (error) {
        const normalized = normalizeError(error);
        if (session.isCurrent(submittedSession)) setCustomerCreateError(normalized);
        else appMessage.error(normalized.message);
      }
    });
  };

  const addCounterparty = async () => {
    const name = newCounterpartyName.trim();
    const orderId = meta.orderId;
    if (!name || !orderId || !counterpartiesReady) return;
    const submittedSession = session.current();
    await counterpartyCreate.run(async () => {
      setCounterpartyCreateError(null);
      try {
        if (!counterpartyRole) return;
        const candidates = await counterpartiesApi.options(counterpartyRole, name, true);
        if (!session.isCurrent(submittedSession)) return;
        if (candidates.length > 1) {
          setSameNameMatches({ name, role: counterpartyRole, options: candidates.map((item) => ({
            value: item.id, label: `${item.counterparty_no} · ${item.display_name}`,
          })) });
          return;
        }
        const [existing] = candidates;
        const counterparty = existing
          ?? (await counterpartiesApi.create({ display_name: name, type: counterpartyRole }));
        if (!session.isCurrent(submittedSession)) {
          if (!existing) appMessage.warning("合作方已创建，订单已切换，请重新选择");
          return;
        }
        setCounterparties((current) => current.some((item) => item.id === counterparty.id) ? current : [...current, counterparty]);
        if (!selectedCounterpartyRef.current.includes(counterparty.id)) {
          selectedCounterpartyRef.current = [...selectedCounterpartyRef.current, counterparty.id];
          setSelectedCounterpartyIds((current) => [...current, counterparty.id]);
          onPartyEdit?.(orderId, { entity_type: "counterparty", entity_id: counterparty.id, role: counterpartyRole, display_name: counterparty.display_name });
        }
        searchCounterparties("");
      } catch (error) {
        const normalized = normalizeError(error);
        if (session.isCurrent(submittedSession)) setCounterpartyCreateError(normalized);
        else appMessage.error(normalized.message);
      }
    });
  };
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
    <div className="order-detail__section order-detail__section--party">
      <OrderSectionHeading title="参与方信息" />
      <div className="order-detail__meta">
        <OrderDetailDescriptions columns={4}>
          {displayFields.map((field) => <Descriptions.Item key={field.key} className={field.className} label={field.label}>
            {editing && field.key.startsWith("order-extra-") ? (
              <Input
                aria-label={`编辑${field.label}`}
                value={String(orderDraft?.form_extra?.[field.key.replace("order-extra-", "")] ?? field.value ?? "")}
                onChange={(event) => onOrderExtraChange?.(field.key.replace("order-extra-", ""), event.target.value)}
              />
            ) : field.value}
          </Descriptions.Item>)}
        </OrderDetailDescriptions>
        {editing && meta.orderId != null ? (
          <Space direction="vertical" className="order-detail__party-editor">
            <ErrorBanner error={customersError} onRetry={retryCustomers} />
            <ErrorBanner error={counterpartiesError} onRetry={() => { setNewCounterpartyName(""); retryCounterparties(); }} />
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
                  virtual={customers.length > 100}
                  popupMatchSelectWidth={customers.length > 100}
                  showSearch
                  filterOption={false}
                  aria-label={`选择${label}`}
                  disabled={!customersReady}
                  value={selected}
                  placeholder={`输入或选择${label}，可多选`}
                  searchValue={newCustomerNames[role] ?? ""}
                  onFocus={() => searchCustomers(newCustomerNames[role] ?? "", true)}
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
                  virtual={counterparties.length > 100}
                  popupMatchSelectWidth={counterparties.length > 100}
                  showSearch
                  filterOption={false}
                  aria-label="选择合作方"
                  disabled={!counterpartiesReady}
                  value={selectedCounterpartyIds}
                  placeholder="输入或选择合作方，可多选"
                  searchValue={newCounterpartyName}
                  onSearch={searchCounterparties}
                  popupRender={(menu) => <>
                    {counterpartyMatches && sameNameNotice}
                    {menu}
                    {!counterpartyMatches && newCounterpartyName.trim() && <div className="order-detail__party-create" onMouseDown={(event) => event.preventDefault()}>
                      <PermissionButton permission="counterparty.manage" disabled={!counterpartiesReady} loading={counterpartyCreate.pending} type="link" onClick={() => void addCounterparty()}>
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
                    added.forEach((id) => rolesFor(id).forEach((role) => onPartyEdit?.(meta.orderId!, { entity_type: "counterparty", entity_id: id, role, display_name: displayedCounterparties.find((option) => option.value === id)?.label })));
                    removed.forEach((id) => rolesFor(id).forEach((role) => onPartyEdit?.(meta.orderId!, { entity_type: "counterparty", entity_id: id, role, operation: "remove" })));
                  }}
                />
              </div> : null}
          </Space>
        ) : null}
      </div>
    </div>
  );
}
