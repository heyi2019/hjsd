import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { sequencesApi } from "@/shared/api/misc.api";
import { SequencesPanel } from "@/settings/config_center/numbering/SequencesPanel";

vi.mock("@/shared/api/misc.api");

describe("SequencesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "STOCK_NO", prefix: "KU_", padding: 5, current_value: 20, next_number: "KU_00021" },
      { sequence_key: "ORDER_HS", prefix: "HS", padding: 4, current_value: 128, next_number: "HS0129" },
      { sequence_key: "CASHFLOW_OUT", prefix: "ZC", padding: 5, current_value: 7, next_number: "ZC00008" },
    ]);
  });

  it("库存编号显示独立序列值及预计下一编号（只读）", async () => {
    renderLight(<SequencesPanel />, { user: "admin" });

    const stockRow = await screen.findByRole("row", { name: /库存编号/ });
    expect(within(stockRow).getByText(/KU_.*5.*位/)).toBeInTheDocument();
    expect(within(stockRow).getByText("20")).toBeInTheDocument();
    expect(within(stockRow).getByText("KU_00021")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "预计下一编号" })).toBeInTheDocument();
    expect(screen.getByText("HS0129")).toBeInTheDocument();
    expect(screen.getByText("ZC00008")).toBeInTheDocument();
    expect(screen.queryByText(/不参与序列发放/)).toBeNull();
    expect(screen.queryByRole("button", { name: /新建|编辑|重置|保存/ })).toBeNull();
  });

  it("游戏渠道使用实际序列显示名称、分组和下一编号", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "GAME_CHANNEL", prefix: "channel_", padding: 2, current_value: 3, next_number: "channel_04" },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });
    const row = await screen.findByRole("row", { name: /游戏渠道/ });
    expect(within(row).getByText("业务主数据")).toBeInTheDocument();
    expect(within(row).getByText("channel_04")).toBeInTheDocument();
  });

  it("员工和订单事件说明编号来源，不虚构独立序列", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([]);
    renderLight(<SequencesPanel />, { user: "admin" });
    expect(await screen.findByText(/HS0001-EV-BUY-01/)).toBeInTheDocument();
    expect(screen.getByText(/yy001/)).toBeInTheDocument();
    expect(within(screen.getByLabelText("编号序列")).queryByRole("row", { name: /员工编号|订单事件/ })).not.toBeInTheDocument();
  });

  it("通知编号接近上限时显示剩余数量和影响", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "NOTIFICATION", prefix: "NTF", padding: 4, current_value: 9900, next_number: "NTF9901", remaining: 99, near_exhaustion: true },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });
    expect(await screen.findByText(/通知编号还剩 99 个/)).toBeInTheDocument();
    expect(screen.getByText(/用尽后需要生成通知的操作会失败/)).toBeInTheDocument();
  });

  it("分期合约和返点按订单派生，不展示虚构的独立序列", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([]);
    renderLight(<SequencesPanel />, { user: "admin" });

    expect(await screen.findByText(/HS0001-FQ-02/)).toBeInTheDocument();
    expect(screen.getByText(/HS0001-RB01/)).toBeInTheDocument();
    expect(screen.queryByText("FQ0001")).toBeNull();
  });

  it("业务主数据序列展示真实名称和编码格式，无法识别的配置不猜测编号", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      {
        sequence_key: "OPTION_3d0b7293e220dff669157b17b6932008", prefix: "D", padding: 2,
        current_value: 3, next_number: "D04", display_label: "包赔类型", display_prefix: "compensation_type_",
      },
      {
        sequence_key: "OPTION_00000000000000000000000000000000", prefix: "D", padding: 2,
        current_value: 1, next_number: "D02", display_label: null, display_prefix: null,
      },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });

    const knownRow = await screen.findByRole("row", { name: /中介业务配置 · 包赔类型/ });
    expect(within(knownRow).getByText("业务主数据")).toBeInTheDocument();
    expect(within(knownRow).getByText("compensation_type_ + 至少 2 位")).toBeInTheDocument();
    expect(within(knownRow).getByText("compensation_type_04")).toBeInTheDocument();
    expect(within(knownRow).queryByText("D04")).toBeNull();

    const unknownRow = screen.getByRole("row", { name: /OPTION_00000000000000000000000000000000/ });
    expect(within(unknownRow).getByText("业务主数据")).toBeInTheDocument();
    expect(within(unknownRow).getAllByText("无法识别")).toHaveLength(2);
    expect(within(unknownRow).queryByText("D02")).toBeNull();
  });

  it("业务主数据根据配置所属页面显示来源，并保留自定义字段来源", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "OPTION_11111111111111111111111111111111", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "客户来源", display_prefix: "customer_source_" },
      { sequence_key: "OPTION_22222222222222222222222222222222", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "客户建档 · 常玩品类", display_prefix: "game_preference_" },
      { sequence_key: "OPTION_33333333333333333333333333333333", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "供货方来源", display_prefix: "supplier_source_" },
      { sequence_key: "OPTION_44444444444444444444444444444444", prefix: "D", padding: 2, current_value: 0, next_number: "D01", display_label: "合作方类型", display_prefix: "counterparty_type_" },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });
    expect(await screen.findByRole("row", { name: /客户建档 · 客户来源/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /客户建档 · 常玩品类/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /合作方建档 · 供货方来源/ })).toBeInTheDocument();
    const typeRow = screen.getByRole("row", { name: /合作方建档 · 合作方类型/ });
    expect(within(typeRow).getByText("counterparty_type_01")).toBeInTheDocument();
  });

  it("资金账户类型序列展示账户类型名称和预计编码", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "OPTION_11111111111111111111111111111111", prefix: "D", padding: 2,
        current_value: 0, next_number: "D01", display_label: "资金池用途类型", display_prefix: "pool_type_" },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });
    const row = await screen.findByRole("row", { name: /资金账户 · 账户类型/ });
    expect(within(row).getByText("pool_type_01")).toBeInTheDocument();
  });

  it("业务主数据按配置来源归拢，保留无法识别的序列", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "OPTION_11111111111111111111111111111111", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "客户建档 · 常玩品类", display_prefix: "game_category_" },
      { sequence_key: "OPTION_22222222222222222222222222222222", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "包赔类型", display_prefix: "compensation_type_" },
      { sequence_key: "OPTION_33333333333333333333333333333333", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "客户来源", display_prefix: "customer_source_" },
      { sequence_key: "OPTION_44444444444444444444444444444444", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: "经手平台", display_prefix: "intermediary_platform_" },
      { sequence_key: "OPTION_00000000000000000000000000000000", prefix: "D", padding: 2, current_value: 1, next_number: "D02", display_label: null, display_prefix: null },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });
    await screen.findByText("客户建档 · 常玩品类");
    const table = screen.getByLabelText("编号序列");
    const labels = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);
    const indexes = (prefix: string) => labels.flatMap((label, index) => label?.startsWith(prefix) ? [index] : []);
    expect(indexes("客户建档")).toHaveLength(2);
    expect(indexes("中介业务配置")).toHaveLength(2);
    expect(indexes("客户建档")[1] - indexes("客户建档")[0]).toBe(1);
    expect(indexes("中介业务配置")[1] - indexes("中介业务配置")[0]).toBe(1);
    expect(labels[labels.length - 1]).toBe("OPTION_00000000000000000000000000000000");
  });

  it("保留后端返回的未识别序列", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "ORDER_HS", prefix: "HS", padding: 4, current_value: 128, next_number: "HS0129" },
      { sequence_key: "ORDER_QA5B", prefix: "QA5B", padding: 4, current_value: 0, next_number: "QA5B0001" },
    ]);
    renderLight(<SequencesPanel />, { user: "admin" });

    const unknownRow = await screen.findByRole("row", { name: /QA5B0001/ });
    expect(within(unknownRow).getByText("其他／待核对")).toBeInTheDocument();
    expect(screen.getAllByText("HS0129")).toHaveLength(1);
  });

  it("加载失败时展示错误横幅（不静默）", async () => {
    vi.mocked(sequencesApi.list).mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { code: "INTERNAL", message: "编号序列加载失败" } },
      message: "Request failed",
    });
    renderLight(<SequencesPanel />, { user: "admin" });

    expect(await screen.findByText("编号序列加载失败")).toBeInTheDocument();
  });

  it("P1/FE-219：编号序列数据失败时不伪装成真实空列表", async () => {
    vi.mocked(sequencesApi.list).mockRejectedValueOnce({ isAxiosError: true, message: "sequences down" });
    renderLight(<SequencesPanel />, { user: "admin" });

    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("编号序列数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重新加载/ })).toBeInTheDocument();
  });
});
