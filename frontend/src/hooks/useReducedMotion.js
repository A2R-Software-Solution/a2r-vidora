import { useSyncExternalStore } from "react";

const query = () => window.matchMedia("(prefers-reduced-motion: reduce)");

function subscribe(listener) {
  const media = query();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

// Whether the visitor asked their device for less motion. True while prerendering.
export const useReducedMotion = () => useSyncExternalStore(subscribe, () => query().matches, () => true);
