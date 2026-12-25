/** 保留 Router 的历史索引和键，仅补充当前条目的页面状态。 */
export function saveHistoryEntryState<T extends object>(state: T) {
  const entry = window.history.state;
  window.history.replaceState({ ...entry, usr: { ...entry?.usr, ...state } }, "");
}
