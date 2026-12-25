import { useSyncExternalStore } from "react";

// Where the falling snow and the boxes it settles on find each other: the
// effect says how much it snows, and every box adds its pile.
let amount = null; // null: no snow, otherwise "low", "medium" or "high"
const listeners = new Set();
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };

export const piles = new Set();
export function setSnow(next) {
  amount = next;
  listeners.forEach((listener) => listener());
}
// The first render is always "no snow", like the prerendered page.
export const useSnow = () => useSyncExternalStore(subscribe, () => amount, () => null);
