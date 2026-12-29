import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import { H5PeriodFilterBar } from "@h5/shared/ui/H5PeriodFilterBar";

function mobileViewport() {
  const media = window.matchMedia("");
  vi.mocked(window.matchMedia).mockImplementation(query => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)"),
  }));
}

describe("列表卡片与筛选", () => {
  it("标题层级和读屏名称独立于计数及右侧操作", () => {
    renderLight(<ListCard title="资料" headingLevel={3} headingLabel="资料列表"
      titleExtra={<span>共 8 条</span>} extra={<button>新增</button>}>内容</ListCard>);
    const title = screen.getByRole("heading", { level: 3, name: "资料列表" });
    expect(title).toHaveTextContent(/^资料$/);
    expect(screen.getByText("共 8 条")).toBeVisible();
    expect(screen.getByRole("button", { name: "新增" })).toBeVisible();
  });

  it("桌面台账将筛选和导出放在同一工具栏", () => {
    renderLight(<DesktopToolbar criteria={<input aria-label="日期" />} tools={<button>导出</button>} />);
    const toolbar = screen.getByRole("textbox", { name: "日期" }).closest(".ui-filter-bar");
    expect(toolbar).toContainElement(screen.getByRole("button", { name: "导出" }));
  });

  it("桌面报表直接展示日期、快捷期间、查询条件与导出", async () => {
    const user = userEvent.setup();
    renderLight(<ListPanelCard title="记录" desktopLayout="report"
      periodControl={<BusinessPeriodPicker state={{
        ready: true, startDay: 1, period: null, error: null, retry: vi.fn(), setPeriod: vi.fn(),
        useCurrentPeriod: vi.fn(), usePreviousPeriod: vi.fn(), useAllPeriods: vi.fn(),
      }} />}
      filters={<select aria-label="分类" />} exportAction={<button>导出</button>}>
      <ListFilterResetButton periodFocus="currentPeriod" label="恢复本期" onReset={vi.fn()} />
      <ListFilterResetButton periodFocus="allPeriods" label="清除日期" onReset={vi.fn()} />
    </ListPanelCard>);
    expect(screen.queryByRole("button", { name: /^筛选/ })).toBeNull();
    const toolbar = within(screen.getByPlaceholderText("开始日期").closest<HTMLElement>(".ui-filter-bar")!);
    for (const name of ["本期", "上期", "全部", "导出"]) {
      expect(toolbar.getByRole("button", { name })).toBeVisible();
    }
    expect(toolbar.getByRole("combobox", { name: "分类" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "恢复本期" }));
    expect(toolbar.getByRole("button", { name: "本期" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "清除日期" }));
    expect(toolbar.getByRole("button", { name: "全部" })).toHaveFocus();
  });

  it("手机同屏多列表独立展开，排序与导出不计入筛选数量", async () => {
    mobileViewport();
    const user = userEvent.setup();
    renderLight(<>
      <ListPanelCard title="记录" showH5Title activeFilterCount={1} filters={<button>分类</button>}
        sortAction={<button>排序</button>} exportAction={<button>导出</button>}>明细</ListPanelCard>
      <H5PeriodFilterBar periodControl={<BusinessPeriodPicker value={null} onChange={vi.fn()} />} />
    </>);
    expect(screen.getByRole("heading", { level: 2, name: "记录" }).closest(".ui-list-card--h5 > .ant-card-head")).toBeVisible();
    const first = screen.getByRole("button", { name: "筛选 · 1", expanded: false });
    const second = screen.getByRole("button", { name: "筛选", expanded: false });
    await user.click(first);
    await user.click(screen.getByRole("button", { name: "排序" }));
    expect(first).toHaveAccessibleName("筛选 · 1");
    expect(screen.getByRole("button", { name: "导出" })).toBeVisible();
    expect(screen.queryByPlaceholderText("开始日期")).toBeNull();
    await user.click(second);
    expect(first.getAttribute("aria-controls")).not.toBe(second.getAttribute("aria-controls"));
    await user.click(first);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "分类" })).toBeNull();
    expect(screen.getByPlaceholderText("开始日期")).toBeVisible();
  });
});
