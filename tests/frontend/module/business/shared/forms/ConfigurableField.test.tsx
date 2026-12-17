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
import { renderLight } from "@fixtures/shared/render";
import { splitFormExtra } from "@/business/shared/order-create/create/submit-helpers";
import { CfgItem, CfgNestedItem, injectOptionsIfMissing } from "@/shared/forms/configurable-field/items";
import { DeviceLayoutContext } from "@/shared/forms/configurable-field/deviceLayout";
import { CustomFieldSection, CustomFieldSections, CustomFieldSectionsProvider, CustomFormField } from "@/shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, type FieldConfigMap } from "@/shared/forms/configurable-field/context";
import { fieldLabel, useConditionFieldValue } from "@/shared/forms/configurable-field/rules";

it("嵌套表单的必填字段标签显示星号", () => {
  renderLight(
    <Form>
      <CfgNestedItem name="required_field" label="必填字段" rules={[{ required: true }]}>
        <Input />
      </CfgNestedItem>
    </Form>,
  );
  expect(screen.getByText("*", { selector: ".form-field__required-mark" })).toBeInTheDocument();
});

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

it("切换条件依赖后，即使新值等于旧字段值也能更新", async () => {
  function Probe() {
    const [field, setField] = useState("first");
    const value = useConditionFieldValue(field);
    return <><button type="button" onClick={() => setField("second")}>切换依赖</button><span>{`当前:${value}`}</span></>;
  }
  renderLight(<Form initialValues={{ first: "1", second: "2" }}>
    <Form.Item name="first"><Input /></Form.Item>
    <Form.Item name="second"><Input aria-label="第二字段" /></Form.Item>
    <Probe />
  </Form>);
  expect(await screen.findByText("当前:1")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "切换依赖" }));
  expect(screen.getByText("当前:2")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("第二字段"), { target: { value: "1" } });
  expect(await screen.findByText("当前:1")).toBeInTheDocument();
});

it("设置字段状态时不误报循环引用", async () => {
  const consoleError = vi.spyOn(console, "error");
  function Probe() {
    const [form] = Form.useForm();
    return <Form form={form}>
      <Form.Item name="note" label="说明" rules={[{ required: true, message: "请填写说明" }]}><Input /></Form.Item>
      <button type="button" onClick={() => form.setFieldsValue({ note: "初值" })}>初始化</button>
      <button type="button" onClick={() => form.setFields([{ name: "note", value: "已填写", errors: [], warnings: [] }])}>设置值</button>
    </Form>;
  }
  renderLight(<Probe />);
  await ui.click(screen.getByRole("button", { name: "初始化" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "设置值" })); });
  expect(screen.getByLabelText("说明")).toHaveValue("已填写");
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("There may be circular references");
  consoleError.mockRestore();
});

it.each([
  ["普通字段", "必填"], ["嵌套字段", "必填"], ["自定义字段", "必填"],
  ["普通字段", "条件必填"], ["嵌套字段", "条件必填"], ["自定义字段", "条件必填"],
])("%s 的配置%s文本不能仅输入空白", async (kind, mode) => {
  const def = makeField({ field_key: "detail", label: "说明", field_type: "TEXT", required: mode === "必填",
    required_when: mode === "条件必填" ? { field: "trigger", op: "filled" } : null });
  const onFinish = vi.fn();
  renderLight(
    <FieldConfigContext.Provider value={{ detail: def }}>
      <Form onFinish={onFinish} initialValues={{ trigger: "已填写" }}>
        <Form.Item name="trigger" hidden><Input /></Form.Item>
        {kind === "普通字段" ? <CfgItem name="detail" label="说明"><Input placeholder="填写说明" /></CfgItem>
          : kind === "嵌套字段" ? <CfgNestedItem name="detail" label="说明"><Input placeholder="填写说明" /></CfgNestedItem>
            : <CustomFormField def={def} />}
        <button type="submit">提交</button>
      </Form>
    </FieldConfigContext.Provider>,
  );
  const input = kind === "自定义字段" ? screen.getByLabelText("说明") : screen.getByPlaceholderText("填写说明");
  await ui.type(input, "   ");
  await ui.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(onFinish).not.toHaveBeenCalled());
  expect(input).toHaveAttribute("aria-invalid", "true");
});

