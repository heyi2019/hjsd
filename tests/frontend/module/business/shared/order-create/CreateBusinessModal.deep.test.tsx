import { screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { CreateBusinessModal } from "@/business/shared/order-create/CreateBusinessModal";
import { gameTypesApi } from "@/shared/api/misc.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { customersApi } from "@/shared/api/customers.api";
import { resolveMock, resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";

// 自动 mock：所有导出（含嵌套 ordersApi / orderTypesApi / ...）均为 vi.fn()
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

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(customersApi.options).mockResolvedValue([]);
  vi.mocked(orderTypesApi.list).mockResolvedValue([{ id: 1, code: "HS", name: "回收", is_active: true }]);
  resolveMock(vi.mocked(poolsApi.list), [{ id: 1, name: "主账户", code: "MAIN", status: "ACTIVE" }]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true,
      channel_regions: [{ value: "channel_01", label: "安卓一区" }] },
  ]);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "系统管理员", is_active: true },
  ]);
});

// antd Modal（含 ConfirmDialog）渲染在 document.body 下，testing-library 的 cleanup 不覆盖，
// 重试/后续用例会残留多份 modal（其异步挂载时机可能与 afterEach 清理错开），需手动移除。
afterEach(() => {
  cleanup();
  document.body.querySelectorAll('[class*="ant-modal"]').forEach((el) => el.remove());
});

async function openTypedModal(orderType: string, onClose = vi.fn(), onCreated = vi.fn()) {
  renderLight(
    <CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType={orderType as "HS" | "TH" | "DG"} />,
    { user: "admin" },
  );
  const title = await screen.findByText(
    orderType === "HS" ? "新建回收订单" : orderType === "TH" ? "新建提号订单" : orderType === "DG" ? "新建代挂订单" : "新建业务",
  );
  return { container: title.closest(".ant-modal-content") as HTMLElement, onClose, onCreated };
}

describe("CreateBusinessModal.deep：加载失败/取消确认/联动清除", () => {
  it("字段配置响应缺失时阻止建单，重试后恢复", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValueOnce(undefined as never);
    await openTypedModal("HS");
    expect(await screen.findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /创建订单/ })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /创建订单/ })).toBeEnabled());
  });

  it("字段配置读取失败时阻止建单并可重试", async () => {
    vi.mocked(orderFormFieldsApi.list).mockRejectedValueOnce(new Error("字段配置网络错误"));
    await openTypedModal("HS");
    expect(await screen.findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /创建订单/ })).toBeDisabled();
    await ui.type(screen.getByLabelText("客户"), "保留客户输入");
    await ui.click(await screen.findByRole("button", { name: "新建客户：保留客户输入" }));
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/字段配置加载失败/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("客户名称")).toHaveValue("保留客户输入");
    expect(screen.getByRole("button", { name: /创建订单/ })).toBeEnabled();
  });
  it("业务数据加载失败后可在表单内重试并保留已输入内容", async () => {
    vi.mocked(poolsApi.list).mockRejectedValueOnce(new Error("load fail"));
    await openTypedModal("HS");
    expect((await screen.findAllByText(/load fail/)).length).toBeGreaterThan(0);
    await ui.type(screen.getByLabelText("客户"), "已输入的客户");
    await ui.click(await screen.findByRole("button", { name: "新建客户：已输入的客户" }));
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/load fail/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("客户名称")).toHaveValue("已输入的客户");
    await ui.click(screen.getByLabelText("资金账户"));
    expect(await screen.findByText("主账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("提交客户草稿给订单接口，由后端在同一事务中解析档案", async () => {
    resolveMockOnce(vi.mocked(ordersApi.create), { id: 31, order_no: "HS-2026-0031", status: "ACTIVE" });

    await openTypedModal("HS");
    await waitFor(() => expect(screen.getByLabelText("游戏类型")).toBeEnabled());
    await ui.click(screen.getByLabelText("游戏类型"));
    await ui.click(await screen.findByText("王者荣耀", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("游戏账号"), "recovery-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await ui.click(screen.getByLabelText("渠道／区服"));
    await ui.click(await screen.findByText("安卓一区", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("客户"), "张三");
    await ui.click(await screen.findByRole("button", { name: "新建客户：张三" }));
    await ui.click(screen.getByLabelText("客户来源"));
    await ui.click(await screen.findByRole("option", { name: "微博" }));
    // CfgNestedItem 把客户手机号嵌在客户信息区，label 会被 antd 组合前缀；按字段 id 精确定位。
    await ui.type(document.querySelector("#customer_phone") as Element, "13800008888");
    await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
    // 选中回收资金账户
    const poolPlaceholder = screen.getByText("请选择资金账户", { exact: true });
    await ui.click(poolPlaceholder.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("主账户", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));

    await waitFor(() => expect(vi.mocked(ordersApi.create)).toHaveBeenCalled());
    const payload = vi.mocked(ordersApi.create).mock.calls[0][0] as Record<string, unknown>;
    expect(payload.customer_input).toMatchObject({
      display_name: "张三", phone: "13800008888", role: "SELLER",
    });
    expect(payload.account_snapshot).toMatchObject({ game_type: "game_01", channel_region: "channel_01" });
  });

  it("新建客户来源使用共享词典选项", async () => {
    await openTypedModal("HS");
    await ui.type(screen.getByLabelText("客户"), "新客户");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户" }));
    const source = screen.getByLabelText("客户来源");
    await ui.click(source);
    expect(await screen.findByRole("option", { name: "微博" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "小红书" })).toBeInTheDocument();
    await ui.click(screen.getByRole("option", { name: "其他" }));
    expect(source.closest(".ant-select")).toHaveTextContent("其他");
    expect(screen.queryByLabelText("其他来源")).not.toBeInTheDocument();
  });
});
