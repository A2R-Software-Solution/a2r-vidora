// Scrolls to a result once it is ready. It waits while the visitor is typing,
// clicking, dragging or scrolling, or is in another tab, so the page never moves under them.
const IDLE_MS = 1500;
const CHECK_MS = 300;
const GIVE_UP_MS = 30000;
const ACTIVITY = ["keydown", "pointerdown", "pointerup", "wheel", "touchmove"];

// find: returns the element, looked up at the last moment. Returns a cancel function.
export function revealWhenIdle(find, { block = "center", win = window, now = Date.now } = {}) {
  const doc = win.document;
  let lastActive = now() - IDLE_MS;
  let waited = 0;
  let pressed = false;
  const onActivity = (event) => {
    lastActive = now();
    if (event.type === "pointerdown") pressed = true;
    if (event.type === "pointerup" || event.type === "touchmove") pressed = false;
  };
  const stop = () => {
    win.clearInterval(timer);
    ACTIVITY.forEach((name) => win.removeEventListener(name, onActivity, true));
  };
  const check = () => {
    if (doc.hidden) return;
    waited += CHECK_MS;
    if (waited > GIVE_UP_MS) { stop(); return; }
    if (pressed || now() - lastActive < IDLE_MS) return;
    stop();
    const element = find();
    // Hidden (another page of the app is open): leave the visitor where they are.
    if (!element?.getClientRects().length) return;
    const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: calm ? "auto" : "smooth", block });
  };
  ACTIVITY.forEach((name) => win.addEventListener(name, onActivity, { capture: true, passive: true }));
  const timer = win.setInterval(check, CHECK_MS);
  return stop;
}

// The first job that was pending in the last list and is completed in this one.
export const justCompleted = (pendingIds, items) =>
  items.find((item) => item.status === "completed" && pendingIds.has(item.id));
