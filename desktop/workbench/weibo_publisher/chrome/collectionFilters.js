export function gameSystem(game) {
  const match = game?.match(/(?:^|\/)\s*(苹果|iOS|安卓|Android)\s*(QQ|微信)区?\s*(?:\/|$)/i);
  return match ? (/苹果|iOS/i.test(match[1]) ? "i" : "a") + (match[2]==="微信" ? "v" : "q") : "";
}

const hour = 3600000;

// 号库时间按北京时间解释。仅有日期时无法判断最近几小时，保留原值供核对。
export function listedTime(text) {
  const match = String(text||"").trim().match(/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return NaN;
  const [year,month,day,h,m,s] = match.slice(1).map(value => Number(value || 0));
  const date = new Date(Date.UTC(year,month-1,day,h,m,s));
  if (date.getUTCFullYear()!==year || date.getUTCMonth()!==month-1 || date.getUTCDate()!==day ||
      date.getUTCHours()!==h || date.getUTCMinutes()!==m || date.getUTCSeconds()!==s) return NaN;
  return date.getTime()-8*hour;
}

export function formatBeijing(ms, seconds=false) {
  return Number.isFinite(ms) ? new Date(ms+8*hour).toISOString().slice(0,seconds ? 19 : 16).replace("T"," ") : "—";
}

function cents(value) {
  if (typeof value!=="string" || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const [int,frac=""] = value.split(".");
  return BigInt(int+frac.padEnd(2,"0"));
}

// 同一批固定时间基准和筛选范围，避免翻页时边界漂移。
export function collectionFilter({minCost="", maxCost="", system="", within="all", from="", until=""}={}, now=Date.now()) {
  const min = cents(minCost), max = cents(maxCost);
  if ((minCost && min===null) || (maxCost && max===null)) throw new Error("提货价须为非负金额，最多两位小数。");
  if (min!==null && max!==null && min>max) throw new Error("最低提货价不能高于最高提货价。");
  if (!["","iq","aq","iv","av"].includes(system)) throw new Error("请选择有效的系统。");
  if (!["all","24","72","168","custom"].includes(within)) throw new Error("请选择上架时间范围。");
  let start = now-Number(within)*hour, end = now;
  if (within==="custom") {
    start = listedTime(from);
    end = listedTime(until)+59999;
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("请填写完整的上架开始和结束时间。");
    if (start>end) throw new Error("上架开始时间不能晚于结束时间。");
    end = Math.min(end,now);
  }
  return row => {
    if (min!==null || max!==null) {
      const cost = row.warehouse && row.discounted ? cents(row.cost) : null;
      if (!cost || (min!==null && cost<min) || (max!==null && cost>max)) return "price";
    }
    if (system && gameSystem(row.game)!==system) return "system";
    if (within!=="all") {
      const at = listedTime(row.listedAt);
      if (!Number.isFinite(at)) return "unknown";
      if (at<start || at>end) return "time";
    }
    return "";
  };
}
