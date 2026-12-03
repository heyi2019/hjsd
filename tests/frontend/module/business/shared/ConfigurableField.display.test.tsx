/** ConfigurableField 测试：
 *  - resolveRules 必填以配置为最终口径（纯函数）；
 *  - CustomFormField 按类型渲染并把值归集到 form_extra.<field_key>；
 *  - CfgItem 在 FieldConfigContext 驱动下：停用字段不渲染、启用字段读配置标签。
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { useState } from "react";
import { Form, Input, Radio } from "antd";
import type { OrderFormField } from "@/shared/api/types/forms";
import { Select } from "@/shared/ui";
import { renderLight } from "@fixtures/render";
import { splitFormExtra } from "@/business/shared/order-create/create/submit-helpers";
import { CfgItem, CfgNestedItem, injectOptionsIfMissing } from "@/shared/forms/configurable-field/items";
import { CustomFieldSection, CustomFieldSections, CustomFieldSectionsProvider, CustomFormField, resolveOptionItems } from "@/shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, SectionLabelsContext, sectionLabel, type FieldConfigMap } from "@/shared/forms/configurable-field/context";
import { fieldLabel, isConditionActive, useConditionFieldValue, resolveRules } from "@/shared/forms/configurable-field/rules";
import { buildFormExtraDisplay } from "@/shared/forms/configurable-field/display";


const makeField = (over: Partial<OrderFormField> = {}): OrderFormField => ({
  id: 1,
  order_type_code: "HS",
  field_key: "k",
  label: "字段",
  field_type: "TEXT",
  options: null,
  required: false,
  is_active: true,
  sort_order: 0,
  locked: false,
  is_custom: true,
  note: null,
  ...over,
});

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
});

describe("buildFormExtraDisplay：历史扩展字段值统一展开（含删除/停用兜底）", () => {
  const defs: Array<OrderFormField> = [
    makeField({ field_key: "active_f", label: "活跃字段", is_active: true }),
    makeField({ field_key: "inactive_f", label: "停用字段", is_active: false }),
  ];

  it("有定义：label 取配置名，status 按 is_active 区分 active / inactive", () => {
    const items = buildFormExtraDisplay({ active_f: "甲", inactive_f: "乙" }, defs);
    expect(items).toEqual([
      { key: "active_f", label: "活跃字段", value: "甲", status: "active" },
      { key: "inactive_f", label: "停用字段", value: "乙", status: "inactive" },
    ]);
  });

  it("无定义（字段已删除）：label 回退裸 key，status = deleted", () => {
    const items = buildFormExtraDisplay({ deleted_f: "丙" }, defs);
    expect(items).toEqual([
      { key: "deleted_f", label: "deleted_f", value: "丙", status: "deleted" },
    ]);
  });

  it("过滤空值（null / 空串 / 空数组）；extra 为 null / undefined 返回 []", () => {
    const items = buildFormExtraDisplay(
      { empty1: null, empty2: "", empty3: [], keep: "x" },
      defs,
    );
    expect(items).toEqual([
      { key: "keep", label: "keep", value: "x", status: "deleted" },
    ]);
    expect(buildFormExtraDisplay(undefined, defs)).toEqual([]);
    expect(buildFormExtraDisplay(null, defs)).toEqual([]);
  });
});

describe("sectionLabel / SectionLabelsContext：板块标题跟随后端配置", () => {
  function TitleProbe(props: { sectionKey: string; fallback: string }) {
    return <span data-testid="title">{sectionLabel(props.sectionKey, props.fallback)}</span>;
  }

  it("无覆盖时回退硬编码 fallback", () => {
    renderLight(<TitleProbe sectionKey="FINANCE" fallback="资金明细" />);
    expect(screen.getByTestId("title")).toHaveTextContent("资金明细");
  });

  it("设置面板改板块名后，建单通过 SectionLabelsContext 同步显示新名", () => {
    // 复刻 CreateBusinessModal：把后端返回的覆盖映射注入 SectionLabelsContext
    renderLight(
      <SectionLabelsContext.Provider value={{ FINANCE: "资金明细改名" }}>
        <TitleProbe sectionKey="FINANCE" fallback="资金明细" />
      </SectionLabelsContext.Provider>,
    );
    expect(screen.getByTestId("title")).toHaveTextContent("资金明细改名");
  });

  it("未覆盖的板块仍显示 fallback，已覆盖的显示新名（混合场景）", () => {
    renderLight(
      <SectionLabelsContext.Provider value={{ PARTICIPANT: "供货方信息改名" }}>
        <TitleProbe sectionKey="PARTICIPANT" fallback="供货方信息" />
        <TitleProbe sectionKey="FINANCE" fallback="资金明细" />
      </SectionLabelsContext.Provider>,
    );
    const probes = screen.getAllByTestId("title");
    expect(probes[0]).toHaveTextContent("供货方信息改名");
    expect(probes[1]).toHaveTextContent("资金明细");
  });
});
