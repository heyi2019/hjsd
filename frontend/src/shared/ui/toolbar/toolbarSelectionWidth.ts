import sizes from "./toolbarSizes.json";

function toolbarLabelWidth(label: string): number {
  return Array.from(label).reduce((sum, char) => sum + (char.codePointAt(0)! > 255 ? 16 : 8), 0);
}

export function toolbarSelectionWidth(labels: string[]): number {
  const width = labels.reduce((total, label) => total + 36 + toolbarLabelWidth(label), 48);
  return Math.max(sizes.person, width);
}

export function toolbarSelectLayout(labels: string[] | undefined, multiple: boolean) {
  if (!labels) return;
  if (multiple) return { width: toolbarSelectionWidth(labels), className: "ui-filter-multi" };
  const long = labels.some(label => 40 + toolbarLabelWidth(label) > sizes.select);
  return {
    width: long ? sizes.long : sizes.select,
    className: long ? "ui-toolbar-select ui-toolbar-select--long" : "ui-toolbar-select",
  };
}
