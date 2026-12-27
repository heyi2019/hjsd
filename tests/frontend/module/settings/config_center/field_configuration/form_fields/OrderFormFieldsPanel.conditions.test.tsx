/** OrderFormFieldsPanel 交互测试：挂载拉取、新增、行内必填开关、停用、删除、预置字段禁用。 */
import { buildFieldChoices } from "@/settings/config_center/field_configuration/form_fields/fieldChoices";
import { createConditionIndex } from "@/settings/config_center/field_configuration/form_fields/conditionIndex";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "@/shared/api/types/forms";
import { optionSet } from "@fixtures/shared/api/api-responses";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { renderLight } from "@fixtures/shared/render";
import { OrderFormFieldsPanel } from "@/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel";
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

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));

type Field = OrderFormField;

const makeField = (over: Partial<Field> = {}): Field => ({
  id: 1,
  order_type_code: "HS",
  field_key: "k",
  revision: "field-revision",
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
  localStorage.clear();
  vi.clearAllMocks();
  clearOptionSetsCache();
  seedOptionSets();
  vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
  vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
  vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).scopes = vi.fn().mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({});
  vi.mocked(orderFormFieldsApi).saveSectionLabels.mockImplementation(async ({ labels }) => labels);
  vi.mocked(gameTypesApi.list).mockResolvedValue([]);
  vi.mocked(optionSetsApi).get = vi.fn().mockResolvedValue(optionSet() as never);
});

describe("OrderFormFieldsPanel 条件必填", () => {
  it("列表展示条件必填描述", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 70, field_key: "customer_source", label: "客户来源", field_type: "SELECT", options: [{ value: "其他", label: "其他" }, { value: "微信", label: "微信" }] }),
      makeField({
        id: 71,
        field_key: "customer_source_other",
        label: "其他来源",
        required: false,
        required_when: { field: "customer_source", op: "eq", values: ["其他"] },
      }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("其他来源");
    expect(screen.getByLabelText("条件_customer_source_other")).toHaveTextContent(
      "条件必填：客户来源 等于 其他",
    );
  });

  it("凭证默认列出且无需手动添加", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ id: 94, field_key: "proof_images", label: "支付凭证", is_custom: false, section: "FINANCE", sort_order: 3060 }),
      makeField({ id: 95, field_key: "business_proof_images", label: "业务凭证", is_custom: false, section: "EXTRA" }),
    ]);
    renderLight(<OrderFormFieldsPanel initialScope="HS" />, { user: "admin" });
    expect(await screen.findByText("支付凭证")).toBeVisible();
    expect(screen.getByText("业务凭证")).toBeVisible();
    expect(screen.queryByRole("button", { name: /添加(支付|业务)凭证/ })).toBeNull();
  });

  it.each([
    ["SALEREC", "关联买家", "sale_customer_link"],
    ["SALETH", "关联买家", "sale_customer_link"],
    ["SALEDG", "关联委托方", "sale_customer_link"],
    ["INSTDELIVER", "换绑手机号", "bound_phone"],
    ["INSTDELIVER", "手机号绑定人", "bound_phone_owner"],
  ])("按业务表单添加选填预置项 %s %s", async (scope, label, key) => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<OrderFormFieldsPanel initialScope={scope} />, { user: "admin" });
    const add = await screen.findByRole("button", { name: "添加" + label });
    await waitFor(() => expect(add).toBeEnabled());
    await ui.click(add);
    expect(orderFormFieldsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      field_key: key, order_type_code: scope, required: false,
    }));
  });

  it("回显并保存双条件、自定义文本来源与字数限制", async () => {
    const condition = { field: "origin", op: "filled" as const, values: null, join: "any" as const,
      second: { field: "other", op: "filled" as const, values: null } };
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 82, field_key: "origin", label: "原文" }),
      makeField({ id: 83, field_key: "other", label: "其他" }),
      makeField({ id: 84, field_key: "memo", label: "说明", required_when: condition,
        input_rules: { copy_from: "origin", max_length: 20 } }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑说明" }));
    await ui.click(screen.getByLabelText("建单前复核", { selector: "button[role=switch]" }));
    expect(screen.getByLabelText("最多字符数")).toHaveValue("20");
    expect(screen.getByLabelText("组合方式")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /保存字段/ }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(84, expect.objectContaining({
      input_rules: { confirm_on_create: true, copy_from: "origin", max_length: 20 }, required_when: condition,
    }), "field-revision"));
  });

  it("保存建单数字提示和零下限，条件只读替换隐藏", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 80, field_key: "source", label: "来源" }),
      makeField({ id: 81, field_key: "score", label: "评分", field_type: "NUMBER",
        required_when: { field: "source", op: "filled", hide_when_unmet: true } }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑评分" }));
    await ui.type(screen.getByLabelText("输入提示"), "请打分");
    await ui.type(screen.getByLabelText("最小值"), "0");
    await ui.type(screen.getByLabelText("最大值"), "10");
    await ui.click(screen.getByLabelText("建单时条件不满足则只读（不提交）"));
    expect(screen.getByLabelText("建单时条件不满足则隐藏")).not.toBeChecked();
    await ui.click(screen.getByRole("button", { name: /保存字段/ }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(81, expect.objectContaining({
      input_rules: { hint: "请打分", minimum: 0, maximum: 10 },
      required_when: { field: "source", op: "filled", values: null, readonly_when_unmet: true },
    }), "field-revision"));
  });

  it("保存条件必填时提交 required_when 并把 required 置为 false", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 80, field_key: "customer_source", label: "客户来源", field_type: "SELECT", options: [{ value: "其他", label: "其他" }, { value: "微信", label: "微信" }] }),
      makeField({ id: 81, field_key: "other_source", label: "其他来源", required: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("其他来源");

    await ui.click(screen.getByRole("button", { name: "编辑其他来源" }));
    // 依赖字段显示名称，提交仍使用原字段键。
    const depSelect = screen.getByLabelText("条件必填·依赖字段");
    await ui.click(depSelect);
    await ui.click(await screen.findByTitle("客户来源"));
    await ui.click(screen.getByLabelText("建单时条件不满足则隐藏"));

    await ui.click(screen.getByRole("button", { name: /保存字段/ }));

    await waitFor(() => expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalled());
    const [id, payload] = vi.mocked(orderFormFieldsApi).update.mock.calls[0];
    expect(id).toBe(81);
    expect(payload.required).toBe(false);
    expect(payload.required_when).toMatchObject({ hide_when_unmet: true, field: "customer_source", op: "eq" });
  });
});

