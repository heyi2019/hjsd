import { PageLoading } from "@/shared/ui/PageLoading";
import { RetainedPanel } from "../shared/ui/RetainedPanel";
import type { Dayjs } from "dayjs";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { isH5CustomerDetail } from "@h5/customers/shared/useH5CustomerNavigation";
import { Tabs } from "antd";
import { Suspense, useEffect, useState } from "react";
import { MemoryRouter, useInRouterContext, useLocation, useMatch } from "react-router-dom";
import { CustomerLeadPanel, CustomerPanel, CounterpartyPanel } from "./customerPanels";
import "./CustomersPage.css";
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/customers/shared/H5CustomerLists.css";
import { useSession } from "../shared/state/session";
import "@h5/customers/shared/H5CustomerForms.css";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTableLoading";
import { readListDefaults } from "../shared/lib/lists/listColumns";
import { useIdlePreload } from "../shared/hooks/useIdlePreload";
import { preloadLabel } from "../shared/ui/preloadLabel";

const panels = { CUSTOMER: CustomerPanel, COUNTERPARTY: CounterpartyPanel, LEAD: CustomerLeadPanel };
const warmDirectory: Record<string, () => Promise<unknown>> = {
  customers: () => Promise.all([CustomerPanel.preload(), readListDefaults("CUSTOMER")]),
  counterparties: () => Promise.all([CounterpartyPanel.preload(), readListDefaults("COUNTERPARTY")]),
  leads: () => Promise.all([CustomerLeadPanel.preload(), readListDefaults("LEAD")]),
};

function customerTabLabel(label: string, scope: keyof typeof panels) {
  return preloadLabel(label, () => {
    void panels[scope].preload();
    void readListDefaults(scope).catch(() => undefined);
  });
}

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

function useCreatedFilter(orderEntry: string | null = null) {
  const [selection, setSelection] = useState<{ entry: string | null; range: [Dayjs, Dayjs] } | null>(null);
  useEffect(() => { setSelection(null); }, [orderEntry]);
  const range = selection?.entry === orderEntry ? selection.range : null;
  const createdPeriod = range && { from: range[0].format("YYYY-MM-DD"), to: range[1].format("YYYY-MM-DD") };
  const clearCreatedPeriod = () => setSelection(null);
  const createdPicker = <BusinessPeriodPicker label="客户中心创建日期区间" value={range}
    onChange={next => setSelection(next && { entry: orderEntry, range: next })} />;
  return { createdPeriod, onClearCreatedPeriod: clearCreatedPeriod, createdPicker };
}

function CustomersPageContent({
  active = true,
  focusCustomerId,
  focusCounterpartyId,
  customerOrderFilter,
  onClearCustomerOrderFilter,
}: CustomersPageProps) {
  const mobile = useH5Viewport();
  const counterpartyDetail = useMatch("/customers/counterparties/:id");
  const leadDetail = useMatch("/customers/leads/:id");
  const leadByNumber = useMatch("/customers/leads/by-number/:leadNo")?.params.leadNo;
  const counterpartyByNumber = useMatch("/customers/counterparties/by-number/:number")?.params.number;
  const { pathname, search } = useLocation();
  const entryTab = new URLSearchParams(search).get("tab");
  const leadListEntry = entryTab === "leads";
  const customerDetail = useMatch("/customers/profiles/:id");
  const focusedCustomerId = focusCustomerId;
  const focusedCounterpartyId = focusCounterpartyId;
  const periodState = useBusinessPeriod();
  const orderEntry = customerOrderFilter ? JSON.stringify([customerOrderFilter.from, customerOrderFilter.to]) : null;
  const directoryFilter = useCreatedFilter(orderEntry);
  const leadFilter = useCreatedFilter();
  const { can } = useSession();
  const allowed = ["customers", "counterparties", "leads"].filter(key => can(key === "counterparties" ? "counterparty.read" : key === "leads" ? "lead.read" : "customer.read"));
  const [requestedTab, setActiveTab] = useState((leadByNumber || leadListEntry || mobile && leadDetail) ? "leads" : mobile && counterpartyDetail || focusedCounterpartyId || counterpartyByNumber || entryTab === "counterparties" ? "counterparties" : "customers");
  const activeTab = allowed.includes(requestedTab) ? requestedTab : allowed[0];
  useEffect(() => {
    if (leadByNumber || leadListEntry) setActiveTab("leads");
    else if (focusedCounterpartyId || counterpartyByNumber || entryTab === "counterparties") setActiveTab("counterparties");
    else if (focusedCustomerId || customerOrderFilter) setActiveTab("customers");
  }, [leadByNumber, leadListEntry, counterpartyByNumber, entryTab, focusedCounterpartyId, focusedCustomerId, Boolean(customerOrderFilter), customerOrderFilter?.from, customerOrderFilter?.to]);
  useEffect(() => {
    if (!mobile) return;
    if (leadDetail) setActiveTab("leads");
    else if (counterpartyDetail) setActiveTab("counterparties");
    else if (customerDetail) setActiveTab("customers");
  }, [mobile, leadDetail?.pathname, counterpartyDetail?.pathname, customerDetail?.pathname]);
  const showingList = !mobile || !isH5CustomerDetail(pathname, can);
  // 只准备已授权的相邻页签代码和列配置，客户资料仍由选中的面板读取。
  // 手机上保留页签意图预取，避免首访百条档案时并发准备其他目录。
  useIdlePreload(active && !mobile && periodState.ready && showingList, allowed.filter(key => key !== activeTab).map(key => warmDirectory[key]));
  const openingProfiles = active && activeTab === "customers";
  const waitingForPeriod = active && !periodState.ready && !periodState.error;
  const directory = (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <section className={mobile ? `ui-stack h5-customers${showingList ? " h5-report-layout" : ""}` : "ui-stack desktop-center customers-desktop"}>
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      {!allowed.length && <p role="status">暂无可查看的客户资料</p>}
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          { key: "customers", label: customerTabLabel("客户档案", "CUSTOMER"), children: <CustomerPanel active={active && periodState.ready && activeTab === "customers"} waitingForPeriod={waitingForPeriod && activeTab === "customers"} focusId={focusedCustomerId} orderFilter={customerOrderFilter} onClearOrderFilter={onClearCustomerOrderFilter} {...directoryFilter} /> },
          { key: "counterparties", label: customerTabLabel(mobile ? "合作方" : "合作方（同行/供货方/平台）", "COUNTERPARTY"), children: <CounterpartyPanel counterpartyNo={active ? counterpartyByNumber : undefined} active={active && periodState.ready && activeTab === "counterparties"} focusId={focusedCounterpartyId} {...directoryFilter} /> },
          { key: "leads", label: customerTabLabel("客户需求池", "LEAD"), children: <CustomerLeadPanel leadNo={active ? leadByNumber : undefined} active={active && periodState.ready && activeTab === "leads"} {...leadFilter} /> },
        ].filter(item => allowed.includes(item.key)).map(item => ({
          ...item,
          children: <RetainedPanel active={active && activeTab === item.key}>
            {/* 客户档案接续外壳的加载提示，直到真实列表或行骨架接手。 */}
            <Suspense fallback={<PageLoading area={openingProfiles && item.key === activeTab ? "page" : "panel"} immediate={openingProfiles && item.key === activeTab} />}>{item.children}</Suspense>
          </RetainedPanel>,
        }))}
      />
    </section>
    </DataTableLoadingProvider>
  );
  // 路由仍会更新，停用后的其他中心切换不必重绘客户页签。
  return <RetainedPanel active={active}>{directory}</RetainedPanel>;
}

