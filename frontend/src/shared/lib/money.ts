/**
 * 前端金额运算的**唯一入口**：一律换算成整数「分」再算，禁止直接对元做浮点加减乘除。
 *
 * 为什么不直接用 Number：`0.1 + 0.2 = 0.30000000000000004`、`1.005 * 100 = 100.49999999999999`，
 * 累加几笔费用就会在末位漂移，展示层再 `toFixed(2)` 只能把错误四舍五入得"看起来对"。
 *
 * 职责边界：这里只做**输入期**的本地换算（表单还没提交，后端拿不到值）。
 * 凡数据已经落库、或后端能算出来的派生值（合计、剩余、可冲销额、余额等），
 * 一律走后端字段，不在前端重算。
 */

/** 校验接口返回的十进制字符串，不转换为浮点数。 */
export function isDecimalString(value: unknown): value is string {
  return typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value);
}

/** 校验最多两位小数的金额字符串。 */
export function isMoneyString(value: unknown): value is string {
  return isDecimalString(value) && (value.split(".")[1]?.length ?? 0) <= 2;
}

/** 元 → 分。非数字返回 NaN，由调用方判空（不要静默当 0，否则错误输入会被吞掉）。 */
export function toCents(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return Number.NaN;
  // 先 `×100` 再去掉浮点尾巴再取整：直接 Math.round(1.005 * 100) 会因
  // 100.49999999999999 退到 100（少 1 分）。toFixed(4) 只用来抹掉尾数噪声。
  const absoluteCents = Math.round(Number((Math.abs(numeric) * 100).toFixed(4)));
  return numeric < 0 && absoluteCents !== 0 ? -absoluteCents : absoluteCents;
}

/** 十进制字符串按分四舍五入，单独保留符号以兼容负数舍入成零时的展示。 */
export function decimalCents(value: string) {
  const match = value.trim().match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? "";
  let cents = BigInt(match[2] ?? "0") * 100n + BigInt((fraction + "00").slice(0, 2));
  const roundUp = fraction[2] >= "5";
  if (roundUp) cents += 1n;
  return { negative: match[1] === "-", cents };
}

/** 多笔金额（元）求和，返回 2 位小数字符串；字符串金额不经过浮点数。 */
export function sumMoney(values: Array<unknown>): string {
  const total = values.reduce<bigint>((sum, value) => {
    if (typeof value !== "string" && typeof value !== "number") return sum;
    const parsed = decimalCents(String(value));
    if (!parsed) {
      const cents = toCents(value);
      return Number.isSafeInteger(cents) ? sum + BigInt(cents) : sum;
    }
    return sum + (parsed.negative ? -parsed.cents : parsed.cents);
  }, 0n);
  return formatHundredths(total);
}

/** 金额或比例输入最多两位小数，超精度时拒绝换算。 */
export function hundredths(value: string): bigint | null {
  const text = value.trim();
  if (!isMoneyString(text)) return null;
  const parsed = decimalCents(text);
  if (!parsed) return null;
  return parsed.negative ? -parsed.cents : parsed.cents;
}

export function formatHundredths(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

/** 比较非负十进制金额；格式无效时返回 null。 */
export function compareMoney(left: string, right: string): number | null {
  const parts = (value: string) => {
    const match = value.trim().match(/^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/);
    return match ? { integer: (match[1] ?? "0").replace(/^0+/, "") || "0", fraction: (match[2] ?? match[3] ?? "").replace(/0+$/, "") } : null;
  };
  const a = parts(left);
  const b = parts(right);
  if (!a || !b) return null;
  if (a.integer.length !== b.integer.length) return a.integer.length > b.integer.length ? 1 : -1;
  if (a.integer !== b.integer) return a.integer > b.integer ? 1 : -1;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const leftFraction = a.fraction.padEnd(width, "0");
  const rightFraction = b.fraction.padEnd(width, "0");
  return leftFraction === rightFraction ? 0 : leftFraction > rightFraction ? 1 : -1;
}
