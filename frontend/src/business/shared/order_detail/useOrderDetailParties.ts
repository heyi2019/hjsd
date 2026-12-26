import { usePartyCreateKey } from "@/shared/forms/party-input/usePartyCreateKey";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PartyAddition } from "./editing/editor-types";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import { customersApi } from "../../../shared/api/customers.api";
import { counterpartiesApi } from "../../../shared/api/counterparties.api";
import { appMessage } from "../../../shared/ui/appFeedback";
import { normalizeError } from "../../../shared/api/client";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useOptionSet } from "../../../shared/lib/optionSets";
import { useSession } from "../../../shared/state/session";
import { usePartyOptions } from "./usePartyOptions";
import { buildCustomerOptions, resolvePartySelection } from "./party-selection";
import type { OrderDetailMeta } from "./OrderDetail.shared";

type SameNameMatches = { name: string; role: string; options: { value: number; label: string }[] };

export function useOrderDetailParties({ meta, detail, editing, partyDrafts, onPartyEdit }: {
  meta: OrderDetailMeta;
  detail?: AccountExecutionDetail | null;
  editing: boolean;
  partyDrafts?: PartyAddition[];
  onPartyEdit?: (orderId: number, addition: PartyAddition) => void;
}) {
  const order = detail?.orders.find((item) => item.order_id === meta.orderId);
  const { can } = useSession();
  const canEdit = editing && can("order.update");
  const canLinkCustomers = canEdit && can("customer.read") && can("order.link.customer");
  const canLinkCounterparties = canEdit && can("counterparty.read") && can("order.link.counterparty");
  const counterpartyTypes = useOptionSet("COUNTERPARTY_TYPE");
  const customerRoles = !canLinkCustomers ? [] : order?.order_type === "DG"
    ? [{ role: "CONSIGNOR", label: "委托方" }]
    : order?.order_type === "TH"
      ? [{ role: "BUYER", label: "买家" }]
      : [{ role: "SELLER", label: "卖家" }, { role: "BUYER", label: "买家" },
        ...(order?.customers?.some((item) => item.role === "INSTALLMENT_CUSTOMER") ? [{ role: "INSTALLMENT_CUSTOMER", label: "分期客户" }] : [])];
  const counterpartyRole = !canLinkCounterparties ? null
    : order?.order_type === "DG" ? "PLATFORM" : order?.order_type === "TH" ? "PEER" : null;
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
      canLinkCustomers, meta.orderId, counterpartyRole, selectedCustomersRef, selectedCounterpartyRef,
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
  const session = useRequestSession(editing ? `${meta.orderId}:${canLinkCustomers}:${counterpartyRole}` : null);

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

  const customerKey = usePartyCreateKey();
  const counterpartyKey = usePartyCreateKey();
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
          ?? (await customersApi.create({ display_name: name }, customerKey(submittedSession, { name, role }))).customer;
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
        const candidates = await counterpartiesApi.options(undefined, name, true);
        if (!session.isCurrent(submittedSession)) return;
        if (candidates.length > 1) {
          setSameNameMatches({ name, role: counterpartyRole, options: candidates.map((item) => ({
            value: item.id, label: `${item.counterparty_no} · ${item.display_name}`,
          })) });
          return;
        }
        const [existing] = candidates;
        const availableTypes = (counterpartyTypes ?? []).filter((item) => !item.disabled);
        const defaultType = availableTypes.find((item) => item.is_default) ?? availableTypes[0];
        if (!existing && !defaultType) throw new Error("没有可用的合作方类型，请先在配置中心设置");
        const counterparty = existing
          ?? (await counterpartiesApi.create({ display_name: name, type: defaultType!.value },
            counterpartyKey(submittedSession, { name, type: defaultType!.value })));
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
  return {
    order, customerRoles, counterpartyRole, customers, counterparties,
    customersReady, customersError, retryCustomers, searchCustomers,
    counterpartiesReady, counterpartiesError, retryCounterparties, searchCounterparties,
    selectedCustomers, selectedCustomersRef, setSelectedCustomers,
    selectedCounterpartyIds, selectedCounterpartyRef, setSelectedCounterpartyIds,
    newCustomerNames, setNewCustomerNames, newCounterpartyName,
    setSameNameMatches, matchesFor, customerOptions, counterpartyOptions,
    customerCreate, counterpartyCreate, customerCreateError, counterpartyCreateError,
    addCustomer, addCounterparty,
  };
}
