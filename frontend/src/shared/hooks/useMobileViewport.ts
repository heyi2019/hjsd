import { useEffect, useState } from "react";

export function useMobileViewport() {
  const [viewport] = useState(() => window.matchMedia(
    "(max-width: 640px), (orientation: landscape) and (pointer: coarse) and (max-height: 500px)",
  ));
  const [mobile, setMobile] = useState(viewport.matches);
  useEffect(() => {
    const sync = () => setMobile(viewport.matches);
    viewport.addEventListener("change", sync);
    sync();
    return () => viewport.removeEventListener("change", sync);
  }, [viewport]);
  return mobile;
}
