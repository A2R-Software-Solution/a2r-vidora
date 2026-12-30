import { useRef, useState } from "react";
import DraftInput from "./DraftInput";
import { parseTime } from "../../utils/audioMerge";
import { formatTime } from "../../utils/formatTime";
import { MAX_CLIP_SECONDS, MIN_CLIP_SECONDS, moveEdge, moveRange, rangeSeconds, sameRange, trimWindow } from "../../utils/reelTimeline";

const HOW_FAR = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5, Home: -Infinity, End: Infinity };
const NAMES = { start: "Start", end: "End" };
const wholeTime = (text) => { const seconds = parseTime(text); return seconds == null ? null : Math.round(seconds); };

// Chooses the clip's part of the video. Dragging only moves the picture here;
// onChange(range, edge) runs on release, so nothing is fetched while dragging.
export default function TrimControl({ range, videoDuration, disabled, playhead, onChange, children }) {
  const [view, setView] = useState(() => trimWindow(null, range, videoDuration));
  const [drag, setDrag] = useState(null);
  const [message, setMessage] = useState("");
  const track = useRef(null);
  const grabbed = useRef(null);

  const fitting = trimWindow(view, range, videoDuration);
  if (fitting !== view && !drag) setView(fitting);

  const shown = drag || range;
  const percent = (seconds) => `${Math.min(100, Math.max(0, ((seconds - view.start) / (view.end - view.start)) * 100))}%`;
  const commit = (next, edge) => { setMessage(""); if (!sameRange(next, range)) onChange(next, edge); };

  const secondsAt = (event) => {
    const box = track.current.getBoundingClientRect();
    return view.start + ((event.clientX - box.left) / box.width) * (view.end - view.start);
  };
  const grab = (event) => {
    const { edge } = event.currentTarget.dataset;
    if (disabled || event.button > 0 || grabbed.current) return;
    // Keep the distance between the finger and the edge, so a touch doesn't move it.
    grabbed.current = { edge, pointer: event.pointerId, offset: secondsAt(event) - (edge === "end" ? range.end_time : range.start_time), next: range };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag(range);
  };
  const move = (event) => {
    const held = grabbed.current;
    if (!held || held.pointer !== event.pointerId) return;
    const at = Math.min(view.end, Math.max(view.start, secondsAt(event) - held.offset));
    held.next = held.edge === "clip" ? moveRange(range, Math.min(at, view.end - rangeSeconds(range)), videoDuration) : moveEdge(range, held.edge, at, videoDuration);
    setDrag(held.next);
  };
  const release = (event) => {
    const held = grabbed.current;
    if (!held || held.pointer !== event.pointerId) return;
    grabbed.current = null;
    setDrag(null);
    if (event.type !== "pointercancel") commit(held.next, held.edge);
  };

  const nudge = (edge, seconds) => commit(moveEdge(range, edge, (edge === "start" ? range.start_time : range.end_time) + seconds, videoDuration), edge);
  const onKeyDown = (edge) => (event) => {
    const seconds = HOW_FAR[event.key];
    if (seconds == null || disabled || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    // Home and End go as far as the other edge allows.
    nudge(edge, Number.isFinite(seconds) ? seconds : Math.sign(seconds) * 2 * MAX_CLIP_SECONDS);
  };

  const handle = (edge) => {
    const at = edge === "start" ? shown.start_time : shown.end_time;
    const limit = (seconds) => { const next = moveEdge(shown, edge, at + seconds, videoDuration); return edge === "start" ? next.start_time : next.end_time; };
    return <div className={`re-trim-handle re-trim-handle--${edge}`} role="slider" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined}
      aria-label={`Clip ${edge}`} aria-orientation="horizontal" aria-valuenow={at} aria-valuetext={`${formatTime(at)}, clip is ${rangeSeconds(shown)} seconds`}
      aria-valuemin={limit(-2 * MAX_CLIP_SECONDS)} aria-valuemax={limit(2 * MAX_CLIP_SECONDS)}
      style={{ left: percent(at) }} onKeyDown={onKeyDown(edge)}
      data-edge={edge} onPointerDown={grab} onPointerMove={move} onPointerUp={release} onPointerCancel={release}><span /></div>;
  };
  const field = (edge) => {
    const at = edge === "start" ? shown.start_time : shown.end_time;
    return <div className="re-trim-field" role="group" aria-label={`Clip ${edge}`}>
      <span aria-hidden="true">{NAMES[edge]}</span>
      <button type="button" onClick={() => nudge(edge, -1)} disabled={disabled} aria-label={`${NAMES[edge]} 1 second earlier`}>−1s</button>
      <DraftInput value={at} format={formatTime} parse={wholeTime} disabled={disabled} aria-label={`${NAMES[edge]} time (minutes:seconds)`}
        onFocus={() => setMessage("")} onInvalid={() => setMessage("Type a time like 1:23 or 1:02:03.")}
        onCommit={(seconds) => commit(moveEdge(range, edge, seconds, videoDuration, { carry: true }), edge)} />
      <button type="button" onClick={() => nudge(edge, 1)} disabled={disabled} aria-label={`${NAMES[edge]} 1 second later`}>+1s</button>
    </div>;
  };

  return <section className="re-trim" aria-label="Trim the clip">
    <div className="re-trim-head"><h3>Trim</h3>
      <p><b>{rangeSeconds(shown)} s</b> · {MIN_CLIP_SECONDS} to {MAX_CLIP_SECONDS} s allowed</p></div>
    <div className={`re-trim-track${disabled ? " is-disabled" : ""}`} ref={track}>
      <div className="re-trim-clip" style={{ left: percent(shown.start_time), right: `calc(100% - ${percent(shown.end_time)})` }}
        data-edge="clip" onPointerDown={grab} onPointerMove={move} onPointerUp={release} onPointerCancel={release} />
      {!drag && playhead != null && <i className="re-trim-playhead" style={{ left: percent(playhead) }} />}
      {handle("start")}{handle("end")}
    </div>
    <div className="re-trim-scale" aria-hidden="true"><span>{formatTime(view.start)}</span><span>{formatTime(view.end)}</span></div>
    <div className="re-trim-fields">{field("start")}{field("end")}</div>
    {message && <p className="re-error re-trim-message" role="alert">{message}</p>}
    {children}
  </section>;
}
