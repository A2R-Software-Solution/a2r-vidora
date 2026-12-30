// A moment named in an answer: plays the video from there.
export default function TimestampChip({ text, start, onSeek }) {
  return <button type="button" className="answer-time" title={`Play from ${text}`} onClick={() => onSeek?.(start)}>{text}</button>;
}
