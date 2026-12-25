// Stops a second click from repeating an action that has just succeeded. The
// server's rate limits count requests, so they let a double click through.
export function createCooldown(milliseconds, now = Date.now) {
  const until = new Map();
  return {
    start: (key) => { until.set(key, now() + milliseconds); },
    // Whole seconds left before the action may be repeated; 0 when it may run now.
    secondsLeft: (key) => {
      const left = (until.get(key) ?? 0) - now();
      if (left > 0) return Math.ceil(left / 1000);
      until.delete(key);
      return 0;
    },
  };
}

export const waitText = (seconds) => {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
};