describe("OrderFormFieldsPanel 依赖防护", () => {
  it("停用被条件引用的字段失败时即时提示原因，不重载列表", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 90, field_key: "src", label: "来源字段", is_active: true, locked: false, is_custom: true }),
    ]);
    vi.mocked(orderFormFieldsApi).setActive.mockRejectedValue(
      new Error("字段「来源字段」被 1 个条件必填引用（「其他来源」），无法停用；请先解除这些字段的条件必填"),
    );
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("来源字段");
    const listCalls = vi.mocked(orderFormFieldsApi).list.mock.calls.length;

    await ui.click(screen.getByText("停用"));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));

    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith(expect.stringContaining("请先解除")),
    );
    // 操作失败不触发重新拉取
    expect(vi.mocked(orderFormFieldsApi).list.mock.calls.length).toBe(listCalls);
  });

  it("删除被条件引用的字段失败时即时提示原因", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 91, field_key: "src2", label: "来源字段2", locked: false, is_custom: true }),
    ]);
    vi.mocked(orderFormFieldsApi).remove.mockRejectedValue(
      new Error("字段「来源字段2」被 1 个条件必填引用（「其他来源2」），无法删除；请先解除这些字段的条件必填"),
    );
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("来源字段2");

    await ui.click(screen.getByText("删除"));
    await ui.click(await screen.findByRole("button", { name: /确认删除/ }));

    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith(expect.stringContaining("无法删除")),
    );
    expect(vi.mocked(orderFormFieldsApi).remove).toHaveBeenCalledWith(91, "field-revision");
  });
});

describe("OrderFormFieldsPanel 字段键格式校验", () => {
  it("字段键含大写或非法字符时前端拦截、不提交（L1723）", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("该表单暂无字段配置");

    await ui.click(screen.getByRole("button", { name: "新增自定义字段" }));
    await ui.type(screen.getByLabelText("字段键"), "TEST_FIELD");
    await ui.type(screen.getByLabelText("标签"), "测试字段");
    await ui.click(screen.getByRole("button", { name: /新增字段/ }));

    // 字段下方出现格式提示，且未发起任何创建请求
    expect(await screen.findByText("仅支持小写字母与下划线，且以小写字母开头")).toBeInTheDocument();
    expect(vi.mocked(orderFormFieldsApi).create).not.toHaveBeenCalled();
  });
});

it("主次条件共用依赖索引，保留首个名称和历史值顺序，刷新后重新解析", () => {
  const rows = [
    makeField({ field_key: "source", label: "来源" }),
    makeField({ required_when: { field: "source", op: "eq", values: ["old"],
      second: { field: "source", op: "eq", values: ["gone"] } } }),
  ];
  const resolve = vi.fn(() => ({ items: [
    { value: "a", label: "首项" }, { value: "a", label: "次项" },
    { value: "old", label: "旧项", disabled: true }, { value: "unused", label: "未使用", disabled: true },
  ] }));
  const lookup = createConditionIndex(rows, resolve);
  expect(lookup("source").label).toBe("来源");
  expect(lookup("source").options.map(item => item.value)).toEqual(["a", "a", "old", "gone"]);
  expect([...lookup("source").labels]).toEqual([["a", "首项"], ["old", "旧项"], ["gone", "gone"]]);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(createConditionIndex(rows, () => ({ items: [] }))("source").labels.get("old")).toBe("old");
});

it("自动带入只保留可用自定义文本，沿用全部依赖的重名区分并排除当前字段", () => {
  const rows = [
    makeField({ field_key: "origin", label: "备注" }),
    makeField({ field_key: "preset", label: "备注", is_custom: false }),
    makeField({ field_key: "number", field_type: "NUMBER" }),
    makeField({ field_key: "inactive", is_active: false }),
    makeField({ field_key: "hidden", required_when: { field: "origin", op: "filled", hide_when_unmet: true } }),
    makeField({ field_key: "locked", required_when: { field: "origin", op: "filled", readonly_when_unmet: true } }),
    makeField({ field_key: "target", label: "补充说明" }),
  ];
  const choices = buildFieldChoices(rows, "target", () => "补充信息");
  expect(choices.dependencyOptions.map(item => item.value)).toEqual(["origin", "preset", "number"]);
  expect(choices.copyOptions).toEqual([expect.objectContaining({ value: "origin", label: "备注（补充信息） · origin" })]);
  expect(choices.configuredKeys.size).toBe(rows.length);
  expect(buildFieldChoices(rows, "origin", () => "补充信息").copyOptions.map(item => item.value)).toEqual(["target"]);
});
