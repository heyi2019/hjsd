import { useMemo } from "react";
import type { OrderFormField } from "@/shared/api/types/forms";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { createConditionIndex } from "./conditionIndex";
import { fieldOptionRule, normalizeOptionItems } from "./fieldOptionRules";
import { useFieldReferenceNames } from "./useFieldReferenceNames";

const LEAD_TYPE_FALLBACK: Array<{ value: string; label: string; disabled?: boolean }> = [
  { value: "FIND_ACCOUNT", label: "找号" },
  { value: "SELL_ACCOUNT", label: "卖号" },
  { value: "SPECIFIC_SEARCH", label: "指定搜索" },
];

export function useFieldConditionOptions(activeType: string, rows: OrderFormField[]) {
  const { gameTypeNames, games, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames } = useFieldReferenceNames();
  // 加载期静态兜底：与后端 LeadType 枚举及前端 REQUEST_TYPE_LABEL 一致。
  const leadTypeOptions = useOptionSet("LEAD_TYPE") ?? LEAD_TYPE_FALLBACK;
  // 触发值候选取自依赖字段自身的选项；无选项时允许手输（tags 模式）。
  // 基础候选只保留「当前生效」的选项（过滤停用游戏/渠道与 disabled 字典项）；
  // 被停用/删除的历史触发值统一补回，避免编辑时 tags 显示为游离的原始编码。
  const conditionFor = useMemo(() => createConditionIndex(rows, (field, row) => {
    const source = fieldOptionRule(activeType, field)?.source;
    if (source === "game" || source === "channel") {
      const activeGames = games.data.filter(game => game.is_active);
      return source === "game"
        ? { items: activeGames.map(game => ({ value: game.value, label: game.name })), labelOf: games.gameLabel }
        : { items: activeGames.flatMap(game => game.channel_regions ?? []).map(({ value, label }) => ({ value, label })), labelOf: games.channelLabel };
    }
    if (source === "lead") return { items: leadTypeOptions };
    if (source === "platform") return { items: intermediaryPlatformNames.options };
    if (source === "intermediary") return { items: intermediaryTypeNames.options };
    if (source === "compensation") return { items: compensationTypeNames.options };
    return { items: normalizeOptionItems(row?.options) };
  }), [rows, games.data, games.gameLabel, games.channelLabel, activeType, leadTypeOptions,
    intermediaryPlatformNames.options, intermediaryTypeNames.options, compensationTypeNames.options]);
  return { conditionFor, gameTypeNames, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames };
}
