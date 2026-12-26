/** 使用整表位置，不能用分页后的行号。重复键沿用首次出现的位置。 */
export function columnPositions(rows: readonly { key: string }[]): ReadonlyMap<string, number> {
  const positions = new Map<string, number>();
  rows.forEach(({ key }, index) => {
    if (!positions.has(key)) positions.set(key, index);
  });
  return positions;
}
