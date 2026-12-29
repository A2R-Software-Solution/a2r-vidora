import { useEffect, useState } from "react";
import { getSiteTheme } from "../api/siteThemeApi";
import { readTheme } from "../utils/siteTheme";

// A server that was asleep needs 10 to 15 seconds for its first answer, sometimes a minute.
const REQUEST_TIMEOUT_MS = 90000;
// After this, or once the visitor has started doing something, an opening would interrupt them.
const OPENING_WINDOW_MS = 4000;
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchmove"];
const MAX_TIMER_MS = 2 ** 31 - 1; // browsers fire longer timers at once

// The live theme, and whether it arrived early enough to play its opening.
// Any failure means no theme: the site never depends on it.
export function useSiteTheme() {
  const [state, setState] = useState({ theme: null, early: false });

  useEffect(() => {
    const controller = new AbortController();
    const started = performance.now();
    let active = false;
    const onActivity = () => { active = true; };
    const stopWatching = () => ACTIVITY.forEach((name) => window.removeEventListener(name, onActivity, true));
    ACTIVITY.forEach((name) => window.addEventListener(name, onActivity, { capture: true, passive: true }));
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    getSiteTheme(controller.signal).then((raw) => {
      const theme = readTheme(raw);
      if (!theme || controller.signal.aborted) return;
      setState({ theme, early: !active && !document.hidden && performance.now() - started < OPENING_WINDOW_MS });
    }).catch(() => {}).finally(() => {
      window.clearTimeout(timeout);
      stopWatching();
    });
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      stopWatching();
    };
  }, []);

  // A tab left open drops the theme when it ends, also after the computer slept.
  const endsAt = state.theme?.endsAt ?? null;
  useEffect(() => {
    if (endsAt === null) return undefined;
    let timer;
    const check = () => {
      window.clearTimeout(timer);
      const left = endsAt - Date.now();
      if (left <= 0) setState({ theme: null, early: false });
      else timer = window.setTimeout(check, Math.min(left, MAX_TIMER_MS));
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [endsAt]);

  return state;
}
