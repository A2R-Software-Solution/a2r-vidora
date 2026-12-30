import { useState } from "react";

// A text field whose value counts once the user is done with it (Enter, or leaving
// the field), so half-typed numbers never reach the clip. parse: text -> value, or
// null when unreadable. step: how far the up and down arrows move.
export default function DraftInput({ value, format = String, parse, onCommit, onInvalid, step = 0, ...rest }) {
  const [draft, setDraft] = useState(null);
  const commit = () => {
    if (draft == null) return;
    const next = parse(draft);
    setDraft(null);
    if (next == null) onInvalid?.(); else if (next !== value) onCommit(next);
  };
  const onKeyDown = (event) => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
    if (event.key === "Escape" && draft != null) { event.stopPropagation(); setDraft(null); }
    if (step && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const from = draft == null ? value : parse(draft);
      setDraft(null);
      if (from != null) onCommit(from + (event.key === "ArrowUp" ? step : -step));
    }
  };
  return <input type="text" autoComplete="off" {...rest} value={draft ?? format(value)}
    onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={onKeyDown} />;
}
