import { useMemo } from "react";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";

/** 历史创建人包含停用员工，未匹配时由调用方展示用户名。 */
export function useCreatorOptions() {
  const { employees, settled } = useEmployeeOptions();
  return useMemo(() => {
    const creatorLabels = new Map<string, string>();
    const creatorOptions = settled ? employees.map(({ username, display_name }) => {
      const label = display_name || username;
      if (!creatorLabels.has(username)) creatorLabels.set(username, label);
      return { label, value: username };
    }) : null;
    return { creatorOptions, creatorLabels };
  }, [employees, settled]);
}
