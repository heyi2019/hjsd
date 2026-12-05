import { useOptionSetResource } from "../../../../shared/lib/optionSets";
import { useGameReferences } from "../../../../shared/hooks/useGameReferences";

function useDictionaryNames(code: string) {
  const { options, loading, error, retry } = useOptionSetResource(code);
  return { data: options?.map((item) => item.label) ?? null, options: options ?? [], loading, error, reload: retry };
}

export function useFieldReferenceNames() {
  const games = useGameReferences();
  const gameTypeNames = { data: games.loading || games.error ? null : games.data.filter((item) => item.is_active).map((item) => item.name), loading: games.loading, error: games.error, reload: games.reload };
  const intermediaryPlatformNames = useDictionaryNames("INTERMEDIARY_PLATFORM");
  const intermediaryTypeNames = useDictionaryNames("INTERMEDIARY_TYPE");
  const compensationTypeNames = useDictionaryNames("COMPENSATION_TYPE");
  return { gameTypeNames, games, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames };
}
