function toolbarLabelWidth(label: string): number {
  return Array.from(label).reduce((sum, char) => sum + (char.codePointAt(0)! > 255 ? 16 : 8), 0);
}

export function toolbarSelectionWidth(labels: string[]): number {
  const width = labels.reduce((total, label) => total + 36 + toolbarLabelWidth(label), 48);
  return Math.max(120, width);
}

export function toolbarSelectLayout(labels: string[] | undefined, multiple: boolean) {
  if (!labels) return;
  if (multiple) return { width: toolbarSelectionWidth(labels), className: "ui-filter-multi" };
  const width = Math.min(200, Math.max(96, ...labels.map(label => 40 + toolbarLabelWidth(label))));
  return { width, className: width > 140 ? "ui-toolbar-select ui-toolbar-select--long" : "ui-toolbar-select" };
}