it.each(["普通字段", "嵌套字段"])("%s 按条件必填状态更新可选提示", async (kind) => {
  const def = makeField({ field_key: "detail", label: "说明", required_when: { field: "trigger", op: "filled" } });
  renderLight(<FieldConfigContext.Provider value={{ detail: def }}><Form>
    <Form.Item name="trigger" label="触发"><Input /></Form.Item>
    {kind === "普通字段" ? <CfgItem name="detail" label="说明"><Input aria-label="说明输入" placeholder="可选填" /></CfgItem>
      : <CfgNestedItem name="detail" label="说明"><Input aria-label="说明输入" placeholder="可选填" /></CfgNestedItem>}
  </Form></FieldConfigContext.Provider>);
  const input = screen.getByLabelText("说明输入");
  expect(input).toHaveAttribute("placeholder", "可选填");
  await ui.type(screen.getByLabelText("触发"), "是");
  await waitFor(() => expect(input).not.toHaveAttribute("placeholder", "可选填"));
  await ui.clear(screen.getByLabelText("触发"));
  await waitFor(() => expect(input).toHaveAttribute("placeholder", "可选填"));
});

it("选填文本仍可留空白", async () => {
  const def = makeField({ field_key: "detail", label: "说明", field_type: "TEXT", required: false });
  const onFinish = vi.fn();
  renderLight(<FieldConfigContext.Provider value={{ detail: def }}><Form onFinish={onFinish}>
    <CfgItem name="detail" label="说明"><Input /></CfgItem>
    <button type="submit">提交</button>
  </Form></FieldConfigContext.Provider>);
  await ui.type(screen.getByLabelText("说明"), "   ");
  await ui.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(onFinish).toHaveBeenCalledOnce());
});

