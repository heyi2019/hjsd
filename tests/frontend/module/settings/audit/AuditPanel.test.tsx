import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { AuditPanel } from "@/settings/audit/AuditPanel";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { auditApi } from "@/shared/api/reports.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache, loadOptionSets } from "@/shared/lib/options/optionSets";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
import type { AuditLogRow } from "@/shared/api/types/ops";
import { listResponse } from "@fixtures/shared/api/api-responses";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;

const rows: AuditLogRow[] = [
  { id: 1, occurred_at: "2026-10-01", actor: "admin", actor_display_name: "审计经办人", action: "ORDER_CREATE", entity_type: "order", entity_id: "10", reason: null },
];

let ui: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  vi.mocked(auditApi.list).mockResolvedValue(listResponse(rows));
  vi.mocked(auditApi.actions).mockResolvedValue(["ORDER_CREATE"]);
  vi.mocked(auditApi.entityTypes).mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi.scopes).mockResolvedValue([
    { code: "CUSTOMER", label: "客户建档", group: "PARTY" },
    { code: "HS", label: "回收建单", group: "ORDER" },
  ]);
  vi.mocked(auditApi.actors).mockResolvedValue([{ username: "old-account", display_name: "离职员工" }, { username: "admin", display_name: "审计经办人" }]);
  vi.mocked(auditApi.entityIds).mockImplementation(async (_type, keyword) => ["HS0067", "不存在", "1", "10"].filter((id) => id.includes(keyword)));
});

async function selectOrderType() {
  await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
  await ui.click(await screen.findByText("订单", { selector: ".ant-select-item-option-content" }));
}

async function selectEntityId(value: string, label = value) {
  const input = screen.getByRole("combobox", { name: "对象编号" });
  await ui.type(input, value);
  await ui.click(await screen.findByText(label, { selector: ".ant-select-item-option-content" }));
}

