import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Tabs } from "antd";
import { useEffect, useState } from "react";
import { MemoryRouter, useInRouterContext, useLocation, useMatch } from "react-router-dom";
import { CustomerLeadPanel } from "./leads/CustomerLeadPanel";
import { WechatPanel } from "./wechat/WechatPanel";
import "./CustomersPage.css";
import "@h5/customers/H5CustomerLists.css";
import "@h5/customers/H5CustomerForms.css";
import { CustomerPanel } from "./profiles/CustomerPanel";
import { CounterpartyPanel } from "./counterparty/CounterpartyPanel";
import { useSession } from "../shared/state/session";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/DataTable";

export function CustomersPage(props: CustomersPageProps = {}) {
  const routed = useInRouterContext();
  return routed ? <CustomersPageContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CustomersPageContent {...props} /></MemoryRouter>;
}

type CustomersPageProps = {
  active?: boolean;
  focusCustomerId?: number;
  focusCounterpartyId?: number;
  customerOrderFilter?: { from?: string; to?: string };
  onClearCustomerOrderFilter?: () => void;
};

function CustomersPageContent({
  active = true,
  focusCustomerId,
  focusCounterpartyId,
  customerOrderFilter,
  onClearCustomerOrderFilter,
}: CustomersPageProps) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const counterpartyDetail = useMatch("/customers/counterparties/:id");
  const leadDetail = useMatch("/customers/leads/:id");
  const wechatPath = useMatch("/customers/wechat");
  const location = useLocation();
  const requestedCustomerId = wechatPath ? Number(new URLSearchParams(location.search).get("customer_id")) : 0;
  const wechatCustomerId = Number.isSafeInteger(requestedCustomerId) && requestedCustomerId > 0 ? requestedCustomerId : undefined;
  const customerDetail = useMatch("/customers/profiles/:id");
  const focusedCustomerId = focusCustomerId;
  const focusedCounterpartyId = focusCounterpartyId;
  const periodState = useBusinessPeriod();
  const orderEntry = customerOrderFilter ? JSON.stringify([customerOrderFilter.from, customerOrderFilter.to]) : null;
  const [customPeriodEntry, setCustomPeriodEntry] = useState<string | null>(null);
  const orderEntryAll = orderEntry !== null && customPeriodEntry !== orderEntry;
  useEffect(() => { setCustomPeriodEntry(null); }, [orderEntry]);
  const createdPeriod = customerOrderFilter && orderEntryAll ? null : periodState.period;
  const createdPeriodState = {
    ...periodState,
    period: createdPeriod,
    setPeriod: (period: { from: string; to: string }) => { setCustomPeriodEntry(orderEntry); periodState.setPeriod(period); },
    useCurrentPeriod: () => { setCustomPeriodEntry(orderEntry); periodState.useCurrentPeriod(); },
    usePreviousPeriod: () => { setCustomPeriodEntry(orderEntry); periodState.usePreviousPeriod(); },
    useAllPeriods: () => { setCustomPeriodEntry(orderEntry); periodState.useAllPeriods(); },
  };
  const createdPicker = <BusinessPeriodPicker label="客户中心创建日期区间" state={createdPeriodState} showAll />;
  const [activeTab, setActiveTab] = useState(wechatPath ? "wechat" : mobile && leadDetail ? "leads" : mobile && counterpartyDetail || focusedCounterpartyId ? "counterparties" : "customers");
  useEffect(() => { if (active && wechatPath) setActiveTab("wechat"); }, [active, wechatPath?.pathname]);
  useEffect(() => {
    if (focusedCounterpartyId) setActiveTab("counterparties");
    else if (focusedCustomerId || customerOrderFilter) setActiveTab("customers");
  }, [focusedCounterpartyId, focusedCustomerId, Boolean(customerOrderFilter), customerOrderFilter?.from, customerOrderFilter?.to]);
  useEffect(() => {
    if (!mobile) return;
    if (leadDetail) setActiveTab("leads");
    else if (counterpartyDetail) setActiveTab("counterparties");
    else if (customerDetail) setActiveTab("customers");
  }, [mobile, leadDetail?.pathname, counterpartyDetail?.pathname, customerDetail?.pathname]);
  const waitingForPeriod = active && !periodState.ready && !periodState.error;
  return (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <section className={mobile ? "ui-stack h5-customers" : "ui-stack"}>
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          { key: "customers", label: "客户档案", children: <CustomerPanel active={active && periodState.ready && activeTab === "customers"} waitingForPeriod={waitingForPeriod && activeTab === "customers"} focusId={focusedCustomerId} orderFilter={customerOrderFilter} onClearOrderFilter={onClearCustomerOrderFilter} createdPeriod={createdPeriod} onClearCreatedPeriod={createdPeriodState.useAllPeriods} createdPicker={<BusinessPeriodPicker label="客户中心创建日期区间" state={createdPeriodState} showAll />} /> },
          { key: "counterparties", label: mobile ? "合作方" : "合作方（同行/供货方/平台）", children: <CounterpartyPanel active={active && periodState.ready && activeTab === "counterparties"} focusId={focusedCounterpartyId} createdPeriod={createdPeriod} onClearCreatedPeriod={createdPeriodState.useAllPeriods} createdPicker={createdPicker} /> },
          { key: "leads", label: "客户需求池", children: <CustomerLeadPanel active={active && periodState.ready && activeTab === "leads"} createdPeriod={createdPeriod} onClearCreatedPeriod={createdPeriodState.useAllPeriods} createdPicker={createdPicker} /> },
          ...(can("wechat.read") ? [{ key: "wechat", label: "微信线索", children: <WechatPanel key={`${wechatPath?.pathname ?? ""}:${wechatCustomerId ?? ""}`} active={active && activeTab === "wechat"} initialCustomerId={wechatCustomerId} /> }] : []),
        ]}
      />
    </section>
    </DataTableLoadingProvider>
  );
}

