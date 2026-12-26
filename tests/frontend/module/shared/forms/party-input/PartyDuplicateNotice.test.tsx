import { Form, Input } from "antd";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { PartyDuplicateNotice } from "@/shared/forms/party-input/PartyDuplicateNotice";

vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
const row = { id: 8, counterparty_no: "CP0008", display_name: "同行甲" };
function Harness({ mode = "new", kind = "counterparty" }: { mode?: string; kind?: "customer" | "counterparty" }) {
  return <Form initialValues={{ [`${kind}_mode`]: mode, [`${kind}_input`]: { display_name: "同行甲" } }}>
    <Form.Item name={`${kind}_mode`}><Input aria-label="模式" /></Form.Item>
    <Form.Item name={[`${kind}_input`, "display_name"]}><Input aria-label="名称" /></Form.Item>
    <PartyDuplicateNotice kind={kind} permission="order.create" />
  </Form>;
}

describe("PartyDuplicateNotice", () => {
  it("临时新建同名合作方时提示编号并可返回已有档案选择", async () => {
    vi.mocked(counterpartiesApi.options).mockResolvedValue([row]);
    const view = renderLight(<Harness />);
    expect(await screen.findByText("已存在同名合作方「同行甲」")).toBeVisible();
    expect(screen.getByText(/CP0008/)).toBeVisible();
    expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, "同行甲", true);
    fireEvent.click(screen.getByRole("button", { name: "返回选择已有合作方" }));
    expect(screen.getByLabelText("模式")).toHaveValue("existing");
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();
    vi.mocked(customersApi.options).mockResolvedValue([{ id: 9, customer_no: "KH0009", display_name: "同行甲" }]);
    renderLight(<Harness kind="customer" />);
    expect(await screen.findByText("已存在同名客户「同行甲」")).toBeVisible();
    expect(screen.getByText(/KH0009/)).toBeVisible();
    expect(customersApi.options).toHaveBeenCalledWith("同行甲", true);
    fireEvent.click(screen.getByRole("button", { name: "返回选择已有客户" }));
    expect(screen.getByLabelText("模式")).toHaveValue("existing");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("选择已有合作方时不检查重复，新名称无匹配时不提醒", async () => {
    vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
    renderLight(<Harness mode="existing" />);
    expect(counterpartiesApi.options).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("模式"), { target: { value: "new" } });
    await waitFor(() => expect(counterpartiesApi.options).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("切换名称后迟到的旧响应不能显示重复提醒", async () => {
    let resolveOld!: (rows: typeof row[]) => void;
    vi.mocked(counterpartiesApi.options).mockImplementation((_type, name) => name === "同行甲"
      ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve([]));
    renderLight(<Harness />);
    await waitFor(() => expect(resolveOld).toBeDefined());
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "同行乙" } });
    await act(async () => resolveOld([row]));
    expect(screen.queryByText("已存在同名合作方「同行甲」")).toBeNull();
    await waitFor(() => expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, "同行乙", true));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
