import { useSyncExternalStore } from "react";
import { getPdfLimits } from "../api/documentApi";

// Limits and price of PDF chat, and whether this account may use it. Shared by
// the navbar and the page; null until known.
const OFF = { enabled: false };
let limits = null;
let latestRequest = 0;
const listeners = new Set();

export async function loadPdfLimits() {
  const request = ++latestRequest;
  // An older backend has no /documents: the feature stays hidden.
  const next = await getPdfLimits().then(({ data }) => data, () => OFF);
  if (request !== latestRequest) return;
  limits = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePdfLimits() {
  return useSyncExternalStore(subscribe, () => limits, () => null);
}
