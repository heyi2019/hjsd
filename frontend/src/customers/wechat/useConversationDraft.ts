import { usePartyOptionSearch } from "@/shared/forms/party-input/usePartyOptionSearch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { customersApi, type CustomerOption } from "../../shared/api/customers.api";
import { type WechatConversation } from "../../shared/api/wechat.api";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
const loadCustomerOptions = (keyword: string) => customersApi.options(keyword);

export function useConversationDraft(active: boolean, canReadCustomers: boolean, target: WechatConversation | null) {
  const [followupDirty, setFollowupDirty] = useState(false);
  const followupPendingRef = useRef(false);
  const [followupPending, setFollowupPendingState] = useState(false);
  const setFollowupPending = useCallback((value: boolean) => { followupPendingRef.current = value; setFollowupPendingState(value); }, []);
  const customerSearch = usePartyOptionSearch(loadCustomerOptions, active && canReadCustomers && Boolean(target?.can_manage));
  const options = customerSearch.rows;
  const [knownCustomers, setKnownCustomers] = useState<CustomerOption[]>([]);
  const [customerIds, setCustomerIds] = useState<number[]>([]);
  const [customerError, setCustomerError] = useState("");
  useEffect(() => {
    if (!target || !options.length) return;
    const selected = new Set([...target.customer_ids, ...customerIds]);
    const matches = options.filter(option => selected.has(option.id));
    if (!matches.length) return;
    setKnownCustomers(current => {
      const existing = new Map(current.map(option => [option.id, option]));
      let changed = false;
      for (const option of matches) {
        const before = existing.get(option.id);
        if (before?.customer_no === option.customer_no && before.display_name === option.display_name) continue;
        existing.set(option.id, option);
        changed = true;
      }
      return changed ? [...existing.values()] : current;
    });
  }, [target, options, customerIds]);
  const knownCustomersRequest = useLatestRequest();
  const selectedCustomerIds = useMemo(() => new Set(customerIds), [customerIds]);
  const associationDirty = target != null && (target.customer_ids.length !== selectedCustomerIds.size
    || target.customer_ids.some(id => !selectedCustomerIds.has(id)));
  return {
    followupDirty, setFollowupDirty, followupPendingRef, followupPending, setFollowupPending,
    customerSearch, options, knownCustomers, setKnownCustomers, customerIds, setCustomerIds, customerError,
    setCustomerError, knownCustomersRequest, selectedCustomerIds, associationDirty
  };
}