describe("AuditPanel：审计记录", () => {
  it("审计列表和列配置并行读取，配置返回前不显示稍后隐藏的字段", async () => {
    let finish!: (value: Awaited<ReturnType<typeof listColumnsApi.all>>) => void;
    vi.mocked(listColumnsApi.all).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderLight(<AuditPanel />, { user: "admin" });
    await waitFor(() => expect(auditApi.list).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    expect(screen.queryByText("审计经办人")).toBeNull();
    await act(async () => finish([{ code: "AUDIT_LOG", label: "审计记录", columns: [
      { key: "occurred_at", label: "时间", is_visible: false, locked: false, sort_order: 0 },
    ] }]));
    expect(await screen.findByText("审计经办人")).toBeVisible();
    expect(screen.queryByRole("columnheader", { name: "时间" })).toBeNull();
    expect(auditApi.list).toHaveBeenCalledTimes(1);
    act(() => updateListColumnScope({ code: "AUDIT_LOG", label: "审计记录", columns: [] }));
  });

  it.each([true, false])("手机审计时间线仅合并同一天的日期，保留详情入口（同日 %s）", async (sameDay) => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...base, media: query, matches: query.includes("max-width: 640px"),
    }));
    try {
      const day = sameDay ? "2026-10-01" : "2026-09-30";
      vi.mocked(auditApi.list).mockResolvedValue(listResponse([
        { ...rows[0], occurred_at: "2026-10-01T10:15:23", reason: "核对原始订单" },
        { ...rows[0], id: 2, occurred_at: `${day}T09:30:00` },
      ]));
      renderLight(<AuditPanel />, { user: "admin" });
      const time = await screen.findByText("10:15");
      expect(screen.getByText("09:30")).toBeVisible();
      expect(screen.queryAllByText("2026年10月01日")).toHaveLength(1);
      expect(screen.queryAllByText("2026年09月30日")).toHaveLength(sameDay ? 0 : 1);
      await ui.click(within(time.closest("tr")!).getByRole("button", { name: "更多字段" }));
      expect(screen.getByText("核对原始订单")).toBeVisible();
      act(() => updateListColumnScope({ code: "AUDIT_LOG", label: "审计记录", columns: [
        { key: "occurred_at", label: "时间", is_visible: false, locked: false, sort_order: 0 },
      ] }));
      expect(screen.queryByText("2026年10月01日")).toBeNull();
      expect(screen.queryByText(/10:15/)).toBeNull();
      expect(screen.getAllByText("对象编号")).toHaveLength(2);
    } finally {
      act(() => updateListColumnScope({ code: "AUDIT_LOG", label: "审计记录", columns: [] }));
      media.mockRestore();
    }
  });

  it("空数据：展示 emptyText「暂无审计记录」", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("暂无审计记录")).toBeInTheDocument();
  });

  it("操作日志显示自定义标题、原始编码及自动已读条数", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({ items: [{ code: "BUSINESS_OVERVIEW_REMINDERS", options: [
      { value: "audit_title", label: "操作日志" }, { value: "audit_action_code", label: "1" },
      { value: "audit_entity_code", label: "1" }, { value: "audit_auto_count", label: "1" },
    ] }] } as never);
    await loadOptionSets();
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], action: "REMINDER_AUTO_READ",
      entity_type: "notification_recipient", after: { count: 3 } }]));
    const view = renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText(/自动已读 3 条/)).toBeVisible();
    expect(screen.getByText("操作日志")).toBeVisible();
    expect(screen.getByText(/（REMINDER_AUTO_READ）/)).toBeVisible();
    expect(screen.getByText(/（notification_recipient）/)).toBeVisible();
    view.unmount();
    clearOptionSetsCache();
  });

  it("版本确认在列表和筛选显示中文，点开仍可核对原始编号", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(["h5", "pc"].map((platform, i) => ({
      ...rows[0], id: i + 1, action: "RELEASE_ACKNOWLEDGE", entity_type: "release_acknowledgement",
      entity_id: `7:${platform}:1.7.1`,
    }))));
    vi.mocked(auditApi.actions).mockResolvedValue(["RELEASE_ACKNOWLEDGE"]);
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findAllByText("确认版本说明")).toHaveLength(2);
    expect(screen.getAllByText("版本确认")).toHaveLength(2);
    expect(screen.getByText("电脑端 1.7.1 · 用户 #7")).toBeVisible();
    expect(screen.queryByText("7:h5:1.7.1")).toBeNull();
    await ui.click(screen.getByText("手机端 1.7.1 · 用户 #7"));
    expect(await screen.findByText("7:h5:1.7.1")).toBeVisible();
    await ui.click(document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("确认版本说明", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ action: "RELEASE_ACKNOWLEDGE" })));
    vi.mocked(auditApi.entityIds).mockImplementation(async (_type, keyword) => keyword === ":h5:" ? ["7:h5:1.7.1"] : []);
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("版本确认", { selector: ".ant-select-item-option-content" }));
    await selectEntityId("手机端", "手机端 1.7.1 · 用户 #7");
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_id: "7:h5:1.7.1" })));
  });

  it("报表名随列配置加载，分期动作保留期次与流水编号，历史动作兼容小写", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], action: "REPORT_EXPORT", entity_type: "report_export", entity_id: "order-profit" },
      { ...rows[0], id: 2, action: "ORDER_UPDATE", entity_type: "installment_operation_operators", entity_id: "HS0052-FQ:PAY:2:SR00123", installment_display_period: 3 },
      { ...rows[0], id: 3, action: "import_correction", entity_type: "order_import_batch", entity_id: "91" },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("导出报表");
    act(() => updateListColumnScope({ code: "RPT_ORDER_PROFIT", label: "报表·订单利润明细", columns: [] }));
    expect(await screen.findByText("订单利润明细")).toBeVisible();
    expect(screen.getByText("HS0052-FQ · 第3期收款 · SR00123")).toBeVisible();
    expect(screen.getByText("更正导入批次")).toBeVisible();
  });

  it("训练发布、表单布局和排序记录使用中文名称，中文搜索仍按原编号查询", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], action: "OPTION_SET_UPDATE", entity_type: "ai_finder_training_release",
        entity_id: "honor_of_kings_20261215", actor_display_name: "release" },
      { ...rows[0], id: 2, action: "ORDER_FORM_FIELD_CHANGE", entity_type: "order_form_layout", entity_id: "HS.h5" },
      { ...rows[0], id: 3, action: "POOL_UPDATE", entity_type: "Pool", entity_id: "order" },
    ]));
    vi.mocked(auditApi.entityIds).mockImplementation(async (_type, keyword) => keyword === "HS.h5" ? ["HS.h5"] : []);
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("王者荣耀 · 2026-12-15")).toBeVisible();
    expect(screen.getByText("找号训练发布")).toBeVisible();
    expect(screen.getByText("发布程序")).toBeVisible();
    expect(screen.getByText("资金账户排序")).toBeVisible();
    expect(await screen.findByText("回收建单 · 手机端")).toBeVisible();
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("表单布局", { selector: ".ant-select-item-option-content" }));
    await selectEntityId("回收建单", "回收建单 · 手机端");
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: "order_form_layout", entity_id: "HS.h5",
    })));
  });

  it("对象编号随类型联动并在切换类型时清空", async () => {
    vi.mocked(auditApi.entityTypes).mockRejectedValue(new Error("types unavailable"));
    renderLight(<AuditPanel />, { user: "admin" });
    const input = screen.getByRole("combobox", { name: "对象编号" });
    expect(input).toBeDisabled();
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("订单", { selector: ".ant-select-item-option-content" }));
    expect(input).toBeEnabled();
    expect(screen.getByText("输入订单号")).toBeVisible();
    await selectEntityId("HS0067");
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "order", entity_id: "HS0067" })));
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("客户", { selector: ".ant-select-item-option-content" }));
    expect(input).toHaveValue("");
    expect(screen.getByText("输入客户编号")).toBeVisible();
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "customer", entity_id: undefined })));
    vi.mocked(auditApi.entityIds).mockImplementation(async (_, keyword) => ["list"].filter(id => id.includes(keyword)));
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("微信同步任务列表", { selector: ".ant-select-item-option-content" }));
    await selectEntityId("列表");
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: "wechat_sync_task_list", entity_id: "list",
    })));
  });
  it("切换对象类型后旧编号请求不能覆盖新选项", async () => {
    let finishOrder!: (values: string[]) => void;
    vi.mocked(auditApi.entityIds).mockImplementation((type) => type === "order"
      ? new Promise((resolve) => { finishOrder = resolve; }) : Promise.resolve(["CUS0021"]));
    renderLight(<AuditPanel />, { user: "admin" });
    await selectOrderType();
    await waitFor(() => expect(auditApi.entityIds).toHaveBeenCalledWith("order", ""));
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("客户", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.entityIds).toHaveBeenCalledWith("customer", ""));
    await act(async () => { finishOrder(["HS0067"]); });
    await ui.click(screen.getByRole("combobox", { name: "对象编号" }));
    expect(await screen.findByText("CUS0021", { selector: ".ant-select-item-option-content" })).toBeVisible();
    expect(screen.queryByText("HS0067", { selector: ".ant-select-item-option-content" })).not.toBeInTheDocument();
  });
  it("游客邀请和微博铺货记录显示中文，按中文筛选仍提交原始编码", async () => {
    const records = [
      ["guest_invitation", "游客邀请", "OPTION_SET_UPDATE", "编辑选项词典"],
      ["weibo_command", "微博铺货任务", "WEIBO_COMMAND_CLAIM", "领取微博铺货任务"],
      ["weibo_product", "微博商品", "WEIBO_PRODUCT_SYNC", "同步微博商品"],
      ["weibo_workbench_state", "微博工作台状态", "WEIBO_STATE_SYNC", "同步微博工作台状态"],
      ["weibo_product_read", "微博变价提醒已读记录", "WEIBO_PRODUCT_READ", "标记微博变价提醒已读"],
    ];
    vi.mocked(auditApi.entityTypes).mockResolvedValue(records.map(([type]) => type));
    vi.mocked(auditApi.actions).mockResolvedValue(records.map(([, , action]) => action));
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(records.map(([entity_type, , action], index) => ({
      ...rows[0], id: index + 1, entity_type, action, entity_id: `记录${index}`,
    }))));
    renderLight(<AuditPanel />, { user: "admin" });
    for (const [index, [, type, , action]] of records.entries()) {
      const row = within((await screen.findByText(`记录${index}`)).closest("tr")!);
      expect(row.getByText(type)).toBeVisible();
      expect(row.getByText(action)).toBeVisible();
    }
    for (const [name, label] of [["审计对象类型", "微博商品"], ["审计动作", "同步微博商品"]]) {
      await ui.type(screen.getByRole("combobox", { name }), "微博");
      await ui.click(await screen.findByText(label, { selector: ".ant-select-item-option-content" }));
    }
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: "weibo_product", action: "WEIBO_PRODUCT_SYNC",
    })));
    const selected = within(screen.getByRole("group", { name: "已选筛选条件" }));
    expect(selected.getByText("对象类型 · 微博商品")).toBeVisible();
    expect(selected.getByText("动作 · 同步微博商品")).toBeVisible();
  });
  it("微信采集相关动作和对象类型显示中文并可筛选", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{
      ...rows[0], action: "WECHAT_AUTHORIZATION", entity_type: "wechat_collector_authorization", entity_id: "wx-auth-1",
    }]));
    vi.mocked(auditApi.actions).mockResolvedValue(["WECHAT_AUTHORIZATION"]);
    vi.mocked(auditApi.entityTypes).mockResolvedValue(["wechat_collector_authorization"]);
    renderLight(<AuditPanel />, { user: "admin" });
    const row = (await screen.findByText("wx-auth-1")).closest("tr") as HTMLElement;
    expect(within(row).getByText("授权微信助手")).toBeVisible();
    expect(within(row).getByText("微信助手授权")).toBeVisible();
    await ui.click(document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("授权微信助手", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ action: "WECHAT_AUTHORIZATION" })));
    await ui.click(document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("微信助手授权", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "wechat_collector_authorization" })));
  });
  it.each([
    ["历史账号", "old-account", "离职员工", true],
    ["普通账号", "operator01", "操作员", false],
  ] as const)("操作人%s可按账号筛选，历史账号支持搜索", async (_kind, username, label, search) => {
    if (!search) vi.mocked(auditApi.actors).mockResolvedValue([{ username, display_name: label }]);
    renderLight(<AuditPanel />, { user: "admin" });
    const actor = await screen.findByRole("combobox", { name: "操作人" });
    if (search) await ui.type(actor, label);
    else await ui.click(document.querySelector(".audit-actor-select .ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(`${label} · ${username}`, { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ actor: username, offset: 0 })));
    expect(vi.mocked(auditApi.list).mock.calls.slice(-1)[0]?.[0]?.actor).toBe(username);
    expect(screen.getByRole("combobox", { name: "对象编号" })).toBeInTheDocument();
  });
  it("操作人列表加载失败后可以重试", async () => {
    vi.mocked(auditApi.actors).mockRejectedValueOnce(new Error("操作人列表加载失败"));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("操作人列表加载失败")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(auditApi.actors).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("操作人列表加载失败")).not.toBeInTheDocument());
  });
  it("筛选没有匹配记录时可清空条件并恢复审计列表", async () => {
    vi.mocked(auditApi.list).mockImplementation(async (params) => listResponse(params?.entity_id ? [] : rows));
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    await selectOrderType();
    await selectEntityId("不存在");
    expect(await screen.findByText("没有符合条件的审计记录，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空审计筛选条件" }));
    expect(await screen.findByText("审计经办人")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "对象编号" })).toHaveValue("");
  });
  it("角色操作显示中文并可在动作筛选中查找", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "role", entity_id: "CUSTOM_AUDIT", action: "ROLE_DELETE" }]));
    vi.mocked(auditApi.actions).mockResolvedValue(["ROLE_CREATE", "ROLE_UPDATE", "ROLE_STATUS_CHANGE", "ROLE_DELETE"]);
    renderLight(<AuditPanel />, { user: "admin" });
    const row = (await screen.findByText("CUSTOM_AUDIT")).closest("tr") as HTMLElement;
    expect(within(row).getByText("角色与权限")).toBeInTheDocument();
    expect(within(row).getByText("角色")).toBeInTheDocument();
    expect(within(row).getByText("删除角色")).toBeInTheDocument();
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    expect(await screen.findByText("删除角色", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });
  it.each([false, true])("手机布局 %s 下动作和对象类型均显示中文", async (mobile) => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    renderLight(<AuditPanel />, { user: "admin" });
    const action = await screen.findByText("新建订单");
    const row = action.closest("tr") as HTMLElement;
    if (mobile) await ui.click(within(row).getByRole("button", { name: "更多字段" }));
    expect(within(row).getByText("订单")).toBeVisible();
    expect(within(row).getByText("审计经办人")).toBeVisible();
    expect(within(row).queryByText("ORDER_CREATE")).toBeNull();
    expect(within(row).queryByText("order", { exact: true })).toBeNull();
    matchMedia.mockRestore();
  });

  it.each([
    [".audit-config-item-select", "资金账户", "资金账户"],
    [".audit-entity-type-select", "押金", "押金"],
    [".audit-action-select", "新建订单", "新建订单"],
  ])("%s 支持按中文名称搜索", async (selector, keyword, label) => {
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    const input = document.querySelector(`${selector} input`) as HTMLInputElement;
    await ui.click(input);
    await ui.type(input, keyword);
    expect(await screen.findByText(label, { selector: ".ant-select-item-option-content" })).toBeVisible();
  });

  it("本地维护和历史资金路由审计显示中文，未知动作保留原值", async () => {
    const samples = [
      ["DEV_NOTE_NORMALIZE", "deposit", "开发数据备注规范", "押金"],
      ["DEV_LABEL_NORMALIZE", "reconciliation", "开发数据名称规范", "对账"],
      ["IMPORT_MAP", "order", "映射导入行", "订单"],
      ["IMPORT_CORRECTION", "order", "更正导入批次", "订单"],
      ["ROUTE_UPDATE", "OrderTypePool", "更新资金路由", "业务类型资金路由"],
      ["FIELD_DEFINITION_CHANGE", "dictionary_migration", "变更表单字段配置", "字典迁移"],
      ["FUTURE_ACTION", "future_entity", "FUTURE_ACTION", "future_entity"],
    ];
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(samples.map(([action, entity_type], index) => ({
      ...rows[0], id: index + 1, entity_id: `审计记录${index}`, action, entity_type,
    }))));
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计记录0");
    for (const [index, [, , actionLabel, entityLabel]] of samples.entries()) {
      const row = screen.getByText(`审计记录${index}`).closest("tr") as HTMLElement;
      expect(within(row).getByText(actionLabel)).toBeInTheDocument();
      expect(within(row).getByText(entityLabel)).toBeInTheDocument();
    }
  });

  it("审计记录可翻页查看超过当前页的数据", async () => {
    vi.mocked(auditApi.list).mockImplementation(async (params) => ({ items: [{ ...rows[0], id: (params?.offset ?? 0) + 1, actor_display_name: (params?.offset ?? 0) === 0 ? "首页操作人" : "后续操作人" }], total: 250 }));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("首页操作人")).toBeInTheDocument();
    await ui.click(screen.getByTitle("2"));
    expect(await screen.findByText("后续操作人")).toBeInTheDocument();
    expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 20 }));
    vi.mocked(auditApi.list).mockClear();
    await selectOrderType();
    await screen.findByText("首页操作人");
    expect(auditApi.list).toHaveBeenCalledTimes(1);
    expect(auditApi.list).toHaveBeenCalledWith(expect.objectContaining({ entity_type: "order", offset: 0 }));
    await ui.click(screen.getByRole("button", { name: "移除对象类型筛选" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: undefined })));
  });

  it("从规则审计按批次联查订单，只在打开时读取姓名与增减额", async () => {
    const batch = "a".repeat(32);
    vi.mocked(auditApi.list).mockImplementation(async params => listResponse(params?.rescale_batch ? [
      { ...rows[0], entity_type: "order", entity_id: "TH0128", after: { share_changes: [
        { name: "三三", before: "437.50", after: "510.42", delta: "+72.92" },
      ] } },
    ] : [{ ...rows[0], action: "POLICY_CHANGE", entity_type: "profit_allocation_rule", after: { rescale_batch: batch } }]));
    renderLight(<AuditPanel />, { user: "admin" });
    const button = await screen.findByRole("button", { name: "查看重算订单" });
    expect(screen.queryByText("TH0128")).toBeNull();
    await ui.click(button);
    expect(await screen.findByText("TH0128")).toBeVisible();
    expect(screen.getByText("三三")).toBeVisible();
    expect(screen.getByText("510.42元（+72.92元）")).toBeVisible();
    expect(auditApi.list).toHaveBeenCalledWith({ rescale_batch: batch, limit: 10, offset: 0 });
  });

  it("修改分润保留金额相同的人员变更，仅展示姓名和分润明细", async () => {
    const old = "入库 · 三三（比例 30.00%）：150.00元";
    const next = "入库 · 小轩（比例 30.00%）：150.00元";
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "order", action: "PROFIT_ALLOCATION_SET",
      before: { allocations: [{ detail: old, username: "sansan" }] },
      after: { change_kind: "EDIT", allocations: [{ detail: next, note: "禁止回显" }] },
    }]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "查看变更详情" }));
    expect(await screen.findByText(old)).toBeVisible();
    expect(screen.getByText(next)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/sansan|禁止回显/);
  });

  it("订单利润变化显示同名员工各自分润和待调整状态，不展示快照中的其他字段", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "order", action: "ORDER_PROFIT_CHANGE",
      before: { profit: "875.00", shares: [{ user_id: 4, name: "同名员工", amount: "437.50" },
        { user_id: 10, name: "同名员工", amount: "87.50" }, { user_id: null, name: "公司", amount: "350.00" }] },
      after: { profit: "75.00", needs_adjustment: true, shares: [], note: "禁止回显" },
    }]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "查看变更详情" }));
    expect(await screen.findByText("待调整")).toBeVisible();
    expect(screen.getAllByText("同名员工")).toHaveLength(2);
    for (const value of ["875.00", "75.00", "437.50", "87.50", "350.00"]) expect(screen.getByText(value)).toBeVisible();
    expect(document.body.textContent).not.toContain("禁止回显");
  });

  it("审计变更仅展示允许对比的字段，隐藏凭证及未变更值", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "role", action: "ROLE_UPDATE",
      before: { name: "旧角色", permissions: ["order.read", "unknown.permission"], game_password: "禁止回显", sort_order: 3 },
      after: { name: "新角色", permissions: ["inventory.read"], game_password: "新密文", sort_order: 3 },
    }]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "查看变更详情" }));
    expect(await screen.findByText("旧角色")).toBeVisible();
    expect(screen.getAllByText("新角色").length).toBeGreaterThan(0);
    expect(screen.getByText("查看订单台账")).toBeVisible();
    expect(screen.getByText("查看库存台账")).toBeVisible();
    expect(document.body.textContent).not.toMatch(/禁止回显|新密文|排序号|unknown.permission/);
  });

  it("对象类型加载失败时单独重试，不重复查询记录", async () => {
    vi.mocked(auditApi.entityTypes).mockRejectedValueOnce(new Error("读取失败"));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText(/对象类型加载失败/)).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(auditApi.entityTypes).toHaveBeenCalledTimes(2));
    expect(auditApi.list).toHaveBeenCalledTimes(1);
  });

  it("默认不限制日期，选择完整日期范围后筛选", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ from: undefined, to: undefined }));
    const filterBar = document.querySelector(".audit-filter-bar");
    expect(filterBar?.querySelectorAll(".audit-filter-select")).toHaveLength(5);
    expect(document.querySelector(".audit-config-item-select")).toBeInTheDocument();
    expect(document.querySelector(".audit-entity-id-select")).toBeInTheDocument();
    expect(document.querySelector(".audit-actor-select")).toBeInTheDocument();
    const dateRange = document.querySelector(".audit-filter-date.ant-picker-range");
    expect(dateRange).toBeInTheDocument();
    expect(within(dateRange as HTMLElement).getByPlaceholderText("结束日期")).toBeInTheDocument();
    const start = screen.getByPlaceholderText("开始日期");
    const end = screen.getByPlaceholderText("结束日期");
    await ui.type(start, "2026-01-01");
    await ui.keyboard("{Enter}");
    await ui.type(end, "2026-12-31");
    await ui.keyboard("{Enter}");
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ from: "2026-01-01", to: "2026-12-31" })));
    const args = vi.mocked(auditApi.list).mock.calls.slice(-1)[0]?.[0];
    expect(args?.from).toBe("2026-01-01");
    expect(args?.to).toBe("2026-12-31");
    expect(screen.getAllByRole("button", { name: "移除日期筛选" })).toHaveLength(1);
    await ui.click(screen.getByRole("button", { name: "移除日期筛选" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ from: undefined, to: undefined })));
    expect(await screen.findByText("审计经办人")).toBeInTheDocument();
  });

  it("加载并展示审计行", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      rows[0],
      ...["BUSINESS_PERIOD", "BUSINESS_OVERVIEW_REMINDERS", "CUSTOMER_SOURCE", "POOL_TYPE", "BUSINESS_DICTIONARY_TEXT", "UNKNOWN_DICTIONARY"].map((entity_id, index) => ({
        ...rows[0], id: index + 2, entity_type: "option_set", entity_id,
      })),
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect((await screen.findAllByText("审计经办人")).length).toBeGreaterThan(0);
    // 动作与对象类型均按中文标签渲染（AUDIT_ACTION_LABEL / ENTITY_TYPE_LABEL）
    expect(screen.getAllByText("新建订单").length).toBeGreaterThan(0);
    expect(screen.getByText("订单")).toBeInTheDocument();
    for (const [code, label, displayId = code] of [
      ["BUSINESS_PERIOD", "当期设置", "当期设置"],
      ["BUSINESS_OVERVIEW_REMINDERS", "业务提醒", "业务提醒"],
      ["CUSTOMER_SOURCE", "客户建档", "客户来源"],
      ["POOL_TYPE", "资金账户", "历史资金账户用途类型"],
      ["BUSINESS_DICTIONARY_TEXT", "业务字典", "业务字典"],
      ["UNKNOWN_DICTIONARY", "选项词典"],
    ]) {
      if (displayId !== code) expect(screen.queryByText(code)).toBeNull();
      const row = screen.getAllByText(displayId)[0].closest("tr");
      expect(row).not.toBeNull();
      expect(within(row as HTMLElement).getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it("订单导入和撤回的审计记录展示中文动作与批次类型", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], id: 2, action: "ORDER_IMPORT", entity_type: "order_import_batch" },
      { ...rows[0], id: 3, action: "ORDER_IMPORT_REVERT", entity_type: "order_import_batch" },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("导入订单")).toBeInTheDocument();
    expect(screen.getByText("撤回订单导入")).toBeInTheDocument();
    expect(screen.getAllByText("订单导入批次")).toHaveLength(2);
  });

  it("按审计快照区分配置的启用、停用和取消默认", async () => {
    const samples = [
      ["POOL_DISABLE", { status: "ACTIVE" }, "启用资金账户"],
      ["POOL_DISABLE", { status: "DISABLED" }, "停用资金账户"],
      ["POOL_DISABLE", null, "变更资金账户状态"],
      ["GAME_TYPE_DISABLE", { is_active: true }, "启用游戏类型"],
      ["GAME_TYPE_DISABLE", { is_active: false }, "停用游戏类型"],
      ["GAME_TYPE_DISABLE", { is_active: "true" }, "变更游戏类型状态"],
      ["ORDER_TYPE_DISABLE", { is_active: true }, "启用业务类型"],
      ["ORDER_TYPE_DISABLE", { is_active: false }, "停用业务类型"],
      ["ORDER_TYPE_DISABLE", null, "变更业务类型状态"],
      ["GAME_TYPE_DEFAULT", { is_default: true }, "设置默认游戏类型"],
      ["GAME_TYPE_DEFAULT", { is_default: false }, "取消默认游戏类型"],
      ["GAME_TYPE_DEFAULT", null, "变更游戏类型默认状态"],
    ] as const;
    vi.mocked(auditApi.actions).mockResolvedValue(["POOL_DISABLE", "GAME_TYPE_DISABLE", "ORDER_TYPE_DISABLE", "GAME_TYPE_DEFAULT"]);
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(samples.map(([action, after], index) => ({
      ...rows[0], id: index + 1, entity_id: `状态记录${index}`, action, after,
    }))));
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("状态记录0");
    for (const [index, [, , label]] of samples.entries()) {
      const row = screen.getByText(`状态记录${index}`).closest("tr") as HTMLElement;
      expect(within(row).getByText(label)).toBeInTheDocument();
    }
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    expect(screen.getByText("启用或停用资金账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.getByText("设置或取消默认游戏类型", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it.each([
    ["team", "人员与团队", "user,team"],
    ["order_import_batch", "订单导入", "order_import_batch"],
  ])("%s 审计记录显示并支持按%s筛选", async (entityType, itemLabel, filterTypes) => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: entityType, entity_id: "audit-target" }]));
    renderLight(<AuditPanel />, { user: "admin" });
    const row = (await screen.findByText("audit-target")).closest("tr") as HTMLElement;
    expect(within(row).getByText(itemLabel)).toBeInTheDocument();

    const configSelect = document.querySelector(".audit-config-item-select .ant-select-selector") as HTMLElement;
    await ui.click(configSelect);
    await ui.click(await screen.findByText(itemLabel, { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_types: filterTypes })));
  });

  it("常见审计对象和资金流水编辑动作显示中文，未知类型保留原值", async () => {
    const samples = [
      ["deposit", "押金"], ["rebate_record", "返点记录"], ["reconciliation", "对账"],
      ["transfer", "资金划转"], ["order_event", "订单事件"], ["team", "团队"],
      ["order_participant", "订单参与方"], ["order_form_section_label", "表单板块"],
      ["profit_allocation_rule", "分润规则"], ["installment_operation_operators", "分期动作操作人"],
      ["inventory_cancel", "取消入库"], ["sale_cancel", "取消售出"],
      ["list_export", "列表导出"], ["report_export", "报表导出"], ["Seed", "系统初始化"],
      ["future_entity", "future_entity"],
    ];
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(samples.map(([entity_type], index) => ({
      ...rows[0], id: index + 1, entity_id: `记录${index}`, entity_type, action: "CASHFLOW_UPDATE",
    }))));
    vi.mocked(auditApi.actions).mockResolvedValue(["CASHFLOW_UPDATE"]);
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("记录0");
    for (const [index, [, label]] of samples.entries()) {
      const row = screen.getByText(`记录${index}`).closest("tr") as HTMLElement;
      // 同一行的「对象类型」与「配置项」列可能都显示该文案，至少命中一处即可。
      expect(within(row).getAllByText(label).length).toBeGreaterThan(0);
      expect(within(row).getByText("编辑资金流水")).toBeInTheDocument();
    }
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    expect(await screen.findByText("押金", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    await ui.keyboard("{Escape}");
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    expect(await screen.findByText("编辑资金流水", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("展示配置项列并支持按配置项筛选", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "Pool", action: "POOL_DISABLE" }]));
    vi.mocked(auditApi.actions).mockResolvedValue(["POOL_DISABLE"]);
    renderLight(<AuditPanel />, { user: "admin" });

    // entity_type=Pool 同时出现在「配置项」列与「对象类型」列（后者现在也翻译类名），用 findAll
    expect((await screen.findAllByText("资金账户")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("columnheader", { name: "配置项" })).toBeInTheDocument();

    const configSelect = document.querySelector(".audit-config-item-select .ant-select-selector") as HTMLElement;
    await ui.click(configSelect);
    await ui.click(await screen.findByText("资金账户", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(auditApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ entity_types: "Pool,pool", option_set_codes: "POOL_TYPE" })));

    await ui.click(configSelect);
    await ui.click(await screen.findByText("人工智能配置", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_types: expect.stringContaining("ai_model_selection"),
      option_set_codes: "WECHAT_FOLLOWUP_STATUS",
    })));

    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    await ui.click(await screen.findByText("订单", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "order", entity_types: undefined, option_set_codes: undefined })));
  });

  it("表单板块变更归入表单字段，并可按板块记录筛选", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{
      ...rows[0], entity_type: "order_form_section_label", entity_id: "CUSTOMER", action: "ORDER_FORM_FIELD_CHANGE",
    }]));
    renderLight(<AuditPanel />, { user: "admin" });

    const row = (await screen.findByText("客户建档")).closest("tr") as HTMLElement;
    expect(within(row).getByText("表单字段")).toBeInTheDocument();
    expect(within(row).getByText("表单板块")).toBeInTheDocument();

    const configSelect = document.querySelector(".audit-config-item-select .ant-select-selector") as HTMLElement;
    await ui.click(configSelect);
    await ui.click(await screen.findByText("表单字段", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_types: "order_form_field,order_form_section_label,order_form_layout" })));
  });

  it("客户自定义选择字段显示与客户建档和表单字段共用的归属", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], id: 11, entity_type: "order_form_field", entity_id: "CUSTOMER.credit", after: { label: "信用等级", is_custom: true, field_type: "SELECT" } },
      { ...rows[0], id: 12, entity_type: "order_form_field", entity_id: "CUSTOMER.name", before: { label: "客户姓名" }, after: { is_custom: false, field_type: "SELECT" } },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    const customerOption = (await screen.findByText("客户建档 · 信用等级")).closest("tr") as HTMLElement;
    expect(within(customerOption).getByText("客户建档 / 表单字段")).toBeInTheDocument();
    const ordinaryField = screen.getByText("客户建档 · 客户姓名").closest("tr") as HTMLElement;
    expect(within(ordinaryField).getAllByText("表单字段")).toHaveLength(2);
  });

  it("按配置中心板块显示配置项，并单独筛选客户建档词典", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    const configSelect = document.querySelector(".audit-config-item-select .ant-select-selector") as HTMLElement;
    await ui.click(configSelect);
    expect(screen.getByText("业务分类", { selector: ".ant-select-item-group" })).toBeInTheDocument();
    expect(screen.getByText("字段配置", { selector: ".ant-select-item-group" })).toBeInTheDocument();
    expect(screen.getByText("业务规则", { selector: ".ant-select-item-group" })).toBeInTheDocument();
    await ui.click(screen.getByText("客户建档", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: undefined, option_set_codes: "CUSTOMER_SOURCE,LEAD_TYPE", option_field_scopes: "CUSTOMER",
    })));
    await ui.click(configSelect);
    await ui.click(screen.getByText("合作方建档", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: undefined, option_set_codes: "SUPPLIER_SOURCE,COUNTERPARTY_TYPE",
    })));
  });

  it("配置项筛选不再展示已删除的资金路由对象", async () => {
    renderLight(<AuditPanel />, { user: "admin" });

    const configSelect = document.querySelector(".audit-config-item-select .ant-select-selector") as HTMLElement;
    await ui.click(configSelect);

    expect(screen.queryByText("资金账户 · 资金路由", { selector: ".ant-select-item-option-content" })).toBeNull();
    expect(screen.queryByText("资金账户 · OrderTypePool", { selector: ".ant-select-item-option-content" })).toBeNull();
    expect(screen.getByText("选项词典", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.queryByText("业务提醒 · 选项词典", { selector: ".ant-select-item-option-content" })).toBeNull();
    const option = { selector: ".ant-select-item-option-content" };
    expect(screen.queryByText("公司分润设置", option)).toBeNull();
    await ui.click(screen.getByText("分润规则", option));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_types: "profit_allocation_rule",
    })));
    await ui.click(configSelect);
    await ui.click(screen.getByText("选项词典", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(auditApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "option_set" })));
  });

  it.each([1, 2])("加载失败%s次时隐藏旧结果并在重试成功后恢复", async (failureCount) => {
    for (let i = 0; i < failureCount; i += 1) vi.mocked(auditApi.list).mockRejectedValueOnce(new Error("audit down"));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText(/audit down/)).toBeInTheDocument();
    expect(screen.queryByText("审计记录加载失败，请重新加载")).not.toBeInTheDocument();
    expect(screen.queryByText("暂无审计记录")).toBeNull();
    for (let retry = 1; retry <= failureCount; retry += 1) {
      await ui.click(screen.getByRole("button", { name: "重新加载" }));
      await waitFor(() => expect(auditApi.list).toHaveBeenCalledTimes(retry + 1));
      if (retry < failureCount) expect(await screen.findByText(/audit down/)).toBeInTheDocument();
    }
    expect(await screen.findByText("审计经办人")).toBeInTheDocument();

    await selectOrderType();
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "order" })));
    vi.mocked(auditApi.list).mockRejectedValueOnce(new Error("filter down"));
    await selectEntityId("1", "订单 #1");
    expect(await screen.findByText(/filter down/)).toBeInTheDocument();
    expect(screen.queryByText("审计经办人")).toBeNull();
    expect(screen.queryByText("审计记录加载失败，请重新加载")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("审计经办人")).toBeInTheDocument();
  });

  it("业务编号保持原值，数字编号带对象名，训练样本点开才显示完整编号", async () => {
    const id = "0123456789abcdef0123456789abcdef";
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], entity_id: "HS0066" },
      { ...rows[0], id: 2, entity_type: "deposit", entity_id: "8" },
      { ...rows[0], id: 3, entity_type: "ai_training_sample", entity_id: id, after: { code: "AI_TRAINING_ACQUISITION" } },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("HS0066")).toBeInTheDocument();
    expect(screen.getByText("押金 #8")).toBeInTheDocument();
    expect(screen.queryByText(id)).toBeNull();
    await ui.click(screen.getByRole("button", { name: "查看完整编号 获客训练样本 · 01234567" }));
    expect(await screen.findByText(id)).toBeInTheDocument();
  });

  it("动作字典接口失败时仍保留可读的回落选项", async () => {
    vi.mocked(auditApi.actions).mockRejectedValueOnce(new Error("actions down"));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("审计经办人")).toBeInTheDocument();
    expect(screen.getByText("审计记录")).toBeInTheDocument();
    expect(auditApi.list).toHaveBeenCalledTimes(1);
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    expect(await screen.findByText("新建资金账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    for (const label of ["删除返点", "返点结算", "冲销返点", "取消返点", "取消押金", "冲销流水"]) {
      expect(screen.queryByText(label, { selector: ".ant-select-item-option-content" })).toBeNull();
    }
    await ui.keyboard("{Escape}");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(auditApi.actions).toHaveBeenCalledTimes(2));
    expect(auditApi.list).toHaveBeenCalledTimes(1);
  });

  it("旧审计缺少流水时保留原因，零退款终止不提示缺失", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], action: "INSTALLMENT_CANCEL", entity_type: "installment", reason: "终止退款", before: null, after: { refund_amount: "50" } },
      { ...rows[0], id: 321, action: "INSTALLMENT_CANCEL", entity_type: "installment", reason: "未退款终止", before: null, after: { refund_amount: "0.00" } },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /历史关联缺失.*终止退款/ }));
    expect(await screen.findByText("历史审计未记录关联流水和账户")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /历史关联缺失/ })).toHaveLength(1);
    expect(screen.getByText("未退款终止")).toBeVisible();
  });

  it("工作室导入的审计资金明细显示中文来源", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], action: "CASHFLOW_CREATE",
      entity_type: "cashflow", after: { flow_no: "ZC00001", entry_source: "STUDIO_IMPORT" } }]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "资金明细" }));
    expect(await screen.findByText(/来源.*工作室收支导入/)).toBeVisible();
  });

  it("资金审计展示流水号和更正前后金额", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], action: "CASHFLOW_UPDATE",
      entity_type: "cashflow", entity_id: "SR00123", before: { amount: "100.00", pool_id: 1 },
      after: { flow_no: "SR00123", amount: "120.00", pool_id: 1, entry_source: "ORDER_CASHFLOW", direction: "IN" } }]));
    renderLight(<AuditPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "资金明细" }));
    expect(await screen.findByText(/100.00 → 120.00/)).toBeVisible();
    expect(screen.getByText(/流水号.*SR00123/)).toBeVisible();
    expect(screen.getByText(/资金账户编号.*1/)).toBeVisible();
    expect(screen.getByText(/来源.*订单收支/)).toBeVisible();
    expect(screen.getByText(/收支.*收入/)).toBeVisible();
  });

  it("已停用动作从筛选移除，保留其他扩展动作", async () => {
    vi.mocked(auditApi.actions).mockResolvedValue(["ORDER_CREATE", "ROUTE_UPDATE", "legacy_custom_action"]);
    renderLight(<AuditPanel />, { user: "admin" });
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    expect(await screen.findByText("新建订单", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.queryByText("更新资金路由", { selector: ".ant-select-item-option-content" })).toBeNull();
    await ui.click(await screen.findByText("legacy_custom_action", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ action: "legacy_custom_action" })));
  });

  it.each([
    ["INSTALLMENT_PAYMENT_PENDING", "分期收款待关联"],
    ["INSTALLMENT_CANCEL_PENDING", "分期终止退款待关联"],
    ["ACCOUNT_DELETE", "删除账号"],
    ["ORDER_DELETE", "删除订单"],
    ["ORDER_CANCEL", "取消订单"],
  ])("%s 保留记录名称，仅在用动作提供筛选", async (action, label) => {
    vi.mocked(auditApi.actions).mockResolvedValue([action]);
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], action, entity_id: "动作记录" }]));
    renderLight(<AuditPanel />, { user: "admin" });
    const row = (await screen.findByText("动作记录")).closest("tr") as HTMLElement;
    expect(within(row).getByText(label)).toBeInTheDocument();
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    const option = { selector: ".ant-select-item-option-content" };
    if (action === "ORDER_CANCEL") {
      expect(await screen.findByText(label, option)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(label, option)).toBeNull();
      expect(screen.queryByText("新建订单", option)).toBeNull();
    }
  });

  it("FE-150：选择对象类型后只查询对应审计记录", async () => {
    const otherRow = { ...rows[0], id: 2, actor: "finance", actor_display_name: "财务经办人", action: "POOL_DISABLE", entity_type: "Pool", entity_id: "3" } as AuditLogRow;
    vi.mocked(auditApi.list).mockImplementation(async (params) =>
      params?.entity_type === "order"
        ? listResponse([rows[0]])
        : listResponse([rows[0], otherRow]),
    );
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("财务经办人");
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    await ui.click(await screen.findByText("订单", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(auditApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "order" })));
    expect(vi.mocked(auditApi.list).mock.calls.slice(-1)[0]?.[0]?.entity_type).toBe("order");
    expect(screen.getByText("审计经办人")).toBeInTheDocument();
    expect(screen.queryByText("财务经办人")).toBeNull();
  });

  it("对象类型的资金账户同时查询当前和历史编码", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    await ui.click(await screen.findByText("资金账户", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_type: undefined, entity_types: "Pool,pool", option_set_codes: undefined,
    })));
  });

  it("对象类型可筛选审计记录中出现的未知历史类型", async () => {
    vi.mocked(auditApi.entityTypes).mockResolvedValue([
      "legacy_stock", "Pool", "pool", "ai_finder_glossary", "game_catalog", "migration", "rebate",
      "payroll_adjustment", "OrderTypePool", "dictionary_migration", "company_profit_settings",
    ]);
    renderLight(<AuditPanel />, { user: "admin" });
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    const option = { selector: ".ant-select-item-option-content" };
    await screen.findByText("legacy_stock", option);
    for (const name of ["找号词库", "数据迁移", "返点", "工资调整", "业务类型资金路由", "字典迁移", "公司分润设置"]) {
      expect(screen.queryByText(name, option)).toBeNull();
    }
    for (const name of ["游戏资料", "游戏资料条目", "返点记录", "分润规则"]) {
      expect(screen.getByText(name, option)).toBeInTheDocument();
    }
    await ui.click(await screen.findByText("legacy_stock", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: "legacy_stock" })));
    await ui.click(entitySelect);
    expect(screen.getAllByText("资金账户", { selector: ".ant-select-item-option-content" })).toHaveLength(1);
  });

  it("对象类型在列表和筛选中使用一致的名称并保留历史词典名称", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({ items: [{ code: "ENTITY_TYPE", options: [
      { value: "Pool", label: "资金池" },
      { value: "reconciliation", label: "日对账" },
      { value: "legacy_stock", label: "历史库存" },
    ] }] } as never);
    await loadOptionSets();
    vi.mocked(auditApi.entityTypes).mockResolvedValue(["Pool", "reconciliation", "legacy_stock", "future_entity"]);
    vi.mocked(auditApi.list).mockResolvedValue(listResponse(["Pool", "reconciliation", "legacy_stock", "future_entity"].map((entity_type, index) => ({
      ...rows[0], id: index + 1, entity_type, entity_id: `类型记录${index}`,
    }))));
    const view = renderLight(<AuditPanel />, { user: "admin" });
    for (const [index, label] of ["资金账户", "对账", "历史库存", "future_entity"].entries()) {
      const row = (await screen.findByText(`类型记录${index}`)).closest("tr") as HTMLElement;
      expect(within(row).getAllByRole("cell")[4]).toHaveTextContent(label);
    }
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    for (const label of ["资金账户", "对账", "历史库存", "future_entity"]) {
      expect(await screen.findByText(label, { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    }
    view.unmount();
    clearOptionSetsCache();
  });

  it("历史词典异步加载后同步更新列表和筛选名称", async () => {
    clearOptionSetsCache();
    let resolveOptions!: (value: never) => void;
    vi.mocked(optionSetsApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveOptions = resolve; }));
    vi.mocked(auditApi.entityTypes).mockResolvedValue(["legacy_stock"]);
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([{ ...rows[0], entity_type: "legacy_stock", entity_id: "异步记录" }]));
    const view = renderLight(<AuditPanel />, { user: "admin" });
    const row = (await screen.findByText("异步记录")).closest("tr") as HTMLElement;
    expect(within(row).getByText("legacy_stock")).toBeInTheDocument();
    const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
    await ui.click(entitySelect);
    expect(await screen.findByText("legacy_stock", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    await act(async () => resolveOptions({ items: [{ code: "ENTITY_TYPE", options: [{ value: "legacy_stock", label: "历史库存" }] }] } as never));
    expect(within(row).getByText("历史库存")).toBeInTheDocument();
    expect(screen.getByText("历史库存", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    view.unmount();
    clearOptionSetsCache();
  });

  it.each([["业务类型", "OrderTypeDef"], ["游戏与渠道", "GameTypeOption"], ["用户", "user"]])(
    "对象类型可按%s的实际编码查询", async (label, entityType) => {
      renderLight(<AuditPanel />, { user: "admin" });
      const entitySelect = document.querySelector(".audit-entity-type-select .ant-select-selector") as HTMLElement;
      await ui.click(entitySelect);
      await ui.click(await screen.findByText(label, { selector: ".ant-select-item-option-content" }));
      await waitFor(() => expect(auditApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ entity_type: entityType })));
    },
  );

  it("FE-151：选择审计动作后只查询对应动作记录", async () => {
    vi.mocked(auditApi.actions).mockResolvedValueOnce(["ORDER_CREATE", "POOL_DISABLE"]);
    const otherRow = { ...rows[0], id: 2, actor: "finance", actor_display_name: "财务经办人", action: "POOL_DISABLE", entity_type: "Pool", entity_id: "3" } as AuditLogRow;
    vi.mocked(auditApi.list).mockImplementation(async (params) =>
      params?.action === "ORDER_CREATE"
        ? listResponse([rows[0]])
        : listResponse([rows[0], otherRow]),
    );
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("财务经办人");
    const actionSelect = document.querySelector(".audit-action-select .ant-select-selector") as HTMLElement;
    await ui.click(actionSelect);
    await ui.click(await screen.findByText("新建订单", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(auditApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ action: "ORDER_CREATE" })));
    expect(vi.mocked(auditApi.list).mock.calls.slice(-1)[0]?.[0]?.action).toBe("ORDER_CREATE");
    expect(screen.getByText("审计经办人")).toBeInTheDocument();
    expect(screen.queryByText("财务经办人")).toBeNull();
  });

  it("处理列：取消入库跳工作台重新入库，订单跳台账按编号筛选，未知类型显示占位", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([
      { ...rows[0], id: 1, entity_type: "inventory_cancel", entity_id: "TH0090", action: "ORDER_CANCEL" },
      { ...rows[0], id: 2, entity_type: "order", entity_id: "HS0011-EV", action: "ORDER_UPDATE" },
      { ...rows[0], id: 3, entity_type: "Pool", entity_id: "3", action: "POOL_DISABLE" },
      { ...rows[0], id: 4, entity_type: "future_entity", entity_id: "X1", action: "ORDER_UPDATE" },
    ]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("TH0090")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "处理" })).toBeInTheDocument();

    const cancelRow = screen.getByText("TH0090").closest("tr") as HTMLElement;
    const relink = within(cancelRow).getByRole("link", { name: "重新入库" });
    expect(relink).toHaveAttribute("href", "/#/workbench");

    const orderRow = screen.getByText("HS0011-EV").closest("tr") as HTMLElement;
    expect(within(orderRow).getByRole("link", { name: "去处理" }))
      .toHaveAttribute("href", "/#/business/ledger?keyword=HS0011");

    // 后端资金账户审计实际写 "Pool"（大写类名），「处理」列同样要能跳资金中心。
    const poolRow = screen.getByText("资金账户 #3").closest("tr") as HTMLElement;
    expect(within(poolRow).getByRole("link", { name: "去处理" }))
      .toHaveAttribute("href", "/#/funds");

    const unknownRow = screen.getByText("X1").closest("tr") as HTMLElement;
    const cells = unknownRow.querySelectorAll("td");
    const recoveryCell = cells[cells.length - 1] as HTMLElement;
    expect(recoveryCell.querySelector("a")).toBeNull();
  });
});
