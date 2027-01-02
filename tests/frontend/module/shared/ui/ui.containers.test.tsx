/**
 * 容器类组件：权限、表单、确认框和表格。
 * 合并动因同 ui.atoms（文件级 import+transform 是固定成本）。用例与断言逐条保留。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FixedForm, IdentityLogoutButton, IdentitySubmitButton } from "@/shared/ui/FixedForm";
import { ListFilterTag } from "@/shared/ui/filters/ListFilterTag";
import { PermissionButton, PermissionGate } from "@/shared/ui/PermissionButton";
import {
  BusinessRegistrationForm,
  BusinessRegistrationGroup,
  BusinessRegistrationSection,
} from "@/shared/ui/modals/BusinessRegistrationForm";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { appMessage } from "@/shared/ui/appFeedback";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { H5DetailContent } from "@h5/shared/ui/H5DetailPage";
import { H5CardList, H5CardButton } from "@h5/shared/ui/H5CardList";
import { H5PageSteps } from "@h5/shared/ui/H5Pagination";
import { H5LedgerSummary, renderLedgerActions } from "@h5/business/shared/order_detail/H5LedgerSummary";
import type { ColumnsType } from "antd/es/table";

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

describe("PermissionButton：无权限默认隐藏", () => {

  it("查看人无建单权时默认隐藏，显式展示也不能提交", () => {
    const onClick = vi.fn();
    const { container } = renderLight(
      <>
        <PermissionButton permission="order.create" onClick={onClick}>默认建单</PermissionButton>
        <PermissionButton permission="order.create" showDisabled onClick={onClick}>禁用建单</PermissionButton>
      </>,
      { user: "viewer" },
    );
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(screen.queryByText("默认建单")).toBeNull();
    const disabled = screen.getByRole("button", { name: /禁用建单/ });
    expect(disabled).toBeDisabled();
    disabled.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("operator 建单与处理异常可见、用户管理不可见（权限矩阵落地）", () => {
    const onClick = vi.fn();
    const { container } = renderLight(
      <>
        <PermissionButton permission="order.create" onClick={onClick}>建单</PermissionButton>
        <PermissionButton permission="order.update">处理异常</PermissionButton>
        <PermissionButton permission="user.manage">用户管理</PermissionButton>
      </>,
      { user: "operator" },
    );
    const labels = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toContain("建单");
    expect(labels).toContain("处理异常");
    expect(labels).not.toContain("用户管理");
    fireEvent.click(screen.getByRole("button", { name: "建单" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("PermissionGate：区块级门控", () => {
  it("无权限渲染 fallback，未传则渲染空", () => {
    const { container, rerender } = renderLight(
      <PermissionGate permission="order.create">
        <span>建单区</span>
      </PermissionGate>,
      { user: "viewer" },
    );
    expect(container.textContent).toBe("");
    rerender(
      <PermissionGate permission="order.create" fallback={<span>无权限</span>}>
        <span>建单区</span>
      </PermissionGate>,
    );
    expect(screen.getByText("无权限")).toBeInTheDocument();
    expect(screen.queryByText("建单区")).toBeNull();
    rerender(<PermissionGate permission="finance.read"><span>资金明细</span></PermissionGate>);
    expect(screen.getByText("资金明细")).toBeInTheDocument();
  });
});

describe("固定表单和非提交操作", () => {
  it("重试、取消、清除筛选和退出均不提交身份表单，身份提交只触发一次", async () => {
    const retry = vi.fn(), clear = vi.fn(), dismiss = vi.fn(), logout = vi.fn(), submit = vi.fn();
    const { container } = render(
      <FixedForm fixedPurpose="identity" onFinish={submit}>
        <LocalActionButton onRetry={retry} aria-label="重试读取">重试</LocalActionButton>
        <LocalActionButton onDismiss={dismiss} disabled>取消</LocalActionButton>
        <ListFilterTag clearLabel="清除状态" onClear={clear}>状态</ListFilterTag>
        <IdentityLogoutButton onLogout={logout} />
        <IdentitySubmitButton loading={false}>登录</IdentitySubmitButton>
      </FixedForm>,
    );
    expect(container.querySelector("form")).toHaveAttribute("data-form-purpose", "identity");
    for (const name of ["重试读取", /取\s*消/, "退出登录"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("type", "button");
      fireEvent.click(button);
    }
    fireEvent.click(screen.getByLabelText("清除状态"));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^登\s*录$/ }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });

  it("固定登记表标注用途并保留提交流程", async () => {
    const submit = vi.fn();
    const { container } = render(
      <BusinessRegistrationForm fixedPurpose="correction" onFinish={submit}>
        <button type="submit">更正</button>
      </BusinessRegistrationForm>,
    );
    expect(container.querySelector("form")).toHaveAttribute("data-form-purpose", "correction");
    fireEvent.click(screen.getByRole("button", { name: /更\s*正/ }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({}));
  });
});

describe("BusinessRegistrationForm", () => {
  it("提供统一布局、错误滚动和当前表单标识", () => {
    renderLight(
      <BusinessRegistrationForm scope="SALE">
        <label htmlFor="amount">金额</label>
        <input id="amount" />
      </BusinessRegistrationForm>,
      { user: "admin" },
    );

    const form = screen.getByRole("textbox").closest("form");
    expect(form).toHaveClass("ui-form-spaced", "business-registration-form", "ant-form-horizontal");
    expect(form).toHaveAttribute("data-form-scope", "SALE");
  });

  it("提供建单式二级业务分区容器", () => {
    renderLight(
      <BusinessRegistrationSection title="客户信息" description="基础资料">
        <div>字段区域</div>
      </BusinessRegistrationSection>,
      { user: "admin" },
    );

    expect(screen.getByRole("heading", { name: "客户信息" })).toHaveClass("business-registration-section__title");
    expect(screen.getByRole("button", { name: "客户信息说明" })).toBeInTheDocument();
    expect(screen.getByText("字段区域").parentElement).toHaveClass("business-registration-section__fields");
  });

  it("提供二级容器标题", () => {
    renderLight(
      <BusinessRegistrationGroup title="基础资料" action={<button type="button">增加字段</button>}>
        <div>字段区域</div>
      </BusinessRegistrationGroup>,
      { user: "admin" },
    );

    expect(screen.getByRole("heading", { name: "基础资料" })).toHaveClass("business-registration-group__title");
    expect(screen.getByRole("button", { name: "增加字段" }).parentElement).toHaveClass("business-registration-group__action");
  });
});

describe("ConfirmDialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    document.body.querySelectorAll('[class*="ant-modal"]').forEach((el) => el.remove());
  });

  it("删除弹窗展示风险提示与按钮并只确认一次", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    renderLight(
      <ConfirmDialog open title="删除确认" description="此操作不可撤销" okText="删除" onConfirm={onConfirm} onCancel={onCancel} />,
      { user: "admin" },
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("删除确认")).toBeInTheDocument();
    expect(within(dialog).getByText("此操作不可撤销")).toBeInTheDocument();
    // 精确断言可访问名：若 rc-motion 测试桩再次忽略 visible，antd Button 会渲染 loading 图标
    // 把 name 污染成「loading 删除」，这两条会立即失败（回归护栏）。
    expect(within(dialog).getByRole("button", { name: "删除" })).toBeInTheDocument();
    // 默认取消文案
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await ui.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });

  it("onConfirm 失败时走全局 toast 且保持打开（由父级决定是否关闭）", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("网络异常"));
    const errorSpy = vi.spyOn(appMessage, "error");
    renderLight(
      <ConfirmDialog open title="删除确认" okText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />,
      { user: "admin" },
    );
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除" }));
    // normalizeError 对非 axios 错误取 String(error)（见 src/shared/api/client.ts），故上屏文案为
    // 此处只校验全局 toast 触发且携带原错误文本，不过度绑定格式细节。
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("网络异常")));
    // 失败后仍打开，供用户重试
    expect(screen.getByText("删除确认")).toBeInTheDocument();
  });

});

interface TableRow {
  id: number;
  name: string;
}

const tableColumns = [
  { title: "编号", dataIndex: "id" as const },
  { title: "名称", dataIndex: "name" as const },
];

const tableRows: TableRow[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: `第${i + 1}行` }));

describe("DataTable：三态一致（加载 / 空 / 有数据）", () => {
  it("后台预挂不提前装配桌面表格，激活后显示最新结果并保留已挂载表格", async () => {
    const table = (active: boolean, label: string) => <DataTable
      preMounted={!active} showHeaderWhileLoading
      columns={[{ title: "名称", dataIndex: "label" }]} pagination={false}
      rows={[{ id: 1, label }]} />;
    const { rerender } = render(table(false, "预挂"));
    expect(screen.queryByRole("table")).toBeNull();
    rerender(table(true, "最新"));
    expect(await screen.findByText("最新")).toBeVisible();
    const mounted = screen.getByRole("table");
    rerender(table(false, "最新"));
    expect(screen.getByRole("table")).toBe(mounted);
  });

  it("桌面明细区分缺值、零金额与空操作位", () => {
    render(<DataTable<{ id: number; amount: string; date: null }>
      desktopDetail
      rows={[{ id: 1, amount: "0.00", date: null }]}
      columns={[
        { title: "金额", dataIndex: "amount" },
        { title: "记录", children: [
          { title: "日期", dataIndex: "date" },
          { title: "备注", render: () => "-" },
        ] },
        { title: "操作", key: "operation", render: () => null },
      ]}
      pagination={false}
    />);
    const row = screen.getByRole("cell", { name: "0.00" }).closest("tr")!;
    expect(within(row).getAllByText("—")).toHaveLength(2);
    expect(row.querySelectorAll(".ui-desktop-detail-empty")).toHaveLength(2);
    expect(within(row).getByText("0.00")).not.toHaveClass("ui-desktop-detail-empty");
    expect(row.lastElementChild).toBeEmptyDOMElement();
  });

  it("手机业务明细可从右侧箭头展开和收起", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    render(<DataTable columns={[{ title: "订单号", dataIndex: "name" }]}
      h5Summary={["name"]} h5ExpandRight rows={[{ id: 1, name: "HS0001" }]}
      expandable={{ expandRowByClick: true, expandedRowRender: () => <span>分润明细内容</span> }}
      page={1} pageSize={10} total={1} onPageChange={() => {}} />);
    const row = screen.getByText("HS0001").closest("tr")!;
    const arrow = within(row).getByRole("button", { name: "展开详情" });
    expect(arrow.closest("td")).toBe(row.lastElementChild);
    await ui.click(arrow);
    expect(screen.getByText("分润明细内容")).toBeVisible();
    expect(within(row).getByRole("button", { name: "收起详情" })).toHaveAttribute("aria-expanded", "true");
    await ui.click(within(row).getByRole("button", { name: "收起详情" }));
    expect(within(row).getByRole("button", { name: "展开详情" })).toHaveAttribute("aria-expanded", "false");
  });

  it("手机单箭头同时展开字段与业务详情，隐藏次要列后仍可查看详情", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const table = (hidden: boolean) => <DataTable
      columns={[{ title: "员工", dataIndex: "name" }, { title: "奖金", dataIndex: "bonus", hidden }]}
      h5Summary={["name"]} h5Details={row => <span>{row.name}的发放记录</span>}
      rows={[{ id: 1, name: "员工甲", bonus: "120.00" }]}
      page={1} pageSize={10} total={1} onPageChange={() => {}} />;
    const { rerender } = render(table(false));
    const row = within(screen.getByText("员工甲").closest("tr")!);
    expect(row.getAllByRole("button")).toHaveLength(1);
    await ui.click(row.getByRole("button", { name: "展开详情" }));
    expect(row.getByText("120.00")).toBeVisible();
    expect(row.getByText("员工甲的发放记录")).toBeVisible();
    await ui.click(row.getByRole("button", { name: "收起详情" }));
    expect(row.queryByText("120.00")).toBeNull();
    expect(row.queryByText("员工甲的发放记录")).toBeNull();
    rerender(table(true));
    await ui.click(screen.getByRole("button", { name: "展开详情" }));
    expect(screen.queryByText("120.00")).toBeNull();
    expect(screen.getByText("员工甲的发放记录")).toBeVisible();
  });

  it("手机摘要保留行操作，次要字段与业务详情可以独立展开", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const onCollect = vi.fn();
    render(<DataTable<{ id: number; detail: { note: string } }>
      columns={[
        { title: "合约号", dataIndex: "id" },
        { title: "备注", dataIndex: ["detail", "note"] },
        { title: "操作", key: "actions", render: (_, row) => <button onClick={() => onCollect(row.id)}>登记收款</button> },
      ]}
      h5Summary={["id", "actions"]} rows={[{ id: 17, detail: { note: "现场结算" } }]}
      expandable={{ expandRowByClick: true, expandedRowRender: () => <span>第 1 期</span> }}
      page={1} pageSize={10} total={1} onPageChange={() => {}}
    />);
    expect(screen.queryByText("现场结算")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "登记收款" }));
    expect(onCollect).toHaveBeenCalledWith(17);
    expect(screen.queryByText("第 1 期")).not.toBeInTheDocument();
    const fieldsToggle = screen.getByRole("button", { name: "更多字段" });
    expect(fieldsToggle).toBeEmptyDOMElement();
    await ui.click(fieldsToggle);
    expect(screen.getByText("现场结算")).toBeVisible();
    expect(screen.queryByText("第 1 期")).not.toBeInTheDocument();
    await ui.click(screen.getByText("17"));
    expect(screen.getByText("第 1 期")).toBeVisible();
  });

  it("手机摘要将折叠字段中的操作放到展开箭头旁", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const onEdit = vi.fn();
    render(<DataTable<{ id: number; note: string }>
      columns={[
        { title: "编号", dataIndex: "id" },
        { title: "备注", dataIndex: "note" },
        { title: "操作", key: "actions", render: () => <button onClick={onEdit}>编辑</button> },
      ]}
      h5Summary={["id"]} rows={[{ id: 17, note: "补充信息" }]}
      page={1} pageSize={10} total={1} onPageChange={() => {}} />);
    const toggle = screen.getByRole("button", { name: "更多字段" });
    const controls = toggle.parentElement!;
    expect(within(controls).getByRole("button", { name: "编辑" })).toBeVisible();
    expect(within(controls).queryByText("操作")).toBeNull();
    await ui.click(within(controls).getByRole("button", { name: "编辑" }));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await ui.click(toggle);
    expect(screen.getByText("补充信息")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(1);
    await ui.click(screen.getByRole("button", { name: "收起字段" }));
    expect(screen.queryByText("补充信息")).toBeNull();
  });

  it("已有数据刷新时保留表格并禁止操作，完成后显示新结果", () => {
    const onPageChange = vi.fn();
    const props = { columns: tableColumns, rows: tableRows, page: 1, pageSize: 10, total: 12, onPageChange };
    const { container, rerender } = render(<DataTable {...props} loading />);
    expect(container.querySelector(".ui-table-loading")).toBeTruthy();
    expect(container.querySelector(".ant-table")).toBeNull();
    rerender(<DataTable {...props} />);
    const table = container.querySelector(".ant-table");
    expect(table).toBeTruthy();

    rerender(<DataTable {...props} rows={[]} loading />);
    expect(container.querySelector(".ant-table")).toBe(table);
    expect(screen.getByRole("status", { name: "正在更新数据" }).querySelector(".anticon-spin")).toBeInTheDocument();
    expect(container.querySelector("[inert]")?.contains(table)).toBe(true);

    rerender(<DataTable {...props} rows={[{ id: 101, name: "新结果" }]} total={1} />);
    expect(container.querySelector(".ant-table")).toBe(table);
    expect(container.querySelector("[inert]")).toBeNull();
    expect(screen.getByText("新结果")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "正在更新数据" })).toBeNull();
  });

  it("配置列宽的桌面分页表从加载到首行保持固定布局，显式滚动仍由调用方控制", () => {
    const props = { controlledPaging: true as const, page: 1, pageSize: 10, total: 12, onPageChange: vi.fn(),
      columns: tableColumns.map(column => ({ ...column, width: 160 })), showHeaderWhileLoading: true };
    const { container, rerender } = render(<DataTable {...props} rows={[]} loading />);
    const widths = () => [...container.querySelectorAll("col")].map(col => col.style.width);
    expect(container.querySelector("table")?.style.tableLayout).toBe("fixed");
    expect(widths()).toEqual(["160px", "160px"]);
    rerender(<DataTable {...props} rows={tableRows} />);
    expect(container.querySelector("table")?.style.tableLayout).toBe("fixed");
    expect(widths()).toEqual(["160px", "160px"]);
    rerender(<DataTable {...props} rows={tableRows} scroll={{ x: "max-content" }} />);
    expect(container.querySelector("table")?.style.width).toBe("max-content");
  });

  it("空表禁用滚动并支持默认和自定义文案", () => {
    const { container, rerender } = render(
      <DataTable
        columns={tableColumns}
        rows={[]}
        page={1}
        pageSize={10}
        total={0}
        scroll={{ x: "max-content", y: 180 }}
        onPageChange={() => {}}
      />,
    );
    expect(container.querySelector(".ant-table-body")).toBeNull();
    expect(container.querySelector(".ui-datatable__empty")).toBeInTheDocument();
    expect(screen.getByText("暂无数据")).toBeInTheDocument();
    rerender(
      <DataTable columns={tableColumns} rows={[]} page={1} pageSize={10} total={0} emptyText="暂无订单" onPageChange={() => {}} />,
    );
    expect(screen.getByText("暂无订单")).toBeInTheDocument();
    const headers = [...container.querySelectorAll("th")].map((header) => header.textContent);
    expect(headers).toContain("编号");
    expect(headers).toContain("名称");
  });

  it("前端分页 pageSize=20 时首屏精确渲染 20 行（非硬编码 10）", () => {
    const big: TableRow[] = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: `R${i + 1}` }));
    const { container } = render(
      <DataTable columns={tableColumns} rows={big} page={1} pageSize={20} total={25} onPageChange={() => {}} />,
    );
    expect(container.querySelectorAll(".ant-table-row").length).toBe(20);
    expect(screen.getByText("R1")).toBeInTheDocument();
    expect(screen.queryByText("R21")).toBeNull(); // 第 21 行在第 2 页
  });
});

describe("DataTable：两种分页模式", () => {
  it("服务端分页（controlledPaging）翻页回调上报 page/pageSize", async () => {
    const onPageChange = vi.fn();
    render(
      <DataTable
        columns={tableColumns}
        rows={tableRows.slice(0, 10)}
        page={1}
        pageSize={10}
        total={12}
        controlledPaging
        onPageChange={onPageChange}
      />,
    );
    const next = document.querySelector(".ant-pagination-next");
    expect(next).toBeTruthy();
    await ui.click(next as Element);
    expect(onPageChange).toHaveBeenCalled();
    expect(onPageChange.mock.calls[0][0]).toBe(2);
  });

  it("前端分页从行数计算总量，省略分页参数也可翻页", async () => {
    render(<DataTable columns={tableColumns} rows={tableRows} />);
    const next = document.querySelector(".ant-pagination-next");
    expect(next).toBeTruthy();
    expect(screen.queryByText("第11行")).toBeNull();
    await ui.click(next as Element);
    expect(await screen.findByText("第11行")).toBeInTheDocument();
  });

  it("排序条件变化时前端分页回到首页", async () => {
    const onPageChange = vi.fn();
    const { rerender } = render(
      <DataTable columns={tableColumns} rows={tableRows} page={1} pageSize={10} total={12} onPageChange={onPageChange} resetKey="desc" />,
    );
    await ui.click(document.querySelector(".ant-pagination-next") as Element);
    expect(await screen.findByText("第11行")).toBeInTheDocument();
    rerender(<DataTable columns={tableColumns} rows={[...tableRows].reverse()} page={1} pageSize={10} total={12} onPageChange={onPageChange} resetKey="asc" />);
    expect(await screen.findByText("第3行")).toBeInTheDocument();
    expect(screen.queryByText("第1行")).toBeNull();
  });

});

it("桌面列配置为空时先显示加载，再提示配置可见列", () => {
  const table = (loading: boolean) => <DataTable columns={[]} rows={[]} loading={loading}
    page={1} pageSize={10} total={0} onPageChange={vi.fn()} emptyText="暂无订单" />;
  const { rerender } = render(table(true));
  expect(screen.getByRole("status", { name: "正在加载数据" })).toBeInTheDocument();
  expect(screen.queryByText("当前没有可显示的列")).toBeNull();
  rerender(table(false));
  expect(screen.getByRole("status")).toHaveTextContent("当前没有可显示的列");
  expect(screen.queryByText("暂无订单")).toBeNull();
});

describe("手机详情内容", () => {
  it("加载、失败与未找到互斥，无权限时不提供重试，刷新失败保留已有详情", async () => {
    const retry = vi.fn();
    const view = (loading: boolean, error?: { message: string; code?: string }, ready = false) => (
      <H5DetailContent loadingLabel="正在加载库存详情" loading={loading} error={error}
        onRetry={retry} emptyText="未找到这条库存">
        {ready && <span>库存编号 KU_00001</span>}
      </H5DetailContent>
    );
    const { rerender } = render(view(true, { message: "上次失败" }));
    expect(screen.getByRole("status", { name: "正在加载库存详情" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(view(false, { message: "不可查看", code: "PERMISSION_DENIED" }));
    expect(screen.getByRole("alert")).toHaveTextContent("不可查看");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("未找到这条库存")).toBeNull();
    rerender(view(false, { message: "刷新失败" }, true));
    expect(screen.getByText("库存编号 KU_00001")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(retry).toHaveBeenCalledOnce();
    rerender(view(false));
    expect(screen.getByRole("status")).toHaveTextContent("未找到这条库存");
  });

  it("订单执行详情失败只重试该部分，保留订单摘要", async () => {
    const retryOrder = vi.fn();
    const retryExecution = vi.fn();
    render(<H5DetailContent loadingLabel="正在加载订单详情" loading={false} onRetry={retryOrder}>
      <span>订单摘要 HS0012</span>
      <H5DetailContent loadingLabel="正在加载订单详情" loading={false}
        error={{ message: "订单执行详情加载失败" }} onRetry={retryExecution} />
    </H5DetailContent>);
    expect(screen.getByText("订单摘要 HS0012")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(retryExecution).toHaveBeenCalledOnce();
    expect(retryOrder).not.toHaveBeenCalled();
  });
});

describe("手机台账卡片", () => {
  it("手机未知总数时只显示当前页，首尾页和加载中限制翻页", async () => {
    const change = vi.fn();
    const steps = (current: number, hasNext: boolean, disabled = false) =>
      <H5PageSteps current={current} hasNext={hasNext} disabled={disabled} onChange={change} />;
    const { rerender } = render(steps(1, true));
    const prev = screen.getByRole("button", { name: "上一页" });
    const next = screen.getByRole("button", { name: "下一页" });
    expect(prev).toBeDisabled();
    await ui.click(next);
    expect(change).toHaveBeenCalledWith(2);
    rerender(steps(2, true, true));
    expect(prev).toBeDisabled();
    expect(next).toBeDisabled();
    rerender(steps(2, false));
    expect(screen.getByText("第 2 页")).toBeVisible();
    expect(screen.queryByText(/共.*条/)).toBeNull();
    expect(next).toBeDisabled();
    await ui.click(prev);
    expect(change).toHaveBeenLastCalledWith(1);
  });

  it("加载、失败和空状态互斥，无重试入口时不显示按钮", () => {
    const list = (loading: boolean, errorText?: string) => (
      <H5CardList rows={[]} loading={loading} errorText={errorText} emptyText="暂无记录"
        page={1} pageSize={2} total={0} onPageChange={vi.fn()}>
        {() => null}
      </H5CardList>
    );
    const { rerender } = render(list(true, "连接失败"));
    expect(screen.getByRole("status", { name: "正在加载" })).toBeInTheDocument();
    expect(screen.queryByText("连接失败")).toBeNull();
    expect(screen.queryByText("暂无记录")).toBeNull();
    rerender(list(false, "连接失败"));
    expect(screen.getByRole("alert")).toHaveTextContent("连接失败");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("暂无记录")).toBeNull();
    rerender(list(false));
    expect(screen.getByRole("status")).toHaveTextContent("暂无记录");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("手机卡片与表格显示完整总数，翻页传递当前每页条数，刷新时禁止重复翻页", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const change = vi.fn();
    const paging = { page: 1, pageSize: 20, total: 1234, onPageChange: change };
    const cards = (loading: boolean) => <H5CardList {...paging} rows={["HS0012"]} loading={loading} emptyText="无记录">
      {id => <span key={id}>{id}</span>}
    </H5CardList>;
    const { container, rerender } = render(cards(false));
    const next = () => container.querySelector<HTMLButtonElement>(".ant-pagination-next button")!;
    expect(screen.getByText("共 1234 条")).toBeVisible();
    await ui.click(next());
    expect(change).toHaveBeenCalledWith(2, 20);
    rerender(cards(true));
    expect(next()).toBeDisabled();
    rerender(<DataTable {...paging} controlledPaging columns={tableColumns} rows={tableRows} />);
    expect(screen.getByText("共 1234 条")).toBeVisible();
    await ui.click(next());
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith(2, 20);
    rerender(<DataTable {...paging} columns={tableColumns} rows={tableRows} pagination={false} />);
    expect(container.querySelector(".ant-pagination")).toBeNull();
  });

  it("翻页后仅在新卡片到达且首行已滚出视口时定位，返回和刷新不跳动", async () => {
    const first = ["HS0001"];
    const second = ["HS0002"];
    const cards = (page: number, rows: string[], loading = false) =>
      <H5CardList rows={rows} loading={loading} emptyText="无记录" page={page} pageSize={1} total={3} onPageChange={vi.fn()}>
        {id => <span key={id}>{id}</span>}
      </H5CardList>;
    const { container, rerender } = render(cards(1, first));
    const list = container.querySelector<HTMLElement>(".h5-card-list")!;
    const scroll = vi.fn();
    list.scrollIntoView = scroll;
    list.style.scrollMarginBlockStart = "72px";
    const rect = vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -338, 320, 900));
    await ui.click(container.querySelector<HTMLButtonElement>(".ant-pagination-next button")!);
    rerender(cards(2, first, true));
    expect(scroll).not.toHaveBeenCalled();
    rerender(cards(2, second));
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(cards(2, [...second]));
    rerender(cards(1, first));
    expect(scroll).toHaveBeenCalledTimes(1);
    rect.mockReturnValue(new DOMRect(0, 57, 320, 600));
    await ui.click(container.querySelector<HTMLButtonElement>(".ant-pagination-next button")!);
    rerender(cards(2, second));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll).toHaveBeenLastCalledWith({ block: "start", behavior: "instant" });
    rerender(cards(1, first));
    rect.mockReturnValue(new DOMRect(0, 80, 320, 600));
    await ui.click(container.querySelector<HTMLButtonElement>(".ant-pagination-next button")!);
    rerender(cards(2, second));
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it.each(["清空旧行", "保留旧行"])("翻页失败%s时不滚动，后续刷新不继承定位", async mode => {
    const first = ["HS0001"];
    const cards = (page: number, rows: string[], loading = false) =>
      <H5CardList rows={rows} loading={loading} emptyText="无记录" page={page} pageSize={1} total={3} onPageChange={vi.fn()}>
        {id => <span key={id}>{id}</span>}
      </H5CardList>;
    const { container, rerender } = render(cards(1, first));
    const list = container.querySelector<HTMLElement>(".h5-card-list")!;
    const scroll = vi.fn();
    list.scrollIntoView = scroll;
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -338, 320, 900));
    await ui.click(container.querySelector<HTMLButtonElement>(".ant-pagination-next button")!);
    rerender(cards(2, first, true));
    rerender(cards(2, mode === "保留旧行" ? first : []));
    expect(scroll).not.toHaveBeenCalled();
    rerender(cards(2, ["HS0002"]));
    expect(scroll).not.toHaveBeenCalled();
  });

  it("刷新时保留旧卡片并暂停打开，加载失败仅提供重试", async () => {
    const open = vi.fn();
    const reload = vi.fn();
    const list = (loading: boolean, errorText?: string) => (
      <H5CardList rows={["HS0012"]} loading={loading} label="台账" errorText={errorText} emptyText="暂无数据"
        page={1} pageSize={10} total={1} onPageChange={vi.fn()} onReload={reload}>
        {id => <H5CardButton key={id} className="record" loading={loading} onOpen={open}>{id}</H5CardButton>}
      </H5CardList>
    );
    const { rerender } = render(list(true));
    const entry = screen.getByRole("button", { name: "HS0012" });
    expect(entry).toBeDisabled();
    fireEvent.click(entry);
    expect(open).not.toHaveBeenCalled();
    rerender(list(false));
    await ui.click(entry);
    expect(open).toHaveBeenCalledOnce();
    rerender(list(false, "数据不可用"));
    expect(screen.queryByText("HS0012")).toBeNull();
    expect(screen.queryByText("暂无数据")).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("详情按配置顺序展示分组字段，保留零值、自定义渲染和空值占位", () => {
    const row = { name: "长账号", amount: 0, meta: { code: "HS0012" } };
    const fields: ColumnsType<typeof row> = [
      { key: "group", title: "信息", children: [
        { key: "no", dataIndex: ["meta", "code"], title: "编号" },
        { key: "name", title: "账号" },
        { key: "amount", title: "金额", dataIndex: "amount" },
      ] },
      { key: "missing", title: "备注", dataIndex: "missing" },
      { key: "custom", title: "标签", render: () => ({ children: <strong>自定义</strong> }) },
      { key: "secret", title: "隐藏", hidden: true, render: () => "保密" },
    ];
    const { container } = render(<H5LedgerSummary columns={fields} row={row} />);
    expect(Array.from(container.querySelectorAll("dt"), node => node.textContent)).toEqual(["编号", "账号", "金额", "备注", "标签"]);
    expect(Array.from(container.querySelectorAll("dd"), node => node.textContent)).toEqual(["HS0012", "长账号", "0", "—", "自定义"]);
  });

  it("隐藏的操作和排除的摘要字段都不执行渲染", () => {
    const action = vi.fn(() => "编辑");
    const fields: ColumnsType<{ id: number }> = [
      { key: "actions", hidden: true, title: "操作", render: action },
      { key: "id", title: "编号", render: action },
    ];
    const row = { id: 1 };
    render(<H5LedgerSummary columns={fields} row={row} exclude={["id"]} />);
    expect(renderLedgerActions(fields, row)).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });
});

it("图表首屏不强制测宽，刷新只复用同宽实测高度", () => {
  let resize!: ResizeObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get");
  try {
    const panel = (loading: boolean) => <ChartRegion loading={loading} height={199}><div /></ChartRegion>;
    const { container, rerender, unmount } = render(panel(true));
    const height = () => (container.firstChild as HTMLElement).style.getPropertyValue("--chart-loading-height");
    const measure = (inlineSize: number) => resize([{ borderBoxSize: [{ inlineSize, blockSize: 246 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    expect(height()).toBe("199px");
    rerender(panel(false));
    measure(720);
    rerender(panel(true));
    measure(720);
    expect(height()).toBe("246px");
    measure(390);
    expect(height()).toBe("199px");
    expect(width).not.toHaveBeenCalled();
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
  } finally {
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});
