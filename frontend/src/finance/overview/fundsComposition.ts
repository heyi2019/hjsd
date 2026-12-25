import { hundredths } from "@/shared/lib/money";

/** 仅计算资金构成图的占比和起点，金额沿用服务端原值。 */
export function fundsComposition(total: string, items: { label: string; value: string }[]) {
  const base = Number(total);
  const amounts = items.map(item => hundredths(item.value));
  const matchesTotal = amounts.every(amount => amount !== null)
    && amounts.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n) === hundredths(total);
  const showShares = matchesTotal && base > 0 && Number.isFinite(base) && items.every(item => Number(item.value) >= 0);
  let end = 0;
  const slices = items.map(item => {
    const share = showShares ? Number(item.value) / base * 100 : 0;
    const start = end;
    end += share;
    const precisePercent = share > 0 && share < 0.05 ? "<0.1%" : share.toFixed(1) + "%";
    const percent = precisePercent.replace(/\.0%$/, "%");
    return { ...item, share, start, percent, precisePercent };
  });
  return { showShares, slices, matchesTotal };
}
