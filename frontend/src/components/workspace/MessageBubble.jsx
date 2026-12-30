import { memo, useEffect, useMemo, useRef, useState } from "react";
import { parseAnswer, plainAnswer } from "../../utils/answerFormat";
import TimestampChip from "./TimestampChip";
import "./ChatPanel.css";

const NOTES = {
  stopped: "You stopped this answer.",
  interrupted: "The connection was lost, so this answer may be incomplete.",
};

function Inline({ parts, onSeek }) {
  return parts.map((part, index) => {
    if (part.type === "bold") return <strong key={index}><Inline parts={part.children} onSeek={onSeek} /></strong>;
    if (part.type === "page" && onSeek) return <button key={index} type="button" className="answer-time" title={`Open page ${part.page}`} onClick={() => onSeek(part.page)}>{part.text}</button>;
    if (part.type === "time" && onSeek) return <TimestampChip key={index} text={part.text} start={part.start} onSeek={onSeek} />;
    return part.text;
  });
}

function Lines({ lines, onSeek }) {
  return lines.map((parts, index) => <span key={index}>{index > 0 && <br />}<Inline parts={parts} onSeek={onSeek} /></span>);
}

function Block({ block, onSeek }) {
  if (block.type === "ul" || block.type === "ol") {
    const List = block.type;
    return <List start={block.start}>{block.items.map((item, index) => <li key={index}><Lines lines={item.lines} onSeek={onSeek} /></li>)}</List>;
  }
  return <p className={block.type === "heading" ? "answer-heading" : undefined}><Lines lines={block.lines} onSeek={onSeek} /></p>;
}

function CopyButton({ text }) {
  const [result, setResult] = useState("");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let next = "Copied";
    // Missing on plain http, and the browser may refuse.
    try { await navigator.clipboard.writeText(plainAnswer(text)); } catch { next = "Couldn’t copy"; }
    clearTimeout(timer.current);
    setResult(next);
    timer.current = setTimeout(() => setResult(""), 2000);
  };
  return <button type="button" className="answer-copy" onClick={copy}>
    <span aria-live="polite">{result || "Copy"}</span><span className="sr-only"> answer</span>
  </button>;
}

// duration: length of the video in seconds, when known. pages: page count of a PDF;
// onSeek then gets a page instead of a second. note: why a finished
// answer is incomplete. Memoised: earlier answers must not render per token.
const MessageBubble = memo(function MessageBubble({ role, text, streaming = false, note, duration, pages, onSeek }) {
  const blocks = useMemo(() => (role === "user" ? null : parseAnswer(text, { duration, pages, streaming })),
    [role, text, duration, pages, streaming]);
  if (role === "user") return <div className="user-msg">{text}</div>;
  return (
    <div className="ai-msg">
      <div className={`answer${streaming ? " answer--streaming" : ""}`}>
        {blocks.map((block, index) => <Block key={index} block={block} onSeek={onSeek} />)}
      </div>
      {note && <p className="answer-note">{NOTES[note]}</p>}
      {!streaming && <CopyButton text={text} />}
    </div>
  );
});

export default MessageBubble;
