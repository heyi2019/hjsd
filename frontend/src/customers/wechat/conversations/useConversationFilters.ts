import { usePartyOptionSearch } from "@/shared/forms/party-input/usePartyOptionSearch";
import { useId, useMemo, useState } from "react";
import { customersApi } from "@/shared/api/customers.api";
import { type WechatBusinessType, type WechatIntention, type WechatFollowupState } from "@/shared/api/wechat.api";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
const loadCustomerOptions = (keyword: string) => customersApi.options(keyword);

export function useConversationFilters(active: boolean, canReadCustomers: boolean, initialCustomerId?: number) {
  const [searchReset, setSearchReset] = useState(0);
  const [keyword, setKeyword] = useState("");
  const [messageKeyword, setMessageKeyword] = useState("");
  const [messagePeriod, setMessagePeriod] = useState<[string, string] | null>(null);
  const filterPanelId = useId();
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [ownerId, setOwnerId] = useState<number | undefined>();
  const [customerId, setCustomerId] = useState<number | undefined>(canReadCustomers ? initialCustomerId : undefined);
  const [filterSearchOpen, setFilterSearchOpen] = useState(false);
  const customerFilter = usePartyOptionSearch(loadCustomerOptions, active && canReadCustomers && filterSearchOpen);
  const filterCustomers = customerFilter.rows;
  const filterCustomerError = customerFilter.error?.message;
  const { employees, error: employeesError } = useEmployeeOptions(active);
  const [kind, setKind] = useState<"PRIVATE" | "GROUP" | undefined>();
  const [linked, setLinked] = useState<boolean | undefined>();
  const [businessType, setBusinessType] = useState<WechatBusinessType | undefined>();
  const [intention, setIntention] = useState<WechatIntention | undefined>();
  const [followupState, setFollowupState] = useState<WechatFollowupState | undefined>();
  const [followupStatus, setFollowupStatus] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const filters = useMemo(() => ({
    ...(keyword ? { keyword } : {}),
    ...(messageKeyword ? { message_keyword: messageKeyword } : {}),
    ...(messagePeriod ? { last_message_from: Date.parse(`${messagePeriod[0]}T00:00:00+08:00`) / 1000, last_message_to: Date.parse(`${messagePeriod[1]}T23:59:59+08:00`) / 1000 } : {}),
    ...(kind ? { kind } : {}), ...(linked === undefined ? {} : { linked }),
    ...(ownerId === undefined ? {} : { owner_id: ownerId }), ...(customerId === undefined ? {} : { customer_id: customerId }),
    ...(businessType ? { business_type: businessType } : {}), ...(intention ? { intention } : {}),
    ...(followupState ? { followup_state: followupState } : {}), ...(followupStatus ? { followup_status: followupStatus } : {}),
  }), [keyword, messageKeyword, messagePeriod, kind, linked, ownerId, customerId, businessType, intention, followupState, followupStatus]);
  const clearConversationFilters = () => {
    setPage(1);
    setKeyword(""); setSearchReset(count => count + 1); setMessageKeyword("");
    setKind(undefined); setOwnerId(undefined); setCustomerId(undefined); setLinked(undefined);
    setBusinessType(undefined); setIntention(undefined); setFollowupState(undefined);
    setFollowupStatus(undefined); setMessagePeriod(null);
  };
  function clearSearchField(field: "name" | "message") {
    if (!(field === "name" ? keyword : messageKeyword)) return;
    setPage(1);
    if (field === "name") setKeyword("");
    else setMessageKeyword("");
  }
  function submitSearch(name: string, message: string) {
    setPage(1);
    setKeyword(name.trim());
    setMessageKeyword(message.trim());
  }
  const moreFilterCount = [kind, ownerId, customerId, linked, businessType, followupState, followupStatus, messagePeriod].filter((value) => value !== undefined && value !== null).length;
  return {
    searchReset, messagePeriod, setMessagePeriod, filterPanelId, showMoreFilters, setShowMoreFilters,
    ownerId, setOwnerId, customerId, setCustomerId, setFilterSearchOpen, customerFilter, filterCustomers,
    filterCustomerError, employees, employeesError, kind, setKind, linked, setLinked, businessType,
    setBusinessType, intention, setIntention, followupState, setFollowupState, followupStatus,
    setFollowupStatus, page, setPage, filters, clearConversationFilters, clearSearchField, submitSearch, moreFilterCount
  };
}
