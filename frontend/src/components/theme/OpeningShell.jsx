import { useEffect, useRef } from "react";
import { timelineVars } from "./openingTimeline";
import { playOpening } from "./playOpening";
import "./ThemeOpening.css";

// What every opening shares: a full-screen dialog that plays its timeline and
// closes by itself, or on Skip, Esc or a click anywhere.
export default function OpeningShell({ theme, timeline, onDone, children }) {
  const rootRef = useRef(null);
  const skipRef = useRef(null);
  const { total } = timeline;

  useEffect(() => {
    const before = document.activeElement;
    rootRef.current.focus({ preventScroll: true });
    const stop = playOpening(rootRef.current, total, onDone);
    const onKey = (event) => {
      if (event.key === "Escape") onDone();
      if (event.key === "Tab") { event.preventDefault(); skipRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      stop();
      window.removeEventListener("keydown", onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [total, onDone]);

  return (
    <div ref={rootRef} className={`theme-opening theme-opening--${theme.opening}`} role="dialog" aria-modal="true"
      aria-label={theme.text} tabIndex={-1} onClick={onDone}
      style={{ ...timelineVars(timeline), ...(theme.accentColor && { "--to-accent": theme.accentColor }) }}>
      {children}
      <button ref={skipRef} type="button" className="to-skip" onClick={onDone}>Skip</button>
    </div>
  );
}
