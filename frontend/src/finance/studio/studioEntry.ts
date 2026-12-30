import { captureReadScope } from "@/shared/api/client";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { isDecimalString } from "@/shared/lib/money";
import { readListDefaults } from "@/shared/lib/lists/listColumns";
import { createEntryRead } from "@/shared/state/entryRead";

type Query = NonNullable<Parameters<typeof studioExpensesApi.summary>[0]>;
const entry = createEntryRead<Awaited<ReturnType<typeof studioExpensesApi.summary>>>("/funds");
const route = "#/funds?tab=studio-operations";
let sequence = 0;
let preparedSize: number | undefined;

// 仅在确认切换后准备 PC 默认的全部期间、倒序第一页。分页数量来自后台。
export async function prepareStudioEntry() {
  if (window.location.hash !== route) return;
  const id = ++sequence;
  const valid = captureReadScope();
  const key = window.history.state?.key;
  const current = () => valid() && window.location.hash === route && window.history.state?.key === key;
  const { pageSize } = await readListDefaults("STUDIO_CASHFLOW");
  if (id !== sequence || !current()) return;
  preparedSize = pageSize;
  entry.offer(studioExpensesApi.summary({ sort_desc: true, limit: pageSize, offset: 0 }), current);
}

function matches(params: Query) {
  return params.limit === preparedSize && params.offset === 0 && params.sort_desc && !params.category &&
    !params.effective_direction && !params.pool_ids && !params.occurred_from && !params.occurred_to;
}

export function validSummary(result: Awaited<ReturnType<typeof studioExpensesApi.summary>>) {
  return !!result && [result.income, result.expense, result.net].every(isDecimalString)
    && Number.isSafeInteger(result.count) && result.count >= 0 && Array.isArray(result.items);
}

export function peekStudioSummary(params: Query) {
  const result = matches(params) ? entry.peek() : undefined;
  return result && validSummary(result) ? result : undefined;
}

export function readStudioSummary(params: Query) {
  // 组件先开始读取时，取消仍在等待列配置的预读。
  sequence++;
  if (!matches(params)) entry.clear();
  return entry.read(() => studioExpensesApi.summary(params));
}
