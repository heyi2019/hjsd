import { useSyncExternalStore } from "react";

const MOBILE_VIEWPORT_QUERY = [
  "(max-width: 640px)",
  "(orientation: landscape) and (pointer: coarse) and (max-height: 500px)",
  "(orientation: landscape) and (pointer: fine) and (hover: none) and (max-height: 500px)",
].join(", ");

let viewport: MediaQueryList | undefined;
const subscribers = new Set<() => void>();
const notify = () => subscribers.forEach(listener => listener());
const desktop = () => false;
const subscribeDisabled = () => () => {};

function getViewport() {
  return viewport ??= window.matchMedia(MOBILE_VIEWPORT_QUERY);
}

function subscribe(listener: () => void) {
  const media = getViewport();
  if (!subscribers.size) media.addEventListener("change", notify);
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) {
      media.removeEventListener("change", notify);
      viewport = undefined;
    }
  };
}

export function useH5Viewport(enabled = true) {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeDisabled,
    enabled ? () => getViewport().matches : desktop,
    desktop,
  );
}
