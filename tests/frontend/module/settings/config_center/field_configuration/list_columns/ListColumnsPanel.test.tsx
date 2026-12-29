/** ListColumnsPanel：列表列显示/顺序配置面板。
 *  覆盖：拉取列表、切换列表、隐藏列及调整顺序。 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import type { ListColumnConfig, ListScopeConfig } from "@/shared/api/types/forms";
import { appMessage } from "@/shared/ui/appFeedback";
import { ListKeywordFilters } from "@/shared/ui/filters/ListKeywordFilters";
import { updateListColumnScope, useListViewColumns, useListDefaults } from "@/shared/lib/lists/listColumns";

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

import { renderLight } from "@fixtures/shared/render";
import { ListColumnsPanel } from "@/settings/config_center/field_configuration/list_columns/ListColumnsPanel";

const ledger: ListScopeConfig = {
  revision: "list-revision",
  code: "LEDGER",
  label: "订单台账",
  columns: [
    { key: "order_no", label: "订单号", locked: true, is_visible: true, sort_order: 0 },
    { key: "party", label: "对方 / 来源", locked: false, is_visible: true, sort_order: 10 },
    { key: "actions", label: "操作", locked: true, is_visible: true, sort_order: 20 },
  ],
};

const inventory: ListScopeConfig = {
  code: "INVENTORY",
  label: "库存中心",
  columns: [
    { key: "stock_no", label: "库存编号", locked: true, is_visible: true, sort_order: 0 },
    { key: "cost_amount", label: "成本", locked: false, is_visible: true, sort_order: 10 },
  ],
};

const customColumn: ListColumnConfig = {
  key: "extra:vip_tag",
  label: "VIP 标签",
  locked: false,
  is_visible: true,
  sort_order: 90,
  custom: true,
  source_key: "vip_tag",
  value_labels: { A: "甲" },
};

const ledgerWithCustom: ListScopeConfig = {
  ...ledger,
  columns: [...ledger.columns, customColumn],
};

function ColumnPreview() {
  const { arrange } = useListViewColumns("LEDGER");
  const columns = arrange([{ key: "order_no" }, { key: "party" }, { key: "actions" }]);
  return <div data-testid="business-columns">{columns.map((column) => column.key).join(",")}</div>;
}

function UncachedColumnProbe() {
  useListViewColumns("TEST_PENDING_SCOPE");
  return null;
}

describe("ListColumnsPanel", () => {
  it("列名与字段键过滤清除旧勾选，显示匹配列只更新命中项且保持全表顺序", async () => {
    vi.mocked(listColumnsApi.all).mockResolvedValueOnce([{ ...ledger,
      columns: ledger.columns.map(row => ({ ...row, is_visible: false })) }]);
    renderLight(<ListColumnsPanel />, { user: "admin" });
    const row = (await screen.findByText("订单号")).closest("tr")!;
    await userEvent.click(within(row).getByRole("checkbox"));
    expect(screen.getByText(/已选 1 列/)).toBeVisible();
    const search = screen.getByLabelText("搜索列表字段");
    await userEvent.type(search, "来源");
    expect(screen.getByText(/匹配 1 .*已选 0 列/)).toBeVisible();
    expect(screen.getByRole("button", { name: "上移_party" })).toBeDisabled();
    await userEvent.clear(search);
    await userEvent.type(search, "PARTY");
    await userEvent.click(screen.getByRole("button", { name: "显示匹配列" }));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledOnce());
    expect(vi.mocked(listColumnsApi.save).mock.lastCall![1].map(item => [item.key, item.is_visible]))
      .toEqual([["order_no", false], ["party", true], ["actions", false]]);
    await userEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(screen.getByRole("button", { name: "上移_party" })).toBeEnabled();
  });

  it("列表偏好改变后切换列表可保留草稿或确认放弃，切换后清空筛选", async () => {
    renderLight(<ListColumnsPanel />, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    await userEvent.type(screen.getByLabelText("列宽（像素）"), "174");
    await userEvent.type(screen.getByLabelText("搜索列表字段"), "订单");
    const choose = async () => {
      await userEvent.click(screen.getByRole("combobox", { name: "选择列表" }));
      await userEvent.click(await screen.findByTitle("库存中心"));
    };
    await choose();
    await userEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("列宽（像素）")).toHaveDisplayValue("174");
    await choose();
    await userEvent.click(await screen.findByRole("button", { name: "放弃并切换" }));
    expect(await screen.findByText("库存编号")).toBeVisible();
    expect(screen.getByLabelText("搜索列表字段")).toHaveValue("");
    expect(listColumnsApi.saveView).not.toHaveBeenCalled();
  });

  it("手机列表字段按列名勾选，可在同一行分别上移和下移", async () => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...base, media: query, matches: query.includes("max-width: 640px"),
    }));
    try {
      vi.mocked(listColumnsApi.all).mockResolvedValue([ledgerWithCustom]);
      renderLight(<ListColumnsPanel />, { user: "admin" });
      const customRow = within((await screen.findByText("VIP 标签")).closest("tr")!);
      const custom = within(customRow.getByRole("group", { name: "VIP 标签的列操作" }));
      expect(custom.getByText("指定来源")).toBeVisible();
      expect(custom.getByText("删除")).toBeVisible();
      const row = within(screen.getByText("对方 / 来源").closest("tr")!);
      const choice = row.getByRole("checkbox", { name: "选择列 对方 / 来源" });
      expect(row.getByText("排序")).toBeVisible();
      expect(row.getByRole("button", { name: "上移_party" })).toBeEnabled();
      await userEvent.click(choice);
      expect(screen.getByRole("button", { name: "隐藏所选列" })).toBeEnabled();
      await userEvent.click(row.getByRole("button", { name: "下移_party" }));
      await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalled());
      expect(vi.mocked(listColumnsApi.save).mock.lastCall![1].map(item => item.key)).toEqual(["order_no", "actions", "party", customColumn.key]);
    } finally {
      media.mockRestore();
    }
  });

  it.each([
    ["REBATE_DETAIL", "返点明细", "rebate_type", "返点类型", "返点类型"],
    ["RPT_COMMISSION", "分润对账", "user_id", "人员 ID", "人员 ID（仅导出）"],
  ])("%s 列表按导出属性展示字段名称", async (code, label, key, column, expected) => {
    vi.mocked(listColumnsApi.all).mockResolvedValue([
      { code, label, columns: [{ key, label: column, locked: false, is_visible: true, sort_order: 0 }] },
    ]);
    renderLight(<ListColumnsPanel />, { user: "admin" });
    expect(await screen.findByText(expected)).toBeInTheDocument();
  });

  beforeEach(() => {
    updateListColumnScope(ledger);
    vi.mocked(listColumnsApi.all).mockResolvedValue([ledger, inventory]);
    vi.mocked(listColumnsApi.reset).mockResolvedValue(ledger);
    vi.mocked(listColumnsApi.customFields).mockResolvedValue([
      {
        scope: "CUSTOMER",
        scope_label: "客户建档",
        field_key: "vip_tag",
        label: "VIP 标签",
        field_type: "SELECT",
        options: [{ value: "A", label: "甲" }],
      },
      {
        scope: "DATA",
        scope_label: "数据中已有值",
        field_key: "qa500_note",
        label: "qa500_note",
        field_type: "TEXT",
        options: [],
        data_only: true,
        source_label: "订单",
        row_count: 311,
      },
    ]);
    vi.mocked(listColumnsApi.addCustom).mockImplementation(async (scope, fieldKey, _sourceScope, label) => ({
      ...(scope === "LEDGER" ? ledger : inventory),
      columns: [
        ...(scope === "LEDGER" ? ledger : inventory).columns,
        { ...customColumn, key: `extra:${fieldKey}`, label: label || "VIP 标签" },
      ],
    }));
    vi.mocked(listColumnsApi.removeCustom).mockResolvedValue(ledger);
    vi.mocked(listColumnsApi.save).mockImplementation(async (scope, items) => ({
      ...(scope === "LEDGER" ? ledger : inventory),
      columns: items.map((item, index) => ({
        key: item.key,
        label: (scope === "LEDGER" ? ledger : inventory).columns.find((c) => c.key === item.key)?.label ?? item.key,
        locked: (scope === "LEDGER" ? ledger : inventory).columns.find((c) => c.key === item.key)?.locked ?? false,
        is_visible: item.is_visible,
        sort_order: index * 10,
        fixed: item.fixed ?? null,
      })),
    }));
  });

  it.each(["USERS", "TEAMS", "GAME_TYPES", "CONFIG_POOLS", "ORDER_TYPES", "OPTION_DICTIONARY", "AI_USAGE"])(
    "全量或加载更多的 %s 隐藏每页条数，保留列宽配置", async (code) => {
      vi.mocked(listColumnsApi.all).mockResolvedValue([{ ...ledger, code, desktop_only: true }]);
      renderLight(<ListColumnsPanel />, { user: "admin" });
      await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
      expect(screen.queryByLabelText("每页条数")).toBeNull();
      expect(screen.getByLabelText("列宽（像素）")).toBeVisible();
    },
  );

  it("人员薪资列表可配置默认时序，保存后与分页偏好一同生效", async () => {
    const scope = { ...ledger, code: "RPT_PAYROLL_EXPENSES", label: "报表·人员薪资",
      columns: [{ key: "paid_on", label: "发放日期", locked: false, is_visible: true, sort_order: 0 }],
      view: { widths: {}, marks: {}, keywords: [], page_size: 20, sort_desc: true } };
    vi.mocked(listColumnsApi.all).mockResolvedValue([scope]);
    vi.mocked(listColumnsApi.saveView).mockImplementation(async (_code, view) => ({ ...scope, view }));
    function Preview() {
      const { pageSize, sortDesc } = useListDefaults(scope.code);
      return <span>{pageSize}条{sortDesc ? "降序" : "升序"}</span>;
    }
    renderLight(<><ListColumnsPanel /><Preview /></>, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    await userEvent.click(screen.getByRole("combobox", { name: "默认时序" }));
    await userEvent.click(await screen.findByText("最旧在前", { selector: ".ant-select-item-option-content" }));
    await userEvent.click(screen.getByRole("button", { name: "保存列表偏好" }));
    expect(await screen.findByText("20条升序")).toBeVisible();
  });

  it("找号训练只设置每页条数，保存后立即更新分页默认值", async () => {
    const scope = { code: "AI_FINDER_TRAINING", label: "找号训练", desktop_only: true, columns: [] };
    vi.mocked(listColumnsApi.all).mockResolvedValue([scope]);
    vi.mocked(listColumnsApi.saveView).mockImplementation(async (_code, view) => ({ ...scope, view }));
    function Consumer() {
      return <span>每页{useListDefaults(scope.code).pageSize}条</span>;
    }
    renderLight(<><ListColumnsPanel /><Consumer /></>, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    expect(screen.queryByLabelText("新增列")).toBeNull();
    expect(screen.queryByLabelText("配置列")).toBeNull();
    await userEvent.click(screen.getByRole("combobox", { name: "每页条数" }));
    await userEvent.click(await screen.findByText("20", { selector: ".ant-select-item-option-content" }));
    await userEvent.click(screen.getByRole("button", { name: "保存列表偏好" }));
    expect(await screen.findByText("每页20条")).toBeInTheDocument();
  });

  it("电脑列表字段读取失败只保留重试提示，重试后恢复列表", async () => {
    vi.mocked(listColumnsApi.all).mockRejectedValueOnce(new Error("读取列表失败"));
    renderLight(<ListColumnsPanel />, { user: "admin" });
    expect(await screen.findByText("读取列表失败")).toBeVisible();
    expect(screen.queryByText(/列表字段不可用|该列表暂无可配置的列/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("button", { name: "列表偏好" })).toBeEnabled();
  });

  it("手机列表字段首次加载失败暂停写入，重新加载后可配置标记条件", async () => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...base, media: query, matches: query.includes("max-width: 640px"),
    }));
    try {
      vi.mocked(listColumnsApi.all).mockRejectedValueOnce(new Error("读取列表失败"));
      renderLight(<ListColumnsPanel />, { user: "admin" });
      expect(await screen.findByText("读取列表失败")).toBeVisible();
      expect(screen.queryByText("该列表暂无可配置的列")).toBeNull();
      for (const name of ["显示全部列", "新增列", "恢复默认列配置"]) {
        expect(screen.getByRole("button", { name })).toBeDisabled();
      }
      await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
      await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
      expect(screen.getByRole("button", { name: "新增列" })).toBeEnabled();
      await userEvent.click(screen.getByRole("combobox", { name: "颜色标记" }));
      await userEvent.click(await screen.findByText("红色", { selector: ".ant-select-item-option-content" }));
      expect(screen.getByText("标记条件", { selector: "label" })).toBeVisible();
      expect(screen.getByText("标记触发值", { selector: "label" })).toBeVisible();
    } finally {
      media.mockRestore();
    }
  });

  it("列表偏好定位首个无效标记列，修正后保留其他列宽并保存", async () => {
    const view = { widths: { order_no: 175 }, keywords: [],
      marks: { party: { op: "gt" as const, color: "red" as const, value: "abc" } } };
    vi.mocked(listColumnsApi.all).mockResolvedValue([{ ...ledger, view }]);
    vi.mocked(listColumnsApi.saveView).mockImplementation(async (_, next) => ({ ...ledger, view: next }));
    renderLight(<ListColumnsPanel />, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    const save = screen.getByRole("button", { name: "保存列表偏好" });
    await userEvent.click(save);
    const warning = "请检查「对方 / 来源」的标记条件";
    expect(screen.getByText(warning)).toBeVisible();
    expect(listColumnsApi.saveView).not.toHaveBeenCalled();
    const input = screen.getByLabelText("标记触发值");
    expect(input).toHaveValue("abc");
    await userEvent.clear(input);
    await userEvent.type(input, "10");
    expect(screen.queryByText(warning)).toBeNull();
    await userEvent.click(save);
    await waitFor(() => expect(listColumnsApi.saveView).toHaveBeenCalledWith("LEDGER",
      { ...view, marks: { party: { ...view.marks.party, value: "10" } } }, "list-revision"));
  });

  it("列表偏好保存后应用每页条数、时序和快捷筛选", async () => {
    const view = { widths: {}, marks: {}, keywords: ["微信"], page_size: 20, sort_desc: false };
    vi.mocked(listColumnsApi.all).mockResolvedValue([{ ...ledger, view }]);
    vi.mocked(listColumnsApi.saveView).mockImplementation(async (_code, next) => ({ ...ledger, view: next }));
    const onChange = vi.fn();
    function Consumer() {
      const { pageSize, sortDesc } = useListDefaults("LEDGER");
      return <><span>{pageSize}条{sortDesc ? "降序" : "升序"}</span>
        <ListKeywordFilters scope="LEDGER" value="" onChange={onChange} /></>;
    }
    renderLight(<><ListColumnsPanel /><Consumer /></>, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    await userEvent.type(screen.getByLabelText("列宽（像素）"), "160");
    await userEvent.click(screen.getByRole("button", { name: "保存列表偏好" }));
    await waitFor(() => expect(listColumnsApi.saveView).toHaveBeenCalledWith("LEDGER", { ...view, widths: { order_no: 160 } }, "list-revision"));
    expect(await screen.findByText("20条升序")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "微信" }));
    expect(onChange).toHaveBeenCalledWith("微信");
  });

  it("列表配置首屏展示工具栏、明细和首个列表的列", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());
    expect(screen.getByText("对方 / 来源")).toBeInTheDocument();
    // 身份列 order_no 的隐藏按钮不再被禁用
    expect(screen.getByRole("button", { name: "显示_order_no" })).not.toBeDisabled();
    expect(screen.queryByRole("columnheader", { name: "字段键" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "查看字段键" }));
    expect(screen.getByRole("columnheader", { name: "字段键" })).toBeInTheDocument();
    expect(screen.getByText("order_no", { exact: true })).toBeInTheDocument();

    expect(screen.getByTestId("list-columns-master")).toHaveClass("list-columns__toolbar");
    expect(screen.getByTestId("list-columns-detail")).toHaveClass("list-columns__detail");
  });

  it("保存响应直接同步业务列表，较早的读取结果不能覆盖新配置", async () => {
    let finishOldRead!: (value: ListScopeConfig[]) => void;
    const { rerender } = renderLight(<><ListColumnsPanel /><ColumnPreview /></>, { user: "admin" });
    await screen.findByText("对方 / 来源");
    await waitFor(() => expect(screen.getByTestId("business-columns")).toHaveTextContent("party"));
    const calls = vi.mocked(listColumnsApi.all).mock.calls.length;
    vi.mocked(listColumnsApi.all).mockReturnValueOnce(new Promise((resolve) => { finishOldRead = resolve; }));
    rerender(<><ListColumnsPanel /><ColumnPreview /><UncachedColumnProbe /></>);
    await waitFor(() => expect(listColumnsApi.all).toHaveBeenCalledTimes(calls + 1));
    await userEvent.click(screen.getByRole("button", { name: "显示_party" }));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("business-columns")).not.toHaveTextContent("party"));
    await act(async () => finishOldRead([ledger, inventory]));
    expect(screen.getByTestId("business-columns")).not.toHaveTextContent("party");
  });

  it("下移列：提交顺序随数组位置变化", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "下移_party" }));

    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalled());
    const [, items] = vi.mocked(listColumnsApi.save).mock.calls[0];
    expect(items.map((item) => item.key)).toEqual(["order_no", "actions", "party"]);
    expect(items.map((item) => item.sort_order)).toEqual([0, 10, 20]);
  });

  it("调序失败后恢复行位置，再次移动保留偏好草稿", async () => {
    const error = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
    vi.mocked(listColumnsApi.save).mockRejectedValueOnce(new Error("调序失败"));
    renderLight(<ListColumnsPanel />, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    await userEvent.type(screen.getByLabelText("列宽（像素）"), "174");
    const down = () => screen.getByRole("button", { name: "下移_party" });
    await userEvent.click(down());
    await waitFor(() => expect(error).toHaveBeenCalledWith("调序失败"));
    error.mockRestore();
    expect(down()).toBeEnabled();
    await userEvent.click(down());
    await waitFor(() => expect(down()).toBeDisabled());
    expect(screen.getByRole("button", { name: "下移_actions" })).toBeEnabled();
    expect(screen.getByLabelText("列宽（像素）")).toHaveDisplayValue("174");
  });

  it("切换列表时清除上一列表的偏好保存错误", async () => {
    vi.mocked(listColumnsApi.saveView).mockRejectedValueOnce(new Error("订单偏好已变化"));
    renderLight(<ListColumnsPanel />, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "列表偏好" }));
    await userEvent.click(screen.getByRole("button", { name: "保存列表偏好" }));
    expect(await screen.findByText("订单偏好已变化")).toBeVisible();
    await userEvent.click(within(screen.getByTestId("list-columns-master")).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    await screen.findByText("库存编号");
    expect(screen.queryByText("订单偏好已变化")).toBeNull();
  });

  it("切换列表后旧目标的恢复确认不再有效", async () => {
    renderLight(<ListColumnsPanel />);
    await screen.findByText("订单号");
    await userEvent.click(screen.getByRole("button", { name: "恢复默认列配置" }));
    expect(await screen.findByText("确认恢复")).toBeInTheDocument();
    const master = screen.getByTestId("list-columns-master");
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    await screen.findByText("库存编号");
    expect(screen.queryByText("确认恢复")).not.toBeInTheDocument();
    expect(listColumnsApi.reset).not.toHaveBeenCalled();
  });

  it("切换列表后相同字段的旧删除确认不再有效", async () => {
    vi.mocked(listColumnsApi.all).mockResolvedValue([ledgerWithCustom, { ...inventory, columns: [...inventory.columns, customColumn] }]);
    renderLight(<ListColumnsPanel />);
    await screen.findByText("VIP 标签");
    await userEvent.click(screen.getByRole("button", { name: "删除_extra:vip_tag" }));
    expect(await screen.findByText("确认删除")).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId("list-columns-master")).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    await screen.findByText("库存编号");
    expect(screen.queryByText("确认删除")).not.toBeInTheDocument();
    expect(listColumnsApi.removeCustom).not.toHaveBeenCalled();
  });

  it("保存中切换列表，成功或失败都只更新原列表", async () => {
    // 后端保存结果：party 被隐藏。首次 all() 仍是旧快照（party 可见）。
    const savedLedger: ListScopeConfig = {
      ...ledger,
      columns: ledger.columns.map((column) =>
        column.key === "party" ? { ...column, is_visible: false } : column,
      ),
    };
    vi.mocked(listColumnsApi.all).mockResolvedValue([ledger, inventory]);
    let finishSave!: (value: ListScopeConfig) => void;
    vi.mocked(listColumnsApi.save).mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    renderLight(<ListColumnsPanel />, { user: "admin" });
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());

    // 保存订单台账期间先切到库存中心，旧请求不能替换当前表格。
    await userEvent.click(screen.getByRole("button", { name: "显示_party" }));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalled());
    const master = screen.getByTestId("list-columns-master");
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    await act(async () => { finishSave(savedLedger); });
    await waitFor(() => expect(screen.getByText("库存编号")).toBeInTheDocument());
    expect(screen.queryByText("对方 / 来源")).not.toBeInTheDocument();

    // 切回原列表后仍保留保存结果。
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("订单台账"));
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());
    const partyRow = screen.getByText("对方 / 来源").closest("tr") as HTMLElement;
    expect(within(partyRow).getByText("已隐藏")).toBeInTheDocument();

    // 库存保存失败时，回滚也只影响库存中心。
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    await screen.findByText("成本");
    let failSave!: (reason: Error) => void;
    vi.mocked(listColumnsApi.save).mockImplementationOnce(() => new Promise((_resolve, reject) => { failSave = reject; }));
    await userEvent.click(screen.getByRole("button", { name: "显示_cost_amount" }));
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("订单台账"));
    await act(async () => { failSave(new Error("保存失败")); });
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());
    expect(screen.queryByText("库存编号")).not.toBeInTheDocument();
    await userEvent.click(within(master).getByRole("combobox"));
    await userEvent.click(await screen.findByTitle("库存中心"));
    const costRow = (await screen.findByText("成本")).closest("tr") as HTMLElement;
    expect(within(costRow).getByText("显示")).toBeInTheDocument();
  });

  it("固定列：选中后随整表提交", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("combobox", { name: "固定_party" }));
    await userEvent.click(await screen.findByTitle("固定左侧"));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledTimes(1));
    const lastItems = vi.mocked(listColumnsApi.save).mock.calls[0][1];
    expect(lastItems.find((item) => item.key === "party")?.fixed).toBe("left");
  });

  it("全部显示：一次提交把所有列设为可见", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "显示_party" }));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledTimes(1));
    const [scope, hidden] = vi.mocked(listColumnsApi.save).mock.calls[0];
    expect(scope).toBe("LEDGER");
    expect(hidden.map((item) => item.key)).toEqual(["order_no", "party", "actions"]);
    expect(hidden.find((item) => item.key === "party")?.is_visible).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "显示全部列" }));
    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(listColumnsApi.save).mock.calls;
    const saved = calls[calls.length - 1][1];
    expect(saved.map((item) => item.key)).toEqual(["order_no", "party", "actions"]);
    expect(saved.every((item) => item.is_visible)).toBe(true);
  });

  it("恢复默认：二次确认后清空该列表配置并回填默认列", async () => {
    let finishReset!: (value: ListScopeConfig) => void;
    vi.mocked(listColumnsApi.reset).mockImplementationOnce(() => new Promise((resolve) => { finishReset = resolve; }));
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "恢复默认列配置" }));
    await userEvent.click(await screen.findByText("确认恢复"));

    await waitFor(() => expect(listColumnsApi.reset).toHaveBeenCalledWith("LEDGER", "list-revision"));
    // 恢复尚未完成时不能同时发起另一次修改，避免后返回的结果覆盖新配置。
    expect(screen.getByRole("button", { name: "新增列" })).toBeDisabled();
    await act(async () => { finishReset(ledger); });
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());
    expect(screen.getByText("对方 / 来源")).toBeInTheDocument();
  });

  it("新增列：选字段后确认，回填自定义列并标注「自定义」", async () => {
    vi.mocked(listColumnsApi.customFields).mockRejectedValueOnce(new Error("候选字段加载失败"));
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());
    const actionColumn = () => screen.getByTestId("list-columns-detail").querySelector("colgroup col:last-child");
    expect(actionColumn()).toHaveStyle({ width: "184px" });

    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    const dialog = within(screen.getByRole("dialog", { name: "新增自定义列" }));
    expect(await dialog.findByText("候选字段加载失败")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "重新加载" }));
    await userEvent.click(await screen.findByRole("combobox", { name: "自定义列来源字段" }));
    await userEvent.click(await screen.findByTitle("VIP 标签"));
    await userEvent.type(screen.getByRole("textbox", { name: "自定义列列名" }), "会员等级");
    await userEvent.click(screen.getByRole("button", { name: /确认新增/ }));

    await waitFor(() =>
      expect(listColumnsApi.addCustom).toHaveBeenCalledWith("LEDGER", "vip_tag", "CUSTOMER", "会员等级", "list-revision"),
    );
    await waitFor(() => expect(screen.getByText("会员等级")).toBeInTheDocument());
    expect(screen.getAllByText("自定义").length).toBeGreaterThan(0);
    expect(actionColumn()).toHaveStyle({ width: "316px" });
  });

  it("新增列提交期间锁定字段和列名", async () => {
    vi.mocked(listColumnsApi.addCustom).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<ListColumnsPanel />);
    await screen.findByText("订单号");
    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    const dialog = within(screen.getByRole("dialog", { name: "新增自定义列" }));
    await userEvent.click(dialog.getByRole("combobox", { name: "自定义列来源字段" }));
    await userEvent.click(await screen.findByTitle("VIP 标签"));
    await userEvent.click(dialog.getByRole("button", { name: "确认新增" }));
    await waitFor(() => expect(listColumnsApi.addCustom).toHaveBeenCalledTimes(1));
    expect(dialog.getByRole("combobox", { name: "自定义列来源字段" })).toBeDisabled();
    expect(dialog.getByRole("textbox", { name: "自定义列列名" })).toBeDisabled();
  });

  it("重新打开弹窗后不接受上次候选字段请求的结果", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof listColumnsApi.customFields>>) => void;
    vi.mocked(listColumnsApi.customFields).mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    renderLight(<ListColumnsPanel />);
    await screen.findByText("订单号");
    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "新增自定义列" })).getByRole("button", { name: "取消" }));
    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    await waitFor(() => expect(listColumnsApi.customFields).toHaveBeenCalledTimes(2));
    await act(async () => { finishOld([]); });
    await userEvent.click(screen.getByRole("combobox", { name: "自定义列来源字段" }));
    expect(await screen.findByTitle("VIP 标签")).toBeInTheDocument();
  });

  it("新增失败时在弹窗内显示错误", async () => {
    vi.mocked(listColumnsApi.addCustom).mockRejectedValueOnce(new Error("新增列失败"));
    renderLight(<ListColumnsPanel />);
    await screen.findByText("订单号");
    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    await userEvent.click(screen.getByRole("combobox", { name: "自定义列来源字段" }));
    await userEvent.click(await screen.findByTitle("VIP 标签"));
    const dialog = screen.getByRole("dialog", { name: "新增自定义列" });
    await userEvent.click(within(dialog).getByRole("button", { name: /确认新增/ }));
    expect(await within(dialog).findByText("新增列失败")).toBeInTheDocument();
  });

  it("同名字段按选中的表单来源新增", async () => {
    vi.mocked(listColumnsApi.customFields).mockResolvedValue([
      { scope: "HS", scope_label: "回收", field_key: "vip_tag", label: "会员标签", field_type: "SELECT", options: [] },
      { scope: "HS", scope_label: "回收", field_key: "old_vip_tag", label: "会员标签", field_type: "SELECT", options: [] },
      { scope: "TH", scope_label: "提号", field_key: "vip_tag", label: "会员标签", field_type: "SELECT", options: [] },
    ]);
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    await userEvent.click(await screen.findByRole("combobox", { name: "自定义列来源字段" }));
    expect(await screen.findByTitle("会员标签（回收） · vip_tag")).toBeInTheDocument();
    expect(screen.getByTitle("会员标签（回收） · old_vip_tag")).toBeInTheDocument();
    await userEvent.click(await screen.findByTitle("会员标签（提号）"));
    await userEvent.click(screen.getByRole("button", { name: /确认新增/ }));
    await waitFor(() => expect(listColumnsApi.addCustom).toHaveBeenCalledWith("LEDGER", "vip_tag", "TH", "", "list-revision"));
  });

  it("历史列可指定来源且保留列配置", async () => {
    const historical = { ...customColumn, source_key: "vip_tag", source_scope: null, field_type: "SELECT" };
    vi.mocked(listColumnsApi.all).mockResolvedValue([{ ...ledger, columns: [...ledger.columns, historical] }, inventory]);
    vi.mocked(listColumnsApi.customFields).mockResolvedValue([
      { scope: "CUSTOMER", scope_label: "客户建档", field_key: "vip_tag", label: "VIP 标签", field_type: "SELECT", options: [] },
      { scope: "HS", scope_label: "回收", field_key: "vip_tag", label: "不匹配的文本", field_type: "TEXT", options: [] },
    ]);
    vi.mocked(listColumnsApi.bindSource).mockResolvedValue({ ...ledger, columns: [...ledger.columns, { ...historical, source_scope: "CUSTOMER" }] });
    renderLight(<ListColumnsPanel />);
    await userEvent.click(await screen.findByRole("button", { name: `指定来源_${historical.key}` }));
    await userEvent.click(await screen.findByRole("combobox", { name: "自定义列来源字段" }));
    expect(screen.queryByTitle("不匹配的文本")).not.toBeInTheDocument();
    await userEvent.click(await screen.findByTitle("VIP 标签"));
    await userEvent.click(screen.getByRole("button", { name: /确认来源/ }));
    await waitFor(() => expect(listColumnsApi.bindSource).toHaveBeenCalledWith("LEDGER", historical.key, "CUSTOMER", "list-revision"));
  });

  it("新增列：「数据中已有值」分组按来源与行数展示并可选", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("订单号")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "新增列" }));
    await userEvent.click(await screen.findByRole("combobox", { name: "自定义列来源字段" }));

    const option = await screen.findByTitle("qa500_note（订单 311 行）");
    expect(option).toBeInTheDocument();
    expect(screen.getByText("数据中已有值（按原值展示）")).toBeInTheDocument();

    await userEvent.click(option);
    await userEvent.click(screen.getByRole("button", { name: /确认新增/ }));
    await waitFor(() =>
      expect(listColumnsApi.addCustom).toHaveBeenCalledWith("LEDGER", "qa500_note", "DATA", "", "list-revision"),
    );
  });

  it("删除自定义列：二次确认后调用 removeCustom 并从列表移除", async () => {
    const success = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    vi.mocked(listColumnsApi.all).mockResolvedValue([ledgerWithCustom, inventory]);
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("VIP 标签")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "删除_extra:vip_tag" }));
    await userEvent.click(await screen.findByText("确认删除"));

    await waitFor(() =>
      expect(listColumnsApi.removeCustom).toHaveBeenCalledWith(
        "LEDGER",
        "extra:vip_tag",
        "list-revision",
      ),
    );
    await waitFor(() => expect(screen.queryByText("VIP 标签")).not.toBeInTheDocument());
    expect(success).toHaveBeenCalledWith("自定义列已删除");
    success.mockRestore();
  });

  it.each(["保存失败", "返回其他列表"])("批量隐藏遇到%s时恢复原显示状态，保留勾选供重试", async (scenario) => {
    const save = vi.mocked(listColumnsApi.save);
    if (scenario === "保存失败") save.mockRejectedValueOnce(new Error("保存失败"));
    else save.mockResolvedValueOnce(inventory);
    const error = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
    try {
      renderLight(<ListColumnsPanel />, { user: "admin" });
      const row = (await screen.findByText("对方 / 来源")).closest("tr") as HTMLElement;
      const checkbox = within(row).getByRole("checkbox");
      await userEvent.click(checkbox);
      const hide = screen.getByRole("button", { name: "隐藏所选列" });
      await userEvent.click(hide);
      await waitFor(() => expect(error).toHaveBeenCalled());
      expect(within(row).getByText("显示")).toBeVisible();
      expect(checkbox).toBeChecked();
      await userEvent.click(hide);
      await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
      expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
      await waitFor(() => expect(checkbox).not.toBeChecked());
    } finally {
      error.mockRestore();
    }
  });

  it("批量隐藏：锁定列（身份列）勾选后同样生效，不再静默跳过（#15）", async () => {
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    // 与「所有列均可隐藏」口径一致：身份列勾选框保持可选
    const orderRow = screen.getByText("订单号").closest("tr") as HTMLElement;
    const orderCheckbox = orderRow.querySelector('input[type="checkbox"]') as HTMLElement;
    expect(orderCheckbox).not.toBeDisabled();
    await userEvent.click(orderCheckbox);
    const partyRow = screen.getByText("对方 / 来源").closest("tr") as HTMLElement;
    await userEvent.click(partyRow.querySelector('input[type="checkbox"]') as HTMLElement);

    await userEvent.click(screen.getByRole("button", { name: "隐藏所选列" }));

    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledTimes(1));
    const [scope, items] = vi.mocked(listColumnsApi.save).mock.calls[0];
    expect(scope).toBe("LEDGER");
    const orderNo = (items as Array<{ key: string; is_visible: boolean }>).find(
      (item) => item.key === "order_no",
    );
    expect(orderNo?.is_visible).toBe(false);
    expect(items.find((item) => item.key === "party")?.is_visible).toBe(false);
  });

  it("拖拽排序：拖起一行 drop 到另一行位置后整表提交新顺序", async () => {
    const { fireEvent } = await import("@testing-library/react");
    renderLight(<ListColumnsPanel />);
    await waitFor(() => expect(screen.getByText("对方 / 来源")).toBeInTheDocument());

    // 行 tr 由 antd 写入 data-row-key（列键），避开与表头同名文本的歧义
    const sourceRow = document.querySelector('tr[data-row-key="actions"]') as HTMLElement;
    const targetRow = document.querySelector('tr[data-row-key="order_no"]') as HTMLElement;
    expect(sourceRow).toBeTruthy();
    expect(targetRow).toBeTruthy();

    fireEvent.dragStart(sourceRow);
    fireEvent.drop(targetRow);

    await waitFor(() => expect(listColumnsApi.save).toHaveBeenCalledTimes(1));
    const [, items] = vi.mocked(listColumnsApi.save).mock.calls[0];
    const order = (items as Array<{ key: string }>).map((item) => item.key);
    expect(order[0]).toBe("actions");
    expect(order.indexOf("order_no")).toBe(1);
  });
});
