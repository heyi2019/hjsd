import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { customersApi } from "../../../shared/api/customers.api";
import { counterpartiesApi } from "../../../shared/api/counterparties.api";
import type { CounterpartyOption } from "../../../shared/api/counterparties.api";
import type { CustomerOption } from "../../../shared/api/customers.api";
import { normalizeError } from "../../../shared/api/client";
import { mergePartySearch } from "./party-selection";

/** 参与方候选项的加载、搜索及旧请求失效。 */
export function usePartyOptions(
  canLinkCustomers: boolean, orderId: number | null | undefined, counterpartyRole: string | null,
  selectedCustomersRef: MutableRefObject<Record<string, number[]>>,
  selectedCounterpartyRef: MutableRefObject<number[]>,
) {
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const customerSearchToken = useLatestRequest();
  const customerSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [counterparties, setCounterparties] = useState<CounterpartyOption[]>([]);
  const counterpartySearchToken = useLatestRequest();
  const counterpartySearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [customersReady, setCustomersReady] = useState(false);
  const [counterpartiesReady, setCounterpartiesReady] = useState(false);
  const [customersError, setCustomersError] = useState<{ message: string; code?: string; keyword?: string } | null>(null);
  const [counterpartiesError, setCounterpartiesError] = useState<{ message: string; code?: string; keyword?: string } | null>(null);
  const [customerRetry, setCustomerRetry] = useState(0);
  const [counterpartyRetry, setCounterpartyRetry] = useState(0);

  useEffect(() => {
    if (!canLinkCustomers) return;
    let cancelled = false;
    setCustomersReady(false);
    setCustomersError(null);
    const request = customerSearchToken.start();
    void customersApi.options().then((rows) => {
      if (!cancelled && customerSearchToken.isCurrent(request)) { setCustomers(rows); setCustomersReady(true); }
    }).catch((error) => { if (!cancelled && customerSearchToken.isCurrent(request)) setCustomersError(normalizeError(error)); });
    return () => { cancelled = true; customerSearchToken.invalidate(); if (customerSearchTimer.current) clearTimeout(customerSearchTimer.current); };
  }, [canLinkCustomers, customerRetry, orderId]);

  const searchCustomers = (keyword: string) => {
    if (!canLinkCustomers) return;
    const request = customerSearchToken.start();
    if (customerSearchTimer.current) clearTimeout(customerSearchTimer.current);
    setCustomersError(null);
    const retained = new Set(Object.values(selectedCustomersRef.current).flat());
    setCustomers((current) => current.filter((item) => retained.has(item.id)));
    customerSearchTimer.current = setTimeout(() => {
      void customersApi.options(keyword).then((rows) => {
        if (!customerSearchToken.isCurrent(request)) return;
        const selected = new Set(Object.values(selectedCustomersRef.current).flat());
        setCustomers((current) => mergePartySearch(current, rows, selected));
        setCustomersError(null);
      }).catch((error) => { if (customerSearchToken.isCurrent(request)) setCustomersError({ ...normalizeError(error), keyword }); });
    }, 300);
  };

  useEffect(() => {
    if (!counterpartyRole) return;
    const request = counterpartySearchToken.start();
    setCounterpartiesReady(false);
    setCounterpartiesError(null);
    setCounterparties([]);
    void counterpartiesApi.options().then((rows) => {
      if (counterpartySearchToken.isCurrent(request)) { setCounterparties(rows); setCounterpartiesReady(true); }
    }).catch((error) => { if (counterpartySearchToken.isCurrent(request)) setCounterpartiesError(normalizeError(error)); });
    return () => { counterpartySearchToken.invalidate(); if (counterpartySearchTimer.current) clearTimeout(counterpartySearchTimer.current); };
  }, [counterpartyRole, counterpartyRetry, orderId]);

  const searchCounterparties = (keyword: string) => {
    const request = counterpartySearchToken.start();
    if (counterpartySearchTimer.current) clearTimeout(counterpartySearchTimer.current);
    if (!counterpartyRole) return;
    setCounterpartiesError(null);
    const retained = new Set(selectedCounterpartyRef.current);
    setCounterparties((current) => current.filter((item) => retained.has(item.id)));
    counterpartySearchTimer.current = setTimeout(() => {
      void counterpartiesApi.options(undefined, keyword).then((rows) => {
        if (!counterpartySearchToken.isCurrent(request)) return;
        const selected = new Set(selectedCounterpartyRef.current);
        setCounterparties((current) => mergePartySearch(current, rows, selected));
        setCounterpartiesError(null);
      }).catch((error) => { if (counterpartySearchToken.isCurrent(request)) setCounterpartiesError({ ...normalizeError(error), keyword }); });
    }, 300);
  };

  return { customers, setCustomers, customersReady, customersError,
    retryCustomers: () => customersError?.keyword !== undefined
      ? searchCustomers(customersError.keyword)
      : setCustomerRetry((value) => value + 1),
    searchCustomers,
    counterparties, setCounterparties, counterpartiesReady, counterpartiesError,
    retryCounterparties: () => counterpartiesError?.keyword !== undefined
      ? searchCounterparties(counterpartiesError.keyword)
      : setCounterpartyRetry((value) => value + 1),
    searchCounterparties };
}
