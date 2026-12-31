// @vitest-environment jsdom
/** applyColumnConfig：按列表列配置过滤 + 排序的纯函数。
 *  口径：无配置原样返回；未知列视为可见并排末尾；隐藏列剔除。 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { actionColumnWidth, actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { applyColumnConfig, columnKey, formatCustomValue, readCustomValue, readListDefaults, updateListColumnScope, useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { ListScopeConfig } from "@/shared/api/types/forms";

const config: ListScopeConfig = {
  code: "LEDGER",
  label: "订单台账",
  columns: [
    { key: "trade_date", label: "日期", locked: false, is_visible: true, sort_order: 0 },
    { key: "order_no", label: "订单号", locked: true, is_visible: true, sort_order: 10 },
  ],
};

it("订单台账首次进入只读取本页配置，并复用分页和排序偏好", async () => {
  const view = { keywords: [], widths: {}, marks: {}, page_size: 25, sort_desc: false };
  const all = vi.spyOn(listColumnsApi, "all").mockResolvedValue([{ ...config, view }]);
  try {
    const defaults = await Promise.all([readListDefaults("LEDGER"), readListDefaults("LEDGER")]);
    expect(all).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledWith("LEDGER");
    expect(defaults[0]).toEqual({ pageSize: 25, sortDesc: false });
  } finally {
    all.mockRestore();
  }
});

it("表单选项改名后已缓存的自定义列刷新，无需重新进入列表", async () => {
  const scope = (label: string): ListScopeConfig => ({
    code: "CUSTOMER", label: "客户", columns: [{
      key: "extra:grade", source_key: "grade", label: "等级", field_type: "SELECT", custom: true,
      is_visible: true, locked: false, sort_order: 0, value_labels: { A: label },
    }],
  });
  const all = vi.spyOn(listColumnsApi, "all").mockResolvedValue([scope("新等级")]);
  updateListColumnScope(scope("原等级"));
  const view = renderHook(() => useListViewColumns("CUSTOMER"));
  try {
    expect(view.result.current.columns?.[0].value_labels?.A).toBe("原等级");
    act(() => notifyReferenceDataChanged("formFields"));
    await waitFor(() => expect(view.result.current.columns?.[0].value_labels?.A).toBe("新等级"));
  } finally {
    view.unmount();
    all.mockRestore();
    updateListColumnScope({ ...scope(""), columns: [] });
  }
});

it("操作列按最宽按钮组合预留空间，后台列宽、固定和隐藏设置优先", () => {
  expect(actionGroupWidth([44])).toBe(80);
  expect(actionGroupWidth([44, 44, 44, 44, false])).toBe(236);
  expect(actionGroupWidth([36, 36], { gap: 4 })).toBe(112);
  const width = actionColumnWidth([false, true], extra => [extra && 58, 44, 44, 72]);
  expect(width).toBe(278);
  expect(actionColumnWidth([false], extra => [extra && 58, 44, 44, 72])).toBe(212);
  expect(actionColumnWidth([false], primary => [primary && 88, 49], { gap: 4, padding: 4 })).toBe(80);
  const actions = { key: "actions", label: "操作", locked: false, is_visible: true, sort_order: 1, fixed: "left" as const };
  const view = { widths: { actions: 124 }, keywords: [], marks: {} };
  const source = [{ key: "actions", width }];
  expect(applyColumnConfig(source, { ...config, columns: [actions], view })[0]).toMatchObject({ width: 124, fixed: "left" });
  expect(applyColumnConfig(source, { ...config, columns: [{ ...actions, is_visible: false }], view })).toEqual([]);
});

it("列宽与阈值标记保留原单元格属性，空值不参与数字比较", () => {
  const [column] = applyColumnConfig([{ dataIndex: "order_no", width: 80,
    onCell: (_row: { order_no: string | null }) => ({ className: "original", title: "详情" }) }], {
    ...config, view: { widths: { order_no: 160 }, keywords: [], marks: { order_no: { op: "lt", color: "red", value: "2" } } },
  });
  expect(column.width).toBe(160);
  expect(column.onCell({ order_no: "1" })).toEqual({ className: "original ui-list-mark-red", title: "详情" });
  for (const value of ["2", null, "", "12"]) expect(column.onCell({ order_no: value }).className).toBe("original");
});

const columns = [
  { dataIndex: "order_no" },
  { dataIndex: "trade_date" },
  { dataIndex: "unknown_new" },
];

describe("applyColumnConfig", () => {
  it("自定义列优先显示订单保存的历史选项名称", () => {
    const configured: ListScopeConfig = {
      code: "LEDGER", label: "订单台账", columns: [{
        key: "extra:legacy_quality_tag", source_key: "legacy_quality_tag", label: "质量",
        locked: false, custom: true, is_visible: true, sort_order: 0,
        value_labels: { legacy_quality_tag_01: "新名称" },
      }],
    };
    type Column = { key?: string; render?: (value: unknown, row: unknown) => unknown };
    const column = applyColumnConfig<Column>([], configured)[0];
    expect(column.render?.(null, {
      extra_values: { legacy_quality_tag: "legacy_quality_tag_01" },
      option_label_snapshot: { legacy_quality_tag: "原名称" },
    })).toBe("原名称");
    expect(column.render?.(null, { extra_values: { legacy_quality_tag: "legacy_quality_tag_01" } })).toBe("新名称");
    expect(column.render?.(null, {
      extra_values: { legacy_quality_tag: ["legacy_quality_tag_01", "legacy_quality_tag_02"] },
      option_label_snapshot: { legacy_quality_tag: { legacy_quality_tag_01: "原甲", legacy_quality_tag_02: "原乙" } },
    })).toBe("原甲、原乙");
  });

  it("按配置排序并剔除隐藏列", () => {
    expect(applyColumnConfig(columns, undefined)).toEqual(columns);
    const result = applyColumnConfig([...columns, { dataIndex: "internal" }], {
      ...config, columns: [...config.columns, { key: "internal", label: "内部", locked: false, is_visible: false, sort_order: 20 }],
    });
    expect(result.map(columnKey)).toEqual(["trade_date", "order_no", "unknown_new"]);
      expect(result[result.length - 1]).toEqual({ dataIndex: "unknown_new" });
  });


  it("columnKey 支持 key / 字符串 dataIndex / 数组 dataIndex", () => {
    expect(columnKey({ key: "actions" })).toBe("actions");
    expect(columnKey({ dataIndex: "party" })).toBe("party");
    expect(columnKey({ dataIndex: ["a", "b"] })).toBe("a.b");
    expect(columnKey({})).toBe("");
  });

  it("配置里的固定态覆盖到列定义上，列宽配置不再影响列定义", () => {
    const withSize: ListScopeConfig = {
      ...config,
      columns: config.columns.map((column) =>
        column.key === "order_no"
          ? { ...column, fixed: "left" as const }
          : column,
      ),
    };
    const result = applyColumnConfig(columns, withSize);
    const orderNo = result.find((column) => columnKey(column) === "order_no");
    expect(orderNo).toMatchObject({ fixed: "left" });
    // 未配置宽度的列不受影响（仍是原对象，不无谓重建）
    const tradeDate = result.find((column) => columnKey(column) === "trade_date");
    expect(tradeDate).toEqual({ dataIndex: "trade_date" });
    const original = [{ dataIndex: "order_no", width: 220 }];
    const nullFixed = applyColumnConfig(original, { ...config,
      columns: [{ key: "order_no", label: "订单号", locked: true, is_visible: true, sort_order: 0, fixed: null }],
    });
    expect(nullFixed[0]).toEqual(original[0]);
  });

  it("自定义列自动注入：生成列定义、按 sort_order 排序、按 is_visible 隐藏", () => {
    const withCustom: ListScopeConfig = {
      ...config,
      columns: [
        ...config.columns,
        {
          key: "extra:vip_tag",
          label: "VIP 标签",
          locked: false,
          is_visible: true,
          sort_order: 5,
          custom: true,
          source_key: "vip_tag",
          value_labels: { A: "甲", B: "乙" },
        },
      ],
    };
    const result = applyColumnConfig(columns, withCustom);
    expect(result.map(columnKey)).toEqual([
      "trade_date",
      "extra:vip_tag",
      "order_no",
      "unknown_new",
    ]);
    const generated = result.find(
      (column) => columnKey(column) === "extra:vip_tag",
    ) as unknown as {
      title: string;
      render: (value: unknown, row: unknown) => string;
    };
    expect(generated.title).toBe("VIP 标签");
    expect(generated.render(null, { extra_values: { vip_tag: "A" } })).toBe("甲");
    expect(generated.render(null, { form_extra: { vip_tag: "B" } })).toBe("乙");
    expect(generated.render(null, {})).toBe("-");

    const hidden = applyColumnConfig(columns, {
      ...withCustom,
      columns: withCustom.columns.map((column) =>
        column.key === "extra:vip_tag" ? { ...column, is_visible: false } : column,
      ),
    });
    expect(hidden.map(columnKey)).not.toContain("extra:vip_tag");
    const fixed = applyColumnConfig(columns, { ...withCustom, columns: withCustom.columns.map(column =>
      column.key === "extra:vip_tag" ? { ...column, fixed: "left" as const, sort_order: 30 } : column,
    ) });
    expect(fixed.filter(column => columnKey(column) === "extra:vip_tag")).toHaveLength(1);
    expect(fixed.find(column => columnKey(column) === "extra:vip_tag")).toMatchObject({ fixed: "left" });
  });

  it("readCustomValue：form_extra 优先，其次 extra_values，最后行对象自身键", () => {
    expect(readCustomValue({ form_extra: { a: 1 }, extra_values: { a: 2 } }, "a")).toBe(1);
    expect(readCustomValue({ extra_values: { a: 2 } }, "a")).toBe(2);
    expect(readCustomValue({ a: 3 }, "a")).toBe(3);
    expect(readCustomValue({ form_extra: null }, "a")).toBeUndefined();
    expect(readCustomValue(null, "a")).toBeUndefined();
  });

  it("formatCustomValue：选项翻译、多选顿号、布尔、空值与对象", () => {
    expect(formatCustomValue("A", { A: "甲" })).toBe("甲");
    expect(formatCustomValue(["A", "B"], { A: "甲", B: "乙" })).toBe("甲、乙");
    expect(formatCustomValue(true)).toBe("是");
    expect(formatCustomValue(false)).toBe("否");
    expect(formatCustomValue(null)).toBe("-");
    expect(formatCustomValue("")).toBe("-");
    expect(formatCustomValue({ x: 1 })).toBe('{"x":1}');
  });
});

it("库存单页配置合并在途请求，保留其他台账缓存并按需补全其他列表", async () => {
  const inventory = { ...config, code: "INVENTORY" };
  const all = vi.spyOn(listColumnsApi, "all").mockResolvedValueOnce([inventory]).mockResolvedValue([inventory, config]);
  try {
    updateListColumnScope(config);
    await Promise.all([readListDefaults("INVENTORY"), readListDefaults("INVENTORY")]);
    await readListDefaults("LEDGER");
    expect(all).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledWith("INVENTORY");
    const partner = { ...config, code: "COUNTERPARTY", view: { keywords: [], widths: {}, marks: {}, page_size: 25, sort_desc: false } };
    all.mockResolvedValueOnce([partner]);
    const defaults = await Promise.all([readListDefaults("COUNTERPARTY"), readListDefaults("COUNTERPARTY")]);
    expect(all).toHaveBeenCalledTimes(2);
    expect(all).toHaveBeenLastCalledWith("COUNTERPARTY");
    expect(defaults[0]).toEqual({ pageSize: 25, sortDesc: false });
    await readListDefaults("INVENTORY");
    expect(all).toHaveBeenCalledTimes(2);
    for (const scope of ["FUND_POOLS", "CASHFLOW", "STUDIO_CASHFLOW", "STUDIO_COMPARISON", "DEPOSITS", "RECONCILIATIONS", "PROOF_CHECKS", "INSTALLMENT", "PAYROLL", "RPT_COMMISSION", "LEAD"]) {
      all.mockResolvedValueOnce([{ ...config, code: scope }]);
      await readListDefaults(scope);
      expect(all).toHaveBeenLastCalledWith(scope);
    }
    await readListDefaults("AUDIT_LOG");
    expect(all).toHaveBeenLastCalledWith();
  } finally {
    all.mockRestore();
  }
});

async function checkDefaultPagePrefetch(scope: "INSTALLMENT" | "INVENTORY") {
  const { prefetchListFirstPage } = await import("@/shared/prefetch/listFirstPage");
  const lists = await import("@/shared/lib/lists/listColumns");
  const key = `erp.${scope.toLowerCase()}.customView`;
  const preference = { pageSize: 25, sortDesc: false };
  const load = vi.fn(async (_limit: number, _desc: boolean) => undefined);
  let finish!: (value: typeof preference) => void;
  const defaults = vi.spyOn(lists, "readListDefaults");
  const original = sessionStorage.getItem(key);
  try {
    sessionStorage.removeItem(key);
    defaults.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = prefetchListFirstPage(scope, () => true, false, load);
    await waitFor(() => expect(load).toHaveBeenCalledWith(10, true));
    finish(preference);
    await first;
    expect(load).toHaveBeenLastCalledWith(25, false);
    load.mockClear();
    defaults.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const next = prefetchListFirstPage(scope, () => true, false, load);
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(load).not.toHaveBeenCalled();
    finish(preference);
    await next;
    expect(load).toHaveBeenCalledWith(25, false);
  } finally {
    defaults.mockRestore();
    if (original === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, original);
  }
}

it("分期首屏配置较慢时并行读取默认页，已知个人配置后只按实际偏好读取", async () => {
  await checkDefaultPagePrefetch("INSTALLMENT");
});

it("库存首屏配置较慢时并行读取默认页，已知个人配置后只按实际偏好读取", async () => {
  await checkDefaultPagePrefetch("INVENTORY");
});
