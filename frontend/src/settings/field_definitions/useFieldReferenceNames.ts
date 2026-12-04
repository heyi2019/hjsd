import { gameTypesApi } from "../../shared/api/misc.api";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSettingsResource } from "../../shared/state/useSettingsResource";

const loadGameNames = async () => (await gameTypesApi.list({ include_inactive: false })).map((item) => item.name);

function useDictionaryNames(code: string) {
  const { options, loading, error, retry } = useOptionSetResource(code);
  return { data: options?.map((item) => item.label) ?? null, options: options ?? [], loading, error, reload: retry };
}

export function useFieldReferenceNames() {
  const gameTypeNames = useSettingsResource(loadGameNames);
  const intermediaryPlatformNames = useDictionaryNames("INTERMEDIARY_PLATFORM");
  const intermediaryTypeNames = useDictionaryNames("INTERMEDIARY_TYPE");
  const compensationTypeNames = useDictionaryNames("COMPENSATION_TYPE");
  useReferenceRefresh("gameTypes", gameTypeNames.reload);
  return { gameTypeNames, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames };
}
