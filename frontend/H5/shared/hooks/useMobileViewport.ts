import { useEffect, useMemo, useState } from "react";

const MOBILE_VIEWPORT_QUERY = [
  "(max-width: 640px)",
  "(orientation: landscape) and (pointer: coarse) and (max-height: 500px)",
  "(orientation: landscape) and (pointer: fine) and (hover: none) and (max-height: 500px)",
].join(", ");

export function useMobileViewport(enabled = true) {
  const viewport = useMemo(() => enabled ? window.matchMedia(MOBILE_VIEWPORT_QUERY) : null, [enabled]);
  const [mobile, setMobile] = useState(viewport?.matches ?? false);
  useEffect(() => {
    if (!viewport) return;
    const sync = () => setMobile(viewport.matches);
    viewport.addEventListener("change", sync);
    sync();
    return () => viewport.removeEventListener("change", sync);
  }, [viewport]);
  return enabled && mobile;
}
