/** 当前列表按最宽一行预留按钮及间距，之后仍由列表偏好覆盖默认列宽。 */
export function actionColumnWidth<Row>(
  rows: readonly Row[],
  buttons: (row: Row) => (number | false)[],
  // 普通表格左右各 16px，按钮间隔 8px。密集台账按自己的样式传入。
  { gap = 8, padding = 16 } = {},
) {
  return rows.reduce((width, row) => {
    const sizes = buttons(row).filter((size): size is number => size !== false);
    const content = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, sizes.length - 1);
    return Math.max(width, content + padding * 2 + 4);
  }, 80);
}
