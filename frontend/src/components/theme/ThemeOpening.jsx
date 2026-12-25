import { useEffect, useRef } from "react";
import Backdrop from "./layers/Backdrop";
import Countdown from "./layers/Countdown";
import Curtain from "./layers/Curtain";
import Fireworks from "./layers/Fireworks";
import Foreground from "./layers/Foreground";
import Santa from "./layers/Santa";
import Title from "./layers/Title";
import { TIMELINES, timelineVars } from "./openingTimeline";
import { playOpening } from "./playOpening";
import "./ThemeOpening.css";

// A short full-screen greeting: curtains part on a scene built from layers, back
// to front. It closes by itself, or on Skip, Esc or a click anywhere.
export default function ThemeOpening({ theme, onDone }) {
  const rootRef = useRef(null);
  const skipRef = useRef(null);
  const scene = theme.opening;
  const timeline = TIMELINES[scene];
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
    <div ref={rootRef} className={`theme-opening theme-opening--${scene}`} role="dialog" aria-modal="true"
      aria-label={theme.text} tabIndex={-1} onClick={onDone}
      style={{ ...timelineVars(timeline), ...(theme.accentColor && { "--to-accent": theme.accentColor }) }}>
      <div className="to-stage" aria-hidden="true">
        <div className="to-layer"><Backdrop scene={scene} /></div>
        <div className="to-layer">{scene === "christmas" && <Santa />}{scene === "new_year" && <Fireworks accentColor={theme.accentColor} />}</div>
        <div className="to-layer"><Foreground scene={scene} /></div>
      </div>
      <div className="to-layer to-layer--title"><Title text={theme.text} scene={scene} /></div>
      <div className="to-layer" aria-hidden="true"><Curtain scene={scene} /></div>
      {scene === "new_year" && <div className="to-layer" aria-hidden="true"><Countdown /></div>}
      <button ref={skipRef} type="button" className="to-skip" onClick={onDone}>Skip</button>
    </div>
  );
}
