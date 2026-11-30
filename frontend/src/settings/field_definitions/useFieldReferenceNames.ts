import { gameTypesApi } from "../../shared/api/misc.api";
import { optionSetsApi } from "../../shared/api/options.api";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSettingsResource } from "../../shared/state/useSettingsResource";

const loadGameNames = async () => (await gameTypesApi.list({ include_inactive: false })).map((item) => item.name);
const loadPlatformNames = async () => ((await optionSetsApi.get("INTERMEDIARY_PLATFORM")).options ?? []).map((item) => item.label);
const loadIntermediaryNames = async () => ((await optionSetsApi.get("INTERMEDIARY_TYPE")).options ?? []).map((item) => item.label);
const loadCompensationNames = async () => ((await optionSetsApi.get("COMPENSATION_TYPE")).options ?? []).map((item) => item.label);

export function useFieldReferenceNames() {
  const gameTypeNames = useSettingsResource(loadGameNames);
  const intermediaryPlatformNames = useSettingsResource(loadPlatformNames);
  const intermediaryTypeNames = useSettingsResource(loadIntermediaryNames);
  const compensationTypeNames = useSettingsResource(loadCompensationNames);
  useReferenceRefresh("gameTypes", gameTypeNames.reload);
  useReferenceRefresh("optionSets", intermediaryPlatformNames.reload);
  useReferenceRefresh("optionSets", intermediaryTypeNames.reload);
  useReferenceRefresh("optionSets", compensationTypeNames.reload);
  return { gameTypeNames, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames };
}
