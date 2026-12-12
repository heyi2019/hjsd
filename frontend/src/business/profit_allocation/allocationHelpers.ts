import { formatHundredths, hundredths } from "../../shared/lib/money";

export type AllocationType = "BUY" | "SELL" | "OPERATION" | "COMPANY";
export const ALLOCATION_TYPE_LABEL: Record<AllocationType, string> = {
  BUY: "入库",
  SELL: "售出",
  OPERATION: "运营",
  COMPANY: "公司",
};

export type AllocationFormRow = {
  employee_ids?: number[];
  role?: string;
  allocation_type?: AllocationType | "";
  allocation_rate?: string;
  allocation_amount?: string;
};

export type ActionAllocationCandidates = Record<AllocationType, number[]>;

function roundedDivision(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const dividend = numerator < 0n ? -numerator : numerator;
  const divisor = denominator < 0n ? -denominator : denominator;
  const quotient = dividend / divisor;
  const rounded = quotient + ((dividend % divisor) * 2n >= divisor ? 1n : 0n);
  return negative ? -rounded : rounded;
}

/** 使用后端总利润做输入联动；以整数分计算并与后端一样四舍五入。 */
export function convertAllocationValue(profit: string, direction: "RATE_TO_AMOUNT" | "AMOUNT_TO_RATE", value: string): string | null {
  const base = hundredths(profit);
  const input = hundredths(value);
  if (base === null || input === null) return null;
  if (direction === "RATE_TO_AMOUNT") {
    if (input < 0n || input > 10000n) return null;
    return formatHundredths(roundedDivision(base * input, 10000n));
  }
  if (base === 0n) return null;
  return formatHundredths(roundedDivision(input * 10000n, base));
}

export function buildAllocationOptionGroups<T extends { value: number }>(
  candidates: ActionAllocationCandidates,
  options: T[],
): { BUY: T[]; SELL: T[]; other: T[] } {
  const buyIds = new Set(candidates.BUY);
  const sellIds = new Set(candidates.SELL);
  const groups: { BUY: T[]; SELL: T[]; other: T[] } = { BUY: [], SELL: [], other: [] };
  for (const option of options) {
    const value = option.value;
    if (buyIds.has(value)) groups.BUY.push(option);
    if (sellIds.has(value)) groups.SELL.push(option);
    groups.other.push(option);
  }
  return groups;
}

