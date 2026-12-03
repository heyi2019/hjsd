import { useEffect, useMemo, useState } from "react";

export function useMobileViewport(enabled = true) {
  const viewport = useMemo(() => enabled ? window.matchMedia(
    "(max-width: 640px), (orientation: landscape) and (pointer: coarse) and (max-height: 500px)",
  ) : null, [enabled]);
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
