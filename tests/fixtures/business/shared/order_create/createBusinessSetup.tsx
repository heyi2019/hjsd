import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import * as client from "@/shared/api/client";
import { CreateBusinessModal } from "@/business/shared/order-create/CreateBusinessModal";
import { gameTypesApi } from "@/shared/api/misc.api";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { resolveMock } from "@fixtures/shared/api/mock-api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";

export let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

/** 选中建单的主资金账户。 */
export async function pickMainPool() {
  const placeholder = screen.getByText("请选择资金账户", { exact: true });
  await ui.click(placeholder.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("主账户", { selector: ".ant-select-item-option-content" }));
}

export async function pickGame(name = "王者荣耀") {
  const field = await screen.findByLabelText("游戏类型");
  await ui.click(field.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText(name, { selector: ".ant-select-item-option-content" }));
}

export async function pickChannel() {
  const field = screen.getByLabelText("渠道／区服");
  await ui.click(field.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("安卓一区", { selector: ".ant-select-item-option-content" }));
}
const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.currentUser).mockRejectedValue(new Error("backend unavailable"));
  clearOptionSetsCache();
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(orderTypesApi.list).mockResolvedValue(types);
  resolveMock(vi.mocked(poolsApi.list), [{ id: 1, name: "主账户", code: "MAIN", status: "ACTIVE" }]);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "系统管理员", is_active: true },
    { id: 2, username: "operator", display_name: "业务员", is_active: true },
  ]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true, channel_regions: [{ value: "channel_01", label: "安卓一区" }] },
    { id: 2, value: "game_02", name: "原神", sort_order: 20, is_active: true, is_default: false, channel_regions: [{ value: "channel_02", label: "安卓一区" }] },
  ]);
  resolveMock(vi.mocked(ordersApi.postEvent), { event: { id: 1 }, cashflow_no: "FLOW-0001" });
});

export async function openModal(user = "admin") {
  return openTypedModal("HS", user);
}
export async function openTypedModal(orderType: string, user = "admin") {
  const onCreated = vi.fn();
  renderLight(<CreateBusinessModal open onClose={() => undefined} onCreated={onCreated} initialOrderType={orderType as "HS" | "TH" | "DG"} />, { user });
  const title = await screen.findByText(orderType === "HS" ? "新建回收订单" : orderType === "TH" ? "新建提号订单" : orderType === "DG" ? "新建代挂订单" : "新建业务");
  return { container: title.closest(".ant-modal-content") as HTMLElement, onCreated };
}