describe("CustomFormField", () => {
  it("客户编辑可通过悬停查看完整文本，并随输入更新", async () => {
    const def = makeField({ field_key: "referrer", label: "转介绍人" });
    renderLight(<Form initialValues={{ referrer: "较长的转介绍人名称" }}>
      <CustomFormField def={def} flat showValueTitle />
    </Form>);
    const input = screen.getByLabelText("转介绍人");
    expect(input).toHaveAttribute("title", "较长的转介绍人名称");
    await ui.clear(input);
    await ui.type(input, "新的名称");
    expect(input).toHaveAttribute("title", "新的名称");
  });
  it.each(["custom-to-custom", "core-to-custom", "custom-to-core"])("条件必填可监听%s字段并阻止缺值提交", async (sourceKind) => {
    const source = makeField({ field_key: "source", label: "来源" });
    const note = makeField({ field_key: "details", label: "补充说明", required_when: { field: "source", op: "filled" } });
    const submit = vi.fn();
    const Harness = () => {
      const [form] = Form.useForm();
      return <Form form={form} onFinish={submit}>
        {sourceKind === "core-to-custom" ? <Form.Item name="source" label="来源"><Input /></Form.Item> : <CustomFormField def={source} />}
        {sourceKind === "custom-to-core" ? <CfgItem name="details" label="补充说明" cfg={{ details: note }}><Input /></CfgItem> : <CustomFormField def={note} />}
        <button type="submit">提交</button>
      </Form>;
    };
    renderLight(<Harness />);
    await ui.type(screen.getByLabelText("来源"), "已填写");
    await ui.click(screen.getByRole("button", { name: "提交" }));
    expect(await screen.findByText("补充说明必填")).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    await ui.type(screen.getByLabelText("补充说明"), "说明");
    await ui.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });

  it("切换端别独立排列补充字段并保留输入和通用配置", async () => {
    const config = {
      first: makeField({ id: 31, field_key: "first", label: "首项", section: "EXTRA", is_custom: true }),
      next: makeField({ id: 32, field_key: "next", label: "次项", section: "EXTRA", is_custom: true }),
    };
    const original = { EXTRA: { columns: 3, collapsed: false } };
    const form = (mobile: boolean) => <Form><FieldConfigContext.Provider value={config}>
      <DeviceLayoutContext.Provider value={mobile ? { device: "h5", columns: 1,
        sections: { EXTRA: { field_order: [32, 31], collapsed: true } } } : undefined}>
        <CustomFieldSectionsProvider layouts={original}><CustomFieldSection /></CustomFieldSectionsProvider>
      </DeviceLayoutContext.Provider>
    </FieldConfigContext.Provider></Form>;
    const { rerender } = renderLight(form(false));
    const first = () => screen.getByLabelText("首项");
    await ui.type(first(), "保留");
    rerender(form(true));
    expect(first().closest("section")).toHaveAttribute("data-columns", "1");
    expect(first().closest("section")).toHaveAttribute("data-collapsed", "true");
    expect(first().compareDocumentPosition(screen.getByLabelText("次项")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    rerender(form(false));
    expect(first()).toHaveValue("保留");
    expect(first().closest("section")).not.toHaveAttribute("data-collapsed");
    expect(first().closest("section")).toHaveAttribute("data-columns", "3");
  });

  it("建单板块按顺位移动且不重复，折叠的必填项出错自动展开", async () => {
    const config = {
      first: makeField({ id: 71, field_key: "first", label: "首项", section: "EXTRA", is_custom: true, required: true, input_rules: { column_span: 2 } }),
      last: makeField({ id: 72, field_key: "last", label: "末项", section: "FINANCE", is_custom: true }),
    };
    const layouts = { FINANCE: { columns: 2, position: 2, collapsed: false }, EXTRA: { columns: 3, position: 1, collapsed: true } };
    renderLight(<Form><FieldConfigContext.Provider value={config}><CustomFieldSectionsProvider layouts={layouts}>
      <CustomFieldSection section="FINANCE" /><CustomFieldSection section="EXTRA" />
      <CustomFieldSections excludeSections={["FINANCE", "EXTRA"]} />
      <button type="submit">提交</button>
    </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>);
    const first = screen.getByLabelText("首项");
    expect(first.compareDocumentPosition(screen.getByLabelText("末项")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(first.closest(".ant-form-item")).toHaveClass("custom-field-span-2");
    const section = first.closest("section");
    expect(section).toHaveAttribute("data-columns", "3");
    expect(section).toHaveAttribute("data-collapsed", "true");
    await ui.click(screen.getByText("提交"));
    await waitFor(() => expect(section).not.toHaveAttribute("data-collapsed"));
    expect(screen.getByText("首项必填")).toBeInTheDocument();
  });

  it("建单组合条件控制带入文本，手动清空后不再同步", async () => {
    const source = makeField({ field_key: "origin", label: "来源文本", field_type: "TEXT", is_custom: true });
    const target = makeField({ field_key: "memo", label: "带入文本", field_type: "TEXT", is_custom: true, required: false,
      input_rules: { copy_from: "origin", max_length: 2 },
      required_when: { field: "origin", op: "filled", join: "all", second: { field: "switcher", op: "filled" }, hide_when_unmet: true } });
    const config = { origin: source, memo: target };
    renderLight(<Form><FieldConfigContext.Provider value={config}><CustomFieldSectionsProvider>
      <Form.Item name="switcher" label="开关"><Input /></Form.Item>
      <CustomFormField def={source} /><CustomFormField def={target} />
      <button type="submit">保存</button>
    </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>);
    const origin = screen.getByLabelText("来源文本");
    await ui.type(origin, "甲");
    expect(screen.queryByLabelText("带入文本")).toBeNull();
    await ui.type(screen.getByLabelText("开关"), "启用");
    const memo = await screen.findByLabelText("带入文本");
    await waitFor(() => expect(memo).toHaveValue("甲"));
    await ui.type(origin, "乙丙");
    expect(memo).toHaveValue("甲乙丙");
    await ui.click(screen.getByText("保存"));
    expect(await screen.findByText("带入文本最多填写 2 个字符")).toBeInTheDocument();
    const toggle = screen.getByLabelText("开关");
    await ui.clear(toggle);
    await ui.clear(origin);
    await ui.type(origin, "丁");
    await ui.type(toggle, "开");
    const restored = await screen.findByLabelText("带入文本");
    await waitFor(() => expect(restored).toHaveValue("丁"));
    await ui.clear(restored);
    await ui.clear(toggle);
    await ui.type(origin, "戊");
    await ui.type(toggle, "开");
    expect(await screen.findByLabelText("带入文本")).toHaveValue("");
    const values = { form_extra: { origin: "甲", memo: "备注" } };
    expect(splitFormExtra(values, config).orderFormExtra).not.toHaveProperty("memo");
    target.required_when!.join = "any";
    expect(splitFormExtra(values, config).orderFormExtra.memo).toBe("备注");
  });

  it("建单数字条件只读时不提交，启用后显示提示并校验上下限", async () => {
    const score = makeField({ field_key: "score", label: "评分", field_type: "NUMBER", is_custom: true, required: false,
      input_rules: { hint: "请打分", minimum: 0, maximum: 10 },
      required_when: { field: "source", op: "filled", readonly_when_unmet: true } });
    const submit = vi.fn();
    renderLight(<Form onFinish={submit}><FieldConfigContext.Provider value={{ score }}><CustomFieldSectionsProvider>
      <Form.Item name="source" label="来源"><Input /></Form.Item>
      <CustomFormField def={score} />
      <button type="submit">保存</button>
    </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>);
    const input = screen.getByLabelText("评分");
    expect(input).toBeDisabled();
    await ui.type(screen.getByLabelText("来源"), "其他");
    expect(input).toBeEnabled();
    expect(screen.getByText("请打分")).toBeInTheDocument();
    await ui.type(input, "11");
    await ui.click(screen.getByText("保存"));
    expect(await screen.findByText("评分不能大于 10")).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    await ui.clear(screen.getByLabelText("来源"));
    await ui.click(screen.getByText("保存"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(splitFormExtra(submit.mock.calls[0][0], { score }).orderFormExtra).not.toHaveProperty("score");
  });

  it("建单条件隐藏字段切换后不提交账号和订单残留值", async () => {
    const details = makeField({ field_key: "details", label: "补充说明", is_custom: true, required: false,
      required_when: { field: "source", op: "filled", hide_when_unmet: true } });
    const config = { details, account_note: { ...details, field_key: "account_note", section: "ACCOUNT_PRODUCT" } };
    renderLight(<Form><FieldConfigContext.Provider value={config}><CustomFieldSectionsProvider>
      <Form.Item name="source" label="来源"><Input /></Form.Item>
      <CustomFormField def={details} />
    </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>);
    expect(screen.queryByLabelText("补充说明")).toBeNull();
    await ui.type(screen.getByLabelText("来源"), "其他");
    await ui.type(await screen.findByLabelText("补充说明"), "旧值");
    await ui.clear(screen.getByLabelText("来源"));
    expect(screen.queryByLabelText("补充说明")).toBeNull();
    const form_extra = { details: "旧值", account_note: "默认值" };
    expect(splitFormExtra({ form_extra }, config)).toMatchObject({ accountExtraValues: {}, orderFormExtra: {} });
    expect(splitFormExtra({ form_extra }, config).orderFormExtra).not.toHaveProperty("details");
    expect(splitFormExtra({ form_extra }, config).accountExtraValues).not.toHaveProperty("account_note");
    expect(splitFormExtra({ source: "其他", form_extra }, config).orderFormExtra.details).toBe("旧值");
  });

  it("TEXT 字段值归集到 form_extra.<field_key>", async () => {
    const def = makeField({ field_key: "vip_tag", label: "VIP标签", field_type: "TEXT", required: false });
    let captured: Record<string, unknown> | null = null;
    const Harness = () => {
      const [form] = Form.useForm();
      return (
        <Form
          form={form}
          onFinish={(v) => {
            captured = v;
          }}
        >
          <CustomFormField def={def} />
          <button type="submit">提交</button>
        </Form>
      );
    };
    renderLight(<Harness />);
    await ui.type(screen.getByLabelText("VIP标签"), "黄金");
    await ui.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(captured).not.toBeNull());
    expect((captured as unknown as { form_extra: Record<string, unknown> }).form_extra.vip_tag).toBe("黄金");
  });

  it("必填自定义字段未填时抛校验", async () => {
    const def = makeField({ field_key: "must", label: "必填项", field_type: "TEXT", required: true });
    const Harness = () => {
      const [form] = Form.useForm();
      return (
        <Form form={form} onFinish={() => undefined}>
          <CustomFormField def={def} />
          <button type="submit">提交</button>
        </Form>
      );
    };
    renderLight(<Harness />);
    await ui.click(screen.getByRole("button", { name: "提交" }));
    expect(await screen.findByText("必填项必填")).toBeInTheDocument();
  });

  it("DATE 字段提交本地日期字符串而不是 dayjs 对象", async () => {
    const def = makeField({ field_key: "deadline", label: "截止日期", field_type: "DATE" });
    let captured: Record<string, unknown> | null = null;
    const Harness = () => {
      const [form] = Form.useForm();
      return (
        <Form form={form} onFinish={(values) => { captured = values; }}>
          <CustomFormField def={def} />
          <button type="submit">提交日期</button>
        </Form>
      );
    };
    renderLight(<Harness />);
    const input = screen.getByLabelText("截止日期");
    await ui.type(input, "2026-11-16{enter}");
    await ui.click(screen.getByRole("button", { name: "提交日期" }));
    await waitFor(() => expect(captured).not.toBeNull());
    const submitted = captured as unknown as { form_extra: Record<string, unknown> };
    expect(submitted.form_extra.deadline).toBe("2026-11-16");
  });

  it("清空可选自定义字段不会提交 null", async () => {
    const def = makeField({ field_key: "optional_number", label: "可选数字", field_type: "NUMBER" });
    let captured: Record<string, unknown> | null = null;
    const Harness = () => {
      const [form] = Form.useForm();
      return (
        <Form form={form} initialValues={{ form_extra: { optional_number: null } }} onFinish={(values) => { captured = values; }}>
          <CustomFormField def={def} />
          <button type="submit">提交空值</button>
        </Form>
      );
    };
    renderLight(<Harness />);
    await ui.click(screen.getByRole("button", { name: "提交空值" }));
    await waitFor(() => expect(captured).not.toBeNull());
    const cleaned = splitFormExtra(captured ?? {}, { optional_number: def });
    expect(cleaned.orderFormExtra.optional_number).toBeUndefined();
  });

  it("SELECT 字段渲染选项控件", () => {
    const def = makeField({
      field_key: "src",
      label: "来源",
      field_type: "SELECT",
      options: [{ value: "微信", label: "微信" }, { value: "支付宝", label: "支付宝" }],
    });
    renderLight(
      <Form>
        <CustomFormField def={def} />
      </Form>,
    );
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("BOOLEAN 字段渲染开关控件", () => {
    const def = makeField({ field_key: "flag", label: "标记", field_type: "BOOLEAN" });
    renderLight(
      <Form>
        <CustomFormField def={def} />
      </Form>,
    );
    expect(screen.getByRole("switch")).toBeInTheDocument();
  });
});

it("运营板块自定义字段显示运营信息分组", () => {
  const def = makeField({ field_key: "consignment_note", label: "寄售运营备注", section: "OPERATION" });
  renderLight(
    <Form>
      <FieldConfigContext.Provider value={{ [def.field_key]: def }}>
        <CustomFieldSection section="OPERATION" testIdSuffix="operation" />
      </FieldConfigContext.Provider>
    </Form>,
  );
  expect(screen.getByText("运营信息")).toBeInTheDocument();
  expect(screen.getByLabelText("寄售运营备注")).toBeInTheDocument();
});

it("多个自定义板块只扫描一次配置，保持分组与字段排序", () => {
  let reads = 0;
  const sections = ["ACCOUNT_PRODUCT", "BUSINESS", "DELIVER", "OPERATION", "FINANCE", "PARTICIPANT", "EXTRA"] as const;
  const fields = sections.flatMap((section, index) => [2, 1].map((sequence) => {
    const field = makeField({ id: index * 2 + sequence, field_key: `field_${index}_${sequence}`, label: `字段${index}-${sequence}`, section, sort_order: sequence });
    return { ...field, get is_custom() { reads += 1; return true; } };
  }));
  const config = Object.fromEntries(fields.map((field) => [field.field_key, field]));
  renderLight(<Form><FieldConfigContext.Provider value={config}><CustomFieldSections excludeSections={["PARTICIPANT"]} testIdSuffix="batch" /></FieldConfigContext.Provider></Form>);
  const first = screen.getByLabelText("字段0-1");
  const second = screen.getByLabelText("字段0-2");
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByLabelText("字段5-1")).toBeNull();
  expect(reads).toBeLessThanOrEqual(fields.length * 2);
});

it("独立字段板块共享配置分组，并在原配置对象更新后重新渲染", () => {
  let reads = 0;
  const sections = ["ACCOUNT_PRODUCT", "BUSINESS", "DELIVER", "OPERATION", "FINANCE", "PARTICIPANT", "EXTRA"] as const;
  const fields = sections.map((section, index) => ({
    ...makeField({ id: index + 1, field_key: `field_${index}`, label: `字段${index}`, section }),
    get is_custom() { reads += 1; return true; },
  }));
  const config: FieldConfigMap = Object.fromEntries(fields.map((field) => [field.field_key, field]));
  // 真实配置更新走 setLoaded({ config: map }) 产生新引用；用新对象替换而非原地 mutate，贴合生产数据流。
  const view = (current: FieldConfigMap = config) => <Form><FieldConfigContext.Provider value={current}><CustomFieldSectionsProvider>
    {sections.map((section) => <CustomFieldSection key={section} section={section} />)}
    <CustomFieldSections excludeSections={[...sections]} />
  </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>;
  const { rerender } = renderLight(view());
  expect(screen.getByLabelText("字段0")).toBeInTheDocument();
  expect(screen.getByLabelText("字段6")).toBeInTheDocument();
  expect(reads).toBeLessThanOrEqual(fields.length * 2);
  rerender(view({ ...config, field_0: { ...config.field_0, label: "更新字段", section: "BUSINESS" } }));
  expect(screen.queryByLabelText("字段0")).toBeNull();
  expect(screen.getByLabelText("更新字段")).toBeInTheDocument();
});

it("内层字段配置覆盖外层分组缓存", () => {
  const outer = makeField({ id: 1, field_key: "outer", label: "外层字段", section: "BUSINESS" });
  const inner = makeField({ id: 2, field_key: "inner", label: "内层字段", section: "BUSINESS" });
  const extra = makeField({ id: 3, field_key: "extra", label: "内层运营字段", section: "OPERATION" });
  renderLight(<Form><FieldConfigContext.Provider value={{ outer }}><CustomFieldSectionsProvider>
    <CustomFieldSection section="BUSINESS" />
    <FieldConfigContext.Provider value={{ inner, extra }}><CustomFieldSection section="BUSINESS" /><CustomFieldSections excludeSections={["BUSINESS"]} /></FieldConfigContext.Provider>
  </CustomFieldSectionsProvider></FieldConfigContext.Provider></Form>);
  expect(screen.getByLabelText("外层字段")).toBeInTheDocument();
  expect(screen.getByLabelText("内层字段")).toBeInTheDocument();
  expect(screen.getByLabelText("内层运营字段")).toBeInTheDocument();
});

it("自定义板块随配置变化更新", () => {
  const field = makeField({ id: 31, field_key: "remark", label: "旧标签", section: "BUSINESS" });
  const { rerender } = renderLight(<Form><FieldConfigContext.Provider value={{ remark: field }}><CustomFieldSections /></FieldConfigContext.Provider></Form>);
  expect(screen.getByLabelText("旧标签")).toBeInTheDocument();
  rerender(<Form><FieldConfigContext.Provider value={{ remark: { ...field, label: "新标签", section: "OPERATION" } }}><CustomFieldSections /></FieldConfigContext.Provider></Form>);
  expect(screen.queryByLabelText("旧标签")).toBeNull();
  expect(screen.getByLabelText("新标签")).toBeInTheDocument();
  expect(screen.getByText("运营信息")).toBeInTheDocument();
});

it("自定义字段配置异步出现时不改变 hooks 顺序", () => {
  const def = makeField({ field_key: "operation_note", label: "运营备注", section: "OPERATION" });
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { rerender } = renderLight(
    <FieldConfigContext.Provider value={{}}>
      <CustomFieldSection section="OPERATION" testIdSuffix="async" />
    </FieldConfigContext.Provider>,
  );

  rerender(
    <FieldConfigContext.Provider value={{ [def.field_key]: def }}>
      <CustomFieldSection section="OPERATION" testIdSuffix="async" />
    </FieldConfigContext.Provider>,
  );

  expect(screen.getByLabelText("运营备注")).toBeInTheDocument();
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("change in the order of Hooks");
  consoleError.mockRestore();
});

describe("CfgItem 配置门控", () => {
  it("字段停用(is_active=false)时不渲染", () => {
    const cfg: FieldConfigMap = {
      game_account: makeField({ field_key: "game_account", label: "游戏账号", is_active: false }),
    };
    renderLight(
      <Form>
        <FieldConfigContext.Provider value={cfg}>
          <CfgItem name="game_account" label="游戏账号" rules={[]}>
            <Input />
          </CfgItem>
        </FieldConfigContext.Provider>
      </Form>,
    );
    expect(screen.queryByText("游戏账号")).not.toBeInTheDocument();
  });

  it("字段启用时渲染并读取配置标签", () => {
    const cfg: FieldConfigMap = {
      game_account: makeField({ field_key: "game_account", label: "账号(配置)", is_active: true }),
    };
    renderLight(
      <Form>
        <FieldConfigContext.Provider value={cfg}>
          <CfgItem name="game_account" label="游戏账号" rules={[]}>
            <Input />
          </CfgItem>
        </FieldConfigContext.Provider>
      </Form>,
    );
    expect(screen.getByText("账号(配置)")).toBeInTheDocument();
  });
});

describe("injectOptionsIfMissing：未传 options 时从配置注入", () => {
  const def = makeField({
    field_key: "src",
    field_type: "SELECT",
    options: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
  });

  // injectOptionsIfMissing 用 Children.map 包裹，返回可能是数组（注入时）或单元素（提前返回原 children 时）。
  const firstProps = (out: unknown) => {
    const el = (Array.isArray(out) ? out[0] : out) as ReactElement;
    return (el.props as { options?: unknown }).options;
  };

  it("Select 未传 options 时注入配置选项", () => {
    expect(firstProps(injectOptionsIfMissing(<Select />, def))).toEqual([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ]);
  });

  it("Radio.Group 未传 options 时注入配置选项", () => {
    expect(firstProps(injectOptionsIfMissing(<Radio.Group />, def))).toEqual([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ]);
  });

  it("Select 已显式传 options 时不覆盖（动态数据源）", () => {
    const explicit = [{ value: "x", label: "X" }];
    expect(firstProps(injectOptionsIfMissing(<Select options={explicit} />, def))).toEqual(explicit);
  });

  it("配置无 options 时不注入", () => {
    expect(firstProps(injectOptionsIfMissing(<Select />, makeField({ field_key: "x" })))).toBeUndefined();
  });
});

describe("CfgItem 条件必填：依赖值变化实时生效", () => {
  const cfg: FieldConfigMap = {
    customer_source: makeField({ field_key: "customer_source", label: "客户来源" }),
    customer_source_other: makeField({
      field_key: "customer_source_other",
      label: "其他来源",
      required: false,
      required_when: { field: "customer_source", op: "eq", values: ["其他"] },
    }),
  };

  const Harness = () => {
    const [form] = Form.useForm();
    return (
      <Form form={form}>
        <CfgItem name="customer_source" label="客户来源">
          <Select
            options={[
              { value: "微信", label: "微信" },
              { value: "其他", label: "其他" },
            ]}
          />
        </CfgItem>
        <CfgItem name="customer_source_other" label="其他来源" rules={[{ required: true, message: "请输入客户来源" }]}>
          <Input aria-label="其他来源输入" />
        </CfgItem>
        <button type="button" onClick={() => form.setFieldsValue({ customer_source: "其他" })}>
          选其他
        </button>
        <button type="button" onClick={() => form.submit()}>
          提交
        </button>
      </Form>
    );
  };

  it("依赖字段变为触发值后，条件字段转为必填并拦截提交", async () => {
    renderLight(
      <FieldConfigContext.Provider value={cfg}>
        <Harness />
      </FieldConfigContext.Provider>,
    );
    // 初始未命中：无必填星号（label 不带 required 标记）
    expect(screen.queryByText("请输入客户来源")).toBeNull();

    await ui.click(screen.getByRole("button", { name: "选其他" }));
    await ui.click(screen.getByRole("button", { name: "提交" }));

    expect(await screen.findByText("其他来源必填")).toBeInTheDocument();
  });
});

describe("fieldLabel / 条件依赖标签 随配置改名更新（引用处同步）", () => {
  it("配置标签变更后 fieldLabel 立即返回新名", () => {
    const cfg: FieldConfigMap = { buyer: makeField({ field_key: "buyer", label: "买家" }) };
    expect(fieldLabel(cfg, "buyer", "买家")).toBe("买家");
    // 设置页改名后前端重新拉取配置（同 field_key、新 label）
    const updated: FieldConfigMap = { buyer: makeField({ field_key: "buyer", label: "购买方" }) };
    expect(fieldLabel(updated, "buyer", "买家")).toBe("购买方");
  });

  it("条件必填的展示依赖标签，随被引用字段改名而更新（复刻面板行188 解析）", () => {
    // 引用方按 field_key 解析被引用方的 label（并非写死原 label）
    const cfg: FieldConfigMap = {
      buyer: makeField({ field_key: "buyer", label: "买家" }),
      buyer_note: makeField({
        field_key: "buyer_note",
        label: "买家备注",
        required_when: { field: "buyer", op: "filled" },
      }),
    };
    const resolveDependentLabel = (c: FieldConfigMap, key: string) => {
      const dep = c[key].required_when;
      return dep ? c[dep.field]?.label : undefined;
    };
    expect(resolveDependentLabel(cfg, "buyer_note")).toBe("买家");
    // 被引用字段改名后，引用处展示新名
    const updated: FieldConfigMap = {
      ...cfg,
      buyer: makeField({ field_key: "buyer", label: "购买方" }),
    };
    expect(resolveDependentLabel(updated, "buyer_note")).toBe("购买方");
  });
});

it.each(["普通字段", "嵌套字段", "自定义字段"])("%s 切换必填条件保留草稿及焦点，切换记录清空", async kind => {
  const view = (record: string, conditional: boolean) => {
    const def = makeField({ field_key: "detail", label: "说明", required: !conditional,
      required_when: conditional ? { field: "trigger", op: "filled" } : null });
    return <FieldConfigContext.Provider value={{ detail: def }}>
      <Form key={record} preserve={false} initialValues={{ trigger: "已填写" }}>
        <Form.Item name="trigger" hidden><Input /></Form.Item>
        {kind === "普通字段" ? <CfgItem name="detail" label="说明"><Input placeholder="填写说明" /></CfgItem>
          : kind === "嵌套字段" ? <CfgNestedItem name="detail" label="说明"><Input placeholder="填写说明" /></CfgNestedItem>
            : <CustomFormField def={def} />}
      </Form>
    </FieldConfigContext.Provider>;
  };
  const getInput = () => kind === "自定义字段" ? screen.getByLabelText("说明") : screen.getByPlaceholderText("填写说明");
  const { rerender } = renderLight(view("A", false));
  const input = getInput();
  await ui.type(input, "草稿");
  for (const conditional of [true, false]) {
    rerender(view("A", conditional));
    expect(getInput()).toBe(input);
    expect(input).toHaveFocus();
    expect(input).toHaveValue("草稿");
  }
  rerender(view("B", true));
  expect(getInput()).toHaveValue("");
});
