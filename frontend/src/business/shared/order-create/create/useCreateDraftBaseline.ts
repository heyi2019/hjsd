import { useRef } from "react";

/** Tracks the initial form values separately from edits made by the user. */
export function useCreateDraftBaseline() {
  const baseline = useRef<Record<string, unknown>>({});
  const formInitialized = useRef(false);
  const poolInitialized = useRef(false);
  const userChanged = useRef(false);

  return {
    formInitialized,
    poolInitialized,
    reset() {
      formInitialized.current = false;
      poolInitialized.current = false;
      userChanged.current = false;
      baseline.current = {};
    },
    initialize(values: Record<string, unknown>) {
      baseline.current = values;
      formInitialized.current = true;
    },
    addDefaults(values: Record<string, unknown>) {
      baseline.current = { ...baseline.current, ...values };
    },
    markChanged() { userChanged.current = true; },
    isDirty(values: Record<string, unknown>) {
      return userChanged.current && JSON.stringify(values) !== JSON.stringify(baseline.current);
    },
  };
}
