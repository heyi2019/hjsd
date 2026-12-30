/**
 * 展示类原子组件——由 9 个碎片文件合并：
 *   MoneyText / StatusTag / PageHeader / EntryCard / StatCard / ErrorBanner /
 *   CompactActions / Select / DateField
 * 合并动因：文件级 import+transform 是固定成本（约 2s/文件，与用例数无关），
 * 这些小文件各自只有 1~10 条用例。用例与断言逐条保留，各自 describe 隔离。
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { TimeOrderControl } from "@/shared/ui/TimeOrderControl";
import { MoneyText } from "@/shared/ui/MoneyText";
import { StatusTag } from "@/shared/ui/StatusTag";
import { optionSetsApi } from "@/shared/api/options.api";
import { statusColor } from "@/shared/lib/format";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { PageHeader } from "@/shared/ui/PageHeader";
import { EntryCard, EntryRow } from "@/shared/ui/EntryCard";
import { StatCard, StatRow } from "@/shared/ui/statistics/StatCard";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { CompactActions } from "@/shared/ui/CompactActions";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { ListFilterBar } from "@/shared/ui/toolbar/ListFilterBar";
import { H5Actions, H5ActionMenu } from "@h5/shared/ui/H5Actions";
import { Select } from "@/shared/ui/Select";
import { StringDateField, dateValueFromEvent, dateValueProps } from "@/shared/ui/DateField";
import { ConfirmButton } from "@/shared/ui/ConfirmButton";

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

describe("ConfirmButton", () => {
  it("同一帧重复确认只执行一次，完成后允许下一次操作", async () => {
    let finish!: () => void;
    const onConfirm = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockResolvedValue(undefined);
    renderLight(<ConfirmButton title="确认操作" onConfirm={onConfirm}>执行</ConfirmButton>, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "执行" }));
    const confirm = await screen.findByRole("button", { name: "确认" });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveClass("ant-btn-loading");
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await act(async () => finish());
    await ui.click(screen.getByRole("button", { name: "执行" }));
    await ui.click(await screen.findByRole("button", { name: "确认" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});

describe("MoneyText：金额只展示，不做浮点运算", () => {
  it("金额更新时同步格式、缺省值和收支样式", () => {
    const { container, rerender } = render(<MoneyText value="1234567.891" />);
    expect(container.textContent).toBe("1,234,567.89");
    rerender(<MoneyText value={null} />);
    expect(container.textContent).toBe("-");
    for (const [value, tone] of [["100", "income"], ["-100", "expense"], ["0", "plain"]]) {
      rerender(<MoneyText value={value} tone="auto" />);
      expect(container.firstElementChild).toHaveClass("ui-money--" + tone);
    }
    rerender(<MoneyText value="-100" tone="income" strong />);
    expect(container.firstElementChild).toHaveClass("ui-money--income", "ui-money--strong");
    rerender(<MoneyText value="0" yuan emptyText="—" />);
    expect(container.textContent).toBe("¥0.00");
    rerender(<MoneyText value="-9007199254740993.25" yuan emptyText="—" />);
    expect(container.textContent).toBe("¥-9,007,199,254,740,993.25");
    for (const value of [null, "", "  "]) {
      rerender(<MoneyText value={value} yuan emptyText="—" />);
      expect(container.textContent).toBe("—");
    }
  });

});

describe("StatusTag：文案承载语义，颜色只是辅助", () => {
  it("已知状态渲染中文标签", async () => {
    clearOptionSetsCache();
    const fetchOptions = vi.spyOn(optionSetsApi, "list").mockResolvedValue({
      items: [{ id: 1, code: "ORDER_STATUS", label: "订单状态", group: "ORDER", editable: true,
        options: [{ value: "ACTIVE", label: "自定义进行中" }] }],
    });
    const { rerender, unmount } = render(<StatusTag status="ACTIVE" />);
    try {
      await act(async () => {});
      expect(screen.getByText("进行中")).toBeInTheDocument();
      expect(fetchOptions, "未指定词典时不应请求选项").not.toHaveBeenCalled();

      rerender(<StatusTag status="ACTIVE" optionSet="ORDER_STATUS" />);
      expect(await screen.findByText("自定义进行中")).toBeInTheDocument();
      expect(fetchOptions).toHaveBeenCalledTimes(1);

      rerender(<StatusTag status="ACTIVE" />);
      expect(screen.getByText("进行中")).toBeInTheDocument();
      act(() => clearOptionSetsCache());
      expect(fetchOptions, "移除词典后不应继续订阅刷新").toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      fetchOptions.mockRestore();
      clearOptionSetsCache();
    }
  });

  it("结算与押金状态显示中文，未知状态保留原码", () => {
    const { rerender, container } = render(<StatusTag status="PENDING" />);
    expect(container).toHaveTextContent("待结算");
    for (const [status, label] of [
      ["PARTIALLY_LOST", "部分损失"], ["PARTIALLY_SETTLED", "部分结算"], ["SOME_NEW_STATUS", "SOME_NEW_STATUS"],
    ] as const) {
      rerender(<StatusTag status={status} />);
      expect(container).toHaveTextContent(label);
    }
  });

  it("自定义标签覆盖默认文案和颜色", () => {
    const { container } = render(<StatusTag status="ACTIVE" label="自定义" color="red" />);
    expect(statusColor("ACTIVE")).toBe("green"); // 默认应仍是绿
    expect(container.querySelector(".ant-tag-red")).toHaveTextContent("自定义");
  });

  it("10 个后端核心状态枚举必须都有中文文案（守卫规则⑦ 的运行时兜底）", () => {
    const coreStatuses = [
      "DRAFT",
      "ACTIVE",
      "COMPLETED",
      "CANCELLED",
      "PENDING",
      "OVERDUE",
      "SETTLED",
      "DEFAULTED",
      "DELIVERED",
      "IN_STOCK",
    ];
    for (const status of coreStatuses) {
      const { container: box } = render(<StatusTag status={status} />);
      const text = box.textContent ?? "";
      // 回落实现是「原样显示状态码」，因此文案等于状态码即代表漏配
      expect(text).not.toBe(status);
      expect(text.length).toBeGreaterThan(0);
    }
  });
});

describe("PageHeader", () => {
  it("页头移除说明与操作后只保留标题", () => {
    const { container, rerender } = render(
      <PageHeader title="订单中心" description="订单与金额事件" actions={<button type="button">新建</button>} />,
    );
    expect(screen.getByText("订单与金额事件")).toBeInTheDocument();
    expect(container.querySelector(".ui-page-header__actions")).toHaveTextContent("新建");
    rerender(<PageHeader title="订单中心" />);
    expect(screen.getByRole("heading", { name: "订单中心" })).toBeInTheDocument();
    expect(container.querySelector(".ui-page-header__desc")).toBeNull();
    expect(container.querySelector(".ui-page-header__actions")).toBeNull();
  });


});

describe("EntryCard：可点击入口卡", () => {
  it("入口卡从统计切换为动作后清除数值并支持点击和键盘", async () => {
    const onClick = vi.fn();
    const { rerender } = render(<EntryCard title="订单总数" value="72" description="点击进入业务中心" onClick={onClick} />);
    expect(screen.getByText("订单总数")).toBeInTheDocument();
    expect(screen.getByText("72")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /订单总数/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<EntryCard title="新建业务" description="打开登记弹窗" onClick={onClick} />);
    const card = screen.getByRole("button", { name: /新建业务/ });
    expect(card.querySelector(".ui-entry-card__value")).toBeNull();
    card.focus();
    await ui.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(2);
    await ui.keyboard(" ");
    expect(onClick).toHaveBeenCalledTimes(3);
  });

  it("tone 落到样式类上（primary/warn/plain）", () => {
    const { container } = render(
      <EntryRow>
        <EntryCard title="a" tone="primary" onClick={() => undefined} />
        <EntryCard title="b" tone="warn" onClick={() => undefined} />
        <EntryCard title="c" onClick={() => undefined} />
      </EntryRow>,
    );
    expect(container.querySelector(".ui-entry-card--primary")).toBeTruthy();
    expect(container.querySelector(".ui-entry-card--warn")).toBeTruthy();
    expect(container.querySelector(".ui-entry-card--plain")).toBeTruthy();
    expect(container.querySelector(".ui-entry-row")).toBeTruthy();
  });
});

describe("StatRow：金额与计数不能混", () => {
  it("统计行按显式类型和输入类型区分金额与数量", () => {
    const { container, rerender } = render(<StatRow items={[
      { label: "成交额", amount: "1234.5", kind: "money" },
      { label: "订单数", amount: 14565, kind: "count" },
    ]} />);
    expect(screen.getByText("1,234.50")).toBeInTheDocument();
    expect(screen.getByText("14565")).toBeInTheDocument();
    rerender(<StatRow items={[{ label: "订单数", amount: 14565 }, { label: "成交额", amount: "14565" }]} />);
    expect(screen.getByText("14565")).toBeInTheDocument();
    expect(screen.getByText("14,565.00")).toBeInTheDocument();
    rerender(<StatRow items={[{ label: "成交额", amount: null }, { label: "订单数", amount: undefined }]} />);
    expect(screen.getAllByText("-")).toHaveLength(2);
    expect(container.querySelector(".ui-stat__hint")).toBeNull();
    rerender(<StatRow items={[{ label: "风险提示", amount: "88.8", tone: "warn" }]} />);
    expect(screen.getByText("88.80")).toBeInTheDocument();
    expect(container.querySelector(".ui-stat--warn")).toBeTruthy();
    rerender(<StatRow items={[{ label: "净额", amount: "-100", tone: "auto" }]} />);
    expect(container.querySelector(".ui-stat--plain")).toBeTruthy();
  });

});

describe("StatCard：基础容器", () => {
  it("label / value / hint 三段齐全", async () => {
    const open = vi.fn();
    render(<StatCard label="本金" value="¥100" hint="含税" onClick={open} />);
    expect(screen.getByText("本金")).toBeInTheDocument();
    expect(screen.getByText("本金").closest(".ui-stat")).toHaveClass("ui-stat--plain");
    expect(screen.getByText("¥100")).toBeInTheDocument();
    expect(screen.queryByText("含税")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "本金说明" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("含税");
    expect(open).not.toHaveBeenCalled();
    await ui.keyboard("{Enter}");
    expect(open).not.toHaveBeenCalled();
  });

});

describe("ErrorBanner：给可执行下一步，不只复述报错", () => {
  it("桌面弹窗仅在新错误被遮挡时定位提示，保留手动滚动和字段校验位置", () => {
    const dialog = (message: string, code?: string, desktop = true) => (
      <div className="ant-modal-content">
        <div className="ant-modal-header">{desktop && <span className="desktop-overlay-icon" />}</div>
        <div className="ant-modal-body"><ErrorBanner error={{ message, code }} /></div>
      </div>
    );
    const { container, rerender } = render(dialog("加载失败"));
    const body = container.querySelector<HTMLElement>(".ant-modal-body")!;
    const alert = screen.getByRole("alert");
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 540, 260));
    vi.spyOn(alert, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 100 - body.scrollTop, 540, 40));
    body.scrollTop = 180;
    rerender(dialog("保存失败"));
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 150;
    rerender(dialog("保存失败"));
    expect(body.scrollTop).toBe(150);
    rerender(dialog("请检查字段", "FORM_VALIDATION"));
    expect(body.scrollTop).toBe(150);
    rerender(dialog("保存失败", undefined, false));
    expect(body.scrollTop).toBe(150);
  });

  it("有错误码时同时给出文案与处置提示", () => {
    const { container, rerender } = render(<ErrorBanner error={{ message: "所选资金账户不可用", code: "POOL_DISABLED" }} />);
    expect(screen.getByText("所选资金账户不可用")).toBeInTheDocument();
    expect(screen.getByText(/请改用启用中的资金账户/)).toBeInTheDocument();
    rerender(<ErrorBanner error={{ message: "未知错误", code: "WHATEVER" }} />);
    expect(screen.getByText("未知错误")).toBeInTheDocument();
    expect(container.querySelector(".ant-alert-description")).toBeNull();
    rerender(<ErrorBanner error={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("显示接口指出的校验字段及原因", () => {
    render(<ErrorBanner error={{ message: "请求参数校验失败", code: "VALIDATION_ERROR",
      details: { errors: [
        { field: "account_snapshot.game_account", msg: "Field required" },
        { field: "limit", msg: "不能小于 1" },
        { field: "items.0.amount", msg: "金额必须大于零" },
        { field: "internal_key", msg: "Input should be a valid integer" },
      ] },
    }} />);
    expect(screen.getByText("游戏账号：此项必填")).toBeVisible();
    expect(screen.getByText("每页条数：不能小于 1")).toBeVisible();
    expect(screen.getByText("第1项 · 金额：金额必须大于零")).toBeVisible();
    expect(screen.getByText("请输入整数")).toBeVisible();
    expect(screen.queryByText(/internal_key|Input should|game_account/)).toBeNull();
  });

  it("权限类错误给出「联系管理员」而非让用户重试", () => {
    render(
      <ErrorBanner
        error={{ message: "无权限", code: "PERMISSION_DENIED" }}
        onRetry={() => undefined}
      />,
    );
    expect(screen.getByText(/联系管理员/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新加载" })).not.toBeInTheDocument();
  });

  it("保留错误信息并按角色门控重新加载", () => {
    renderLight(<ErrorBanner error={{ message: "加载订单失败" }} retryPermission="order.create" onRetry={vi.fn()} />,
      { user: "viewer" });
    expect(screen.getByRole("alert")).toHaveTextContent("加载订单失败");
    expect(screen.queryByRole("button", { name: "重新加载" })).toBeNull();
  });

  it("授权后可重新加载，忙碌时保留禁用状态", async () => {
    const onRetry = vi.fn();
    const banner = (retryDisabled: boolean) => <ErrorBanner error={{ message: "加载订单失败" }}
      retryPermission="order.create" retryText="刷新订单" retryDisabled={retryDisabled} onRetry={onRetry} />;
    const { rerender } = renderLight(banner(true), { user: "admin" });
    const button = screen.getByRole("button", { name: "刷新订单" });
    expect(button).toBeDisabled();
    rerender(banner(false));
    await ui.click(button);
    expect(onRetry).toHaveBeenCalledOnce();
    rerender(<ErrorBanner error={{ message: "后端不可达" }} onRetry={onRetry} />);
    expect(screen.getByText("后端不可达")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
  });

});

describe("CompactActions", () => {
  it("点击「取消」走显式 onCancel prop（优先级最高）", () => {
    const onCancel = vi.fn();
    renderLight(
      <CompactActions onCancel={onCancel}>
        <button type="submit">确认</button>
      </CompactActions>,
    );

    expect(screen.getByRole("button", { name: "确认" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("取消").closest("button")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("divider 默认 true（操作条带分隔线），为 false 时加 no-divider 类", () => {
    const { unmount } = renderLight(
      <CompactActions onCancel={vi.fn()}>
        <button>确认</button>
      </CompactActions>,
    );
    expect(document.querySelector(".compact-form-actions")).not.toHaveClass("no-divider");

    unmount();
    renderLight(
      <CompactActions onCancel={vi.fn()} divider={false}>
        <button>确认</button>
      </CompactActions>,
    );
    expect(document.querySelector(".compact-form-actions.no-divider")).toBeTruthy();
  });

  it("无显式 onCancel 时回落到 ModalCancelContext（弹窗内用法）", () => {
    const onCancel = vi.fn();
    renderLight(
      <BusinessActionModal open onCancel={onCancel} title="锁定账期">
        <CompactActions>
          <button type="submit">确认锁定</button>
        </CompactActions>
      </BusinessActionModal>,
      { user: "admin" },
    );

    // CompactActions 在弹窗 children 作用域内，应取到 BusinessActionModal 下发的 onCancel。
    fireEvent.click(screen.getByText("取消").closest("button")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("Select：L270 关闭虚拟列表", () => {
  const MANY = Array.from({ length: 20 }, (_, i) => ({ value: `v${i}`, label: `选项${i}` }));

  it("L270：关闭虚拟列表后，全部选项渲染进 DOM（辅助树完整）", async () => {
    const user = userEvent.setup();
    renderLight(<Select options={MANY} placeholder="请选择" />, { user: "admin" });

    await user.click(screen.getByText("请选择").closest(".ant-select-selector")!);

    // 全部 20 个选项都应在 DOM 中（虚拟列表开启时只渲染可视区子集）
    const rendered = document.querySelectorAll(".ant-select-item-option");
    expect(rendered.length).toBe(MANY.length);
    for (let i = 0; i < MANY.length; i += 1) {
      expect(screen.getByText(`选项${i}`)).toBeInTheDocument();
    }
  });
});

describe("DateField value mapping", () => {
  it("H5 日期时间选择到分钟自动回填本地时间", async ({ onTestFinished }) => {
    const media = window.matchMedia("");
    const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("max-width: 640px") }));
    onTestFinished(() => spy.mockRestore());
    const user = userEvent.setup();
    const change = vi.fn();
    renderLight(<StringDateField withTime value="2027-02-01T08:20" onChange={change} />);
    await user.click(screen.getByDisplayValue("2027-02-01 08:20"));
    await user.click(await screen.findByLabelText("2027-02-03"));
    await user.click(screen.getByText("09"));
    expect(change).not.toHaveBeenCalled();
    await user.click(screen.getByText("35"));
    expect(change).toHaveBeenCalledExactlyOnceWith("2027-02-03T09:35");
    expect(screen.queryByText("选择分钟")).toBeNull();
  });

  it("日期在接口和控件间往返且支持清空", () => {
    const { value } = dateValueProps("2026-11-02");
    expect(value?.format("YYYY-MM-DD")).toBe("2026-11-02");
    expect(dateValueFromEvent(value)).toBe("2026-11-02");
    const empty = dateValueProps(undefined).value;
    expect(empty).toBeNull();
    expect(dateValueFromEvent(empty)).toBeUndefined();
  });

});

describe("时序控件", () => {
  it("显示当前方向并可切换到最旧或最新在前", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<TimeOrderControl descending onChange={onChange} />);
    expect(screen.getByRole("button", { name: "最新在前" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "最旧在前" }));
    expect(onChange).toHaveBeenLastCalledWith(false);
    rerender(<TimeOrderControl descending={false} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "最旧在前" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "最新在前" }));
    expect(onChange).toHaveBeenLastCalledWith(true);
  });
});

describe("H5Actions", () => {
  it("按角色过滤菜单，无可用权限时隐藏入口，禁用项不触发", async () => {
    const run = vi.fn();
    const onOpen = vi.fn();
    const edit = { key: "edit", label: "编辑", permission: "order.update", run } as const;
    const { rerender } = renderLight(<H5ActionMenu actions={[edit]} />, { user: "viewer" });
    expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
    rerender(<H5ActionMenu onOpen={onOpen} actions={[edit,
      { key: "read", label: "查看", permission: "cashflow.read", run },
      { key: "export", label: "导出", permission: "cashflow.export", disabled: true, run,
        icon: <span aria-hidden data-testid="export-icon" /> },
    ]} />);
    await ui.click(screen.getByRole("button", { name: "操作" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    const disabled = await screen.findByRole("menuitem", { name: "导出" });
    fireEvent.click(within(disabled).getByTestId("export-icon"));
    expect(run).not.toHaveBeenCalled();
    expect(screen.queryByText("编辑")).toBeNull();
    await ui.click(screen.getByText("查看"));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("行内操作保留独立确认和取消", async () => {
    const onConfirm = vi.fn();
    renderLight(<H5Actions><ConfirmButton title="确认移除" onConfirm={onConfirm}>移除</ConfirmButton></H5Actions>, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "移除" }));
    await ui.click(await screen.findByRole("button", { name: "取消" }));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("列表搜索与筛选", () => {
  it("回车与按钮提交当前关键词，清空只更新输入而不重复提交", async () => {
    const submit = vi.fn();
    const change = vi.fn();
    const { container } = renderLight(<SearchInput aria-label="查找订单" searchButtonLabel="执行查询"
      onChange={event => change(event.target.value)} onSearch={submit} />);
    await ui.type(screen.getByRole("searchbox"), "HS0010{Enter}");
    await ui.click(screen.getByRole("button", { name: "执行查询" }));
    expect(submit.mock.calls.map(([value]) => value)).toEqual(["HS0010", "HS0010"]);
    await ui.click(container.querySelector(".ant-input-clear-icon")!);
    expect(change).toHaveBeenLastCalledWith("");
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("手机筛选初始收起，展开按钮关联对应面板并显示条件数", async () => {
    const onToggle = vi.fn();
    const props = { mobile: true, filters: <span>订单状态</span>, activeFilterCount: 2, onToggle };
    const { rerender } = renderLight(<ListFilterBar {...props} expanded={false} />);
    const button = screen.getByRole("button", { name: "筛选 · 2", expanded: false });
    expect(screen.queryByText("订单状态")).toBeNull();
    await ui.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<ListFilterBar {...props} expanded />);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(button.getAttribute("aria-controls")!)).toContainElement(screen.getByText("订单状态"));
  });
});

it("H5 显式弹窗确认保留对象明细，取消不提交", async () => {
  const media = window.matchMedia("(max-width: 640px)");
  const spy = vi.spyOn(window, "matchMedia").mockReturnValue({ ...media, matches:true });
  try {
    const onConfirm = vi.fn();
    renderLight(<ConfirmButton dialog title="确认移除" details={[{label:"对象",value:"示例员工"}]} onConfirm={onConfirm}>移除</ConfirmButton>, { user:"admin" });
    await ui.click(screen.getByRole("button",{name:"移除"}));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("示例员工")).toBeVisible();
    await ui.click(within(dialog).getByRole("button",{name:"取消"}));
    expect(onConfirm).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});
