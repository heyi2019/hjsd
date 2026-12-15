type ActionSpacing = { gap?: number; padding?: number };

/** 普通表格两侧各 16px，按钮间隔 8px。密集台账可传入自己的间距。 */
export function actionGroupWidth(
  buttons: readonly (number | false)[],
  { gap = 8, padding = 16 }: ActionSpacing = {},
) {
  const sizes = buttons.filter((size): size is number => size !== false);
  const content = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, sizes.length - 1);
  return Math.max(80, content + padding * 2 + 4);
}

/** 当前列表按最宽一行预留按钮及间距，之后仍由列表偏好覆盖默认列宽。 */
export function actionColumnWidth<Row>(
  rows: readonly Row[],
  buttons: (row: Row) => (number | false)[],
  spacing?: ActionSpacing,
) {
  return rows.reduce((width, row) => Math.max(width, actionGroupWidth(buttons(row), spacing)), 80);
}
