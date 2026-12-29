import { forwardRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

let receivedProps: Record<string, unknown> = {};

vi.mock("antd", () => ({
  Select: forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => {
    receivedProps = props;
    return <div ref={ref} />;
  }),
}));

import { Select } from "@/shared/ui/Select";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ToolbarMultiSelect } from "@/shared/ui/toolbar/ToolbarMultiSelect";
import { toolbarSelectionWidth } from "@/shared/ui/toolbar/toolbarSelectionWidth";

describe("Select 公共弹层宽度", () => {
  it("工具栏单选按分组内最长选项确定宽度", () => {
    const { rerender } = render(<ToolbarSelect options={[{ label: "分类", options: [{ value: "long", label: "工作室运营支出费用" }] }]} />);
    expect((receivedProps.style as { width: number }).width).toBeGreaterThan(150);
    expect(receivedProps.className).toContain("ui-toolbar-select--long");
    expect(receivedProps).not.toHaveProperty("toolbarLabels");
    rerender(<ToolbarSelect placeholder="请选择" style={{ marginLeft: 8 }} />);
    expect(receivedProps.style).toEqual({ marginLeft: 8, width: 140 });
    expect(receivedProps.className).not.toContain("ui-toolbar-select--long");
    rerender(<ToolbarSelect placeholder="特别长的选项名称需要限制控件宽度" />);
    expect(receivedProps.style).toEqual({ width: 180 });
  });

  it("默认按选项内容展开，避免长选项被触发器宽度截断", () => {
    const { rerender } = render(<Select options={[{ value: "owner", label: "经营中心负责人" }]} />);

    expect(receivedProps.popupMatchSelectWidth).toBe(false);
    const oldPopupPropRemoved: "popupClassName" extends keyof ComponentProps<typeof Select> ? false : true = true;
    expect(oldPopupPropRemoved).toBe(true);
    rerender(<Select popupMatchSelectWidth={true} classNames={{ popup: { root: "custom-popup" } }} />);
    expect(receivedProps.popupMatchSelectWidth).toBe(true);
    expect((receivedProps.classNames as { popup: { root: string } }).popup.root.split(" ")).toEqual(
      expect.arrayContaining(["ui-select-pop", "custom-popup"]),
    );
  });

});


describe("公共下拉配置透传", () => {
  it("多选保留调用方类名及样式，同时继续根据选中项计算宽度", () => {
    render(<ToolbarMultiSelect selectedLabels={["何一"]} className="custom-multi" style={{ marginTop: 8 }} />);
    expect(receivedProps.className).toContain("ui-filter-multi");
    expect(receivedProps.className).toContain("custom-multi");
    expect(receivedProps.className).toContain("ui-select-multiple");
    expect(receivedProps.maxTagCount).toBeUndefined();
    expect(receivedProps.style).toEqual({ marginTop: 8, width: toolbarSelectionWidth(["何一"]) });
    expect(toolbarSelectionWidth([])).toBe(160);
    expect(toolbarSelectionWidth(["何一", "何二"])).toBeGreaterThan(toolbarSelectionWidth(["何一"]));
    expect(toolbarSelectionWidth(["何一", "何二", "何三"])).toBeGreaterThan(toolbarSelectionWidth(["何一", "何二"]));
    expect(toolbarSelectionWidth(["很长的员工姓名", "另一个很长的员工姓名", "第三个员工"])).toBeGreaterThan(240);
  });
});
