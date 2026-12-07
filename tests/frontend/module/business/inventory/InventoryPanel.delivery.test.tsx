import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { accounts, setupInventoryWrite } from "@fixtures/inventoryWriteSetup";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { RecoverySaleModal, PickupSaleModal, ConsignmentSaleModal } from "@/business/shared/sale/SaleModal";
import { collectFullPayment, collectInstallmentPayment } from "@/business/shared/sale/receiver";
import * as format from "@/shared/lib/format";
import { OrderConsignmentModal } from "@/business/shared/operations/OrderConsignmentModal";
import { OrderDetailDeliverySection } from "@/business/shared/order_detail/OrderDetailDeliverySection";
import { OrderDetailProfileSection } from "@/business/shared/order_detail/OrderDetailProfileSection";
import { appMessage } from "@/shared/ui/appFeedback";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";

import type { Account } from "@/shared/api/types/accounts";
import { customersApi } from "@/shared/api/customers.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { stocksApi } from "@/shared/api/stocks.api";
import { resolveMock } from "@fixtures/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { inventoryLedgerResponse } from "@fixtures/api-responses";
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
vi.mock("@/shared/api/stocks.api");

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => { ui = setupInventoryWrite(); });

describe("OrderDetailDeliverySection", () => {
  beforeEach(() => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
  });
  it("交付自定义字段展示配置的选项名称", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "HS" ? [{
      id: 9900, order_type_code: "HS", field_key: "delivery_tags", label: "交付标签", field_type: "MULTI_SELECT",
      options: [{ value: "A", label: "甲" }, { value: "B", label: "乙" }, { value: "C", label: "丙" }], required: false, is_active: true,
      sort_order: 1, locked: false, is_custom: true, section: "DELIVER",
    }, {
      id: 9901, order_type_code: "HS", field_key: "old_delivery", label: "旧交付记录", field_type: "TEXT",
      options: [], required: false, is_active: false, sort_order: 2, locked: false, is_custom: true, section: "DELIVER",
    }] : []);
    const props = {
      meta: { sourceOrderNo: "HS-0001" } as never,
      detail: { orders: [{ active_consignments: [], order_id: 21, order_no: "HS-0001", order_type: "HS", extra_values: { delivery_tags: ["A", "B"], old_delivery: "历史交付" }, events: [] }] } as never,
    };
    const view = renderLight(<OrderDetailDeliverySection {...props} />);
    expect(await screen.findByText("交付标签")).toBeInTheDocument();
    expect(screen.getByText("甲、乙")).toBeInTheDocument();
    const onOrderExtraChange = vi.fn();
    view.rerender(<OrderDetailDeliverySection {...props} editing onOrderExtraChange={onOrderExtraChange} />);
    expect(screen.queryByRole("textbox", { name: "编辑旧交付记录" })).toBeNull();
    expect(screen.getByText("历史交付")).toBeInTheDocument();
    await ui.click(screen.getByRole("combobox", { name: "编辑交付标签" }));
    await ui.click(await screen.findByText("丙", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(21, "delivery_tags", ["A", "B", "C"]);
  });
  it("FE-265：订单详情回显交易平台、中介类型和包赔类型", async () => {
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 21,
        order_no: "HS-FE265",
        order_type: "HS",
        created_at: "2026-11-02T10:00:00",
        extra_values: {
          intermediary_platform: "其他",
          intermediary_platform_other: "星河平台",
          intermediary_type: "包赔",
          compensation_type: "续保",
        },
        events: [],
      }],
    };

    const { rerender } = renderLight(
      <OrderDetailDeliverySection meta={{ sourceOrderNo: "HS-FE265" } as never} detail={detail as never} />,
      { user: "admin" },
    );

    await waitFor(() => {
      expect(screen.getByText("星河平台")).toBeInTheDocument();
      expect(screen.getByText("包赔")).toBeInTheDocument();
      expect(screen.getByText("续保")).toBeInTheDocument();
    });
    const onOrderExtraChange = vi.fn();
    rerender(<OrderDetailDeliverySection meta={{ sourceOrderNo: "HS-FE265" } as never}
      detail={detail as never} editing onOrderExtraChange={onOrderExtraChange} />);
    const other = await screen.findByLabelText("编辑其他平台");
    expect(other).toHaveValue("星河平台");
    fireEvent.change(other, { target: { value: "新平台" } });
    expect(onOrderExtraChange).toHaveBeenCalledWith(21, "intermediary_platform_other", "新平台");
    await ui.click(screen.getByRole("combobox", { name: "编辑交易平台" }));
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(21, "intermediary_platform_other", null);
  });

  it("编辑态交易平台、中介类型和包赔类型可以下拉选择", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValueOnce([
      {
        id: 1, order_type_code: "HS", field_key: "intermediary_platform", label: "交易平台", field_type: "SELECT",
        options: [{ value: "盼之", label: "盼之" }, { value: "其他", label: "其他" }], required: false, is_active: true, sort_order: 1, locked: false, is_custom: false,
      },
      {
        id: 2, order_type_code: "HS", field_key: "intermediary_type", label: "中介类型", field_type: "SELECT",
        options: [{ value: "普中", label: "普中" }, { value: "包赔", label: "包赔" }], required: false, is_active: true, sort_order: 2, locked: false, is_custom: false,
      },
      {
        id: 3, order_type_code: "HS", field_key: "compensation_type", label: "包赔类型", field_type: "SELECT",
        options: [{ value: "首保", label: "首保" }, { value: "续保", label: "续保" }], required: false, is_active: true, sort_order: 3, locked: false, is_custom: false,
      },
    ] as never);
    const onOrderExtraChange = vi.fn();
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 25,
        order_no: "HS-FE268",
        order_type: "HS",
        created_at: "2026-11-02T10:00:00",
        extra_values: { intermediary_platform: "盼之", intermediary_type: "普中", compensation_type: "首保" },
        events: [],
      }],
    };

    renderLight(
      <OrderDetailDeliverySection
        meta={{ sourceOrderNo: "HS-FE268" } as never}
        detail={detail as never}
        editing
        onOrderExtraChange={onOrderExtraChange}
      />,
      { user: "admin" },
    );

    const platform = await screen.findByRole("combobox", { name: "编辑交易平台" });
    await ui.click(platform);
    await ui.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(25, "intermediary_platform", "其他");

    const intermediaryType = screen.getByRole("combobox", { name: "编辑中介类型" });
    await ui.click(intermediaryType);
    await ui.click(await screen.findByText("包赔", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(25, "intermediary_type", "包赔");

    const compensationType = screen.getByRole("combobox", { name: "编辑包赔类型" });
    await ui.click(compensationType);
    await ui.click(await screen.findByText("续保", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(25, "compensation_type", "续保");
  });

  it("编辑态交付操作人选择器保持可读宽度", async () => {
    renderLight(
      <OrderDetailDeliverySection
        meta={{ sourceOrderNo: "HS-FE269" } as never}
        detail={{
          orders: [{ active_consignments: [], order_id: 26, order_no: "HS-FE269", order_type: "HS", created_at: "2026-11-02T10:00:00", extra_values: {}, events: [] }],
        } as never}
        editing
        employees={[{ id: 7, username: "lisi", display_name: "李三（三三）", is_active: true }]}
      />,
      { user: "admin" },
    );

    const responsible = await waitFor(() => {
    const select = document.querySelector<HTMLElement>('.ant-select[aria-label="编辑交付操作人"]');
      expect(select).toBeInTheDocument();
      return select as HTMLElement;
    });
    expect(responsible).toHaveClass("order-detail__delivery-responsible");

    const searchInput = responsible.querySelector<HTMLInputElement>(".ant-select-selection-search-input");
    expect(searchInput).toBeInTheDocument();
    await ui.click(searchInput!);
    await ui.type(searchInput!, "李");
    expect(await screen.findByText("李三（三三）", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("FE-266：交付操作人回显员工姓名，未加载时不泄露原始 ID", async () => {
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 22,
        order_no: "HS-FE266",
        order_type: "HS",
        created_at: "2026-11-02T10:00:00",
        extra_values: { delivery_responsible_ids: [7] },
        events: [],
      }],
    };

    const { unmount } = renderLight(
      <OrderDetailDeliverySection
        meta={{ sourceOrderNo: "HS-FE266" } as never}
        detail={detail as never}
        employees={[{ id: 7, username: "lisi", display_name: "李三（三三）", is_active: true }]}
      />,
      { user: "admin" },
    );

    await waitFor(() => expect(screen.getByText("李三（三三）")).toBeInTheDocument());
    expect(screen.queryByText("7")).not.toBeInTheDocument();
    unmount();

    renderLight(
      <OrderDetailDeliverySection meta={{ sourceOrderNo: "HS-FE266" } as never} detail={detail as never} />,
      { user: "admin" },
    );
    await waitFor(() => expect(screen.getByText("操作人信息加载中")).toBeInTheDocument());
    expect(screen.queryByText("7")).not.toBeInTheDocument();
  });

  it("FE-267：同一订单买号和卖号交付独立展示并编辑", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "SALEREC" ? [{
      id: 9901, order_type_code: "SALEREC", field_key: "sale_receipt", label: "卖号凭据", field_type: "TEXT",
      options: [], required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "DELIVER",
    }] as never : []);
    const detail = {
      orders: [
        { active_consignments: [],
          order_id: 23,
          order_no: "HS-FE267",
          order_type: "HS",
          created_at: "2026-11-02T10:00:00",
          latest_sale_event_id: 1,
          extra_values: {
            bound_phone: "13800000001", bound_phone_owner: "买号绑定人", intermediary_platform: "盼之",
            sell_bound_phone: "13800000002", sell_bound_phone_owner: "卖号绑定人", sell_intermediary_platform: "其他",
            sell_intermediary_platform_other: "卖号平台",
          },
          events: [{ event_type: "SELL", id: 1, amount: "1", occurred_on: "2026-11-02", form_extra: { sale_mode: "FULL", sale_receipt: "原卖号凭据" } }],
        },
      ],
    };

    const { rerender } = renderLight(
      <OrderDetailDeliverySection meta={{ sourceOrderNo: "HS-FE267" } as never} detail={detail as never} account={{ bound_phone: "13800000002" } as never} />,
      { user: "admin" },
    );

    await waitFor(() => {
      expect(screen.getByText("买号绑定人")).toBeInTheDocument();
      expect(screen.getByText("卖号绑定人")).toBeInTheDocument();
      expect(screen.getByText("13800000001")).toBeInTheDocument();
      expect(screen.getByText("13800000002")).toBeInTheDocument();
      expect(screen.getByText("卖号平台")).toBeInTheDocument();
      expect(screen.getByText("原卖号凭据")).toBeInTheDocument();
    });
    const onOrderExtraChange = vi.fn();
    const onProfileChange = vi.fn();
    const onEventEdit = vi.fn();
    rerender(<OrderDetailDeliverySection meta={{ sourceOrderNo: "HS-FE267" } as never} detail={detail as never}
      account={{ bound_phone: "13800000002" } as never} editing onOrderExtraChange={onOrderExtraChange} onProfileChange={onProfileChange} onEventEdit={onEventEdit} />);
    const groups = document.querySelectorAll<HTMLElement>(".order-detail__meta-group");
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByLabelText("编辑换绑手机号")).toHaveValue("13800000001");
    expect(within(groups[1]).getByLabelText("编辑换绑手机号")).toHaveValue("13800000002");
    fireEvent.change(within(groups[0]).getByLabelText("编辑换绑手机号"), { target: { value: "13700000001" } });
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "bound_phone", "13700000001");
    expect(onProfileChange).not.toHaveBeenCalled();
    fireEvent.change(within(groups[1]).getByLabelText("编辑换绑手机号"), { target: { value: "13900000002" } });
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "sell_bound_phone", "13900000002");
    expect(onProfileChange).toHaveBeenCalledWith({ bound_phone: "13900000002" });
    fireEvent.change(within(groups[0]).getByLabelText("编辑手机号绑定人"), { target: { value: "新买号绑定人" } });
    fireEvent.change(within(groups[1]).getByLabelText("编辑手机号绑定人"), { target: { value: "新卖号绑定人" } });
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "bound_phone_owner", "新买号绑定人");
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "sell_bound_phone_owner", "新卖号绑定人");
    await ui.click(within(groups[1]).getByRole("combobox", { name: "编辑交易平台" }));
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "sell_intermediary_platform", "盼之");
    expect(onOrderExtraChange).toHaveBeenCalledWith(23, "sell_intermediary_platform_other", null);
    fireEvent.change(within(groups[1]).getByLabelText("编辑卖号凭据"), { target: { value: "新卖号凭据" } });
    expect(onEventEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), { form_extra: { sale_mode: "FULL", sale_receipt: "新卖号凭据" } });
  });

  it("FE-268：仅有代挂订单时卖号交付仍展示交付表格", async () => {
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 25,
        order_no: "DG-FE268",
        order_type: "DG",
        created_at: "2026-11-02T10:00:00",
        extra_values: {
          intermediary_platform: "盼之",
          intermediary_type: "普中",
          compensation_type: "首保",
          delivery_responsible_ids: [1],
        },
        events: [],
      }],
    };

    renderLight(
      <OrderDetailDeliverySection
        meta={{ sourceOrderNo: "DG-FE268" } as never}
        detail={detail as never}
        employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }]}
      />,
      { user: "admin" },
    );

    await waitFor(() => expect(screen.getAllByText("盼之").length).toBeGreaterThan(0));
  });
});
