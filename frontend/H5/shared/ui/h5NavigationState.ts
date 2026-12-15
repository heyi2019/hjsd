export function h5ParentState(pathname: string, search = "") {
  return { h5Parent: pathname + search };
}

export function readH5Parent(state: unknown): string | undefined {
  if (state && typeof state === "object" && "h5Parent" in state && typeof state.h5Parent === "string") {
    return state.h5Parent;
  }
}
