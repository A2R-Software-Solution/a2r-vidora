import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { askDocumentStream, readDocumentHistory } from "../../api/qaStream";
import { config } from "../../config";
import { useCredits } from "../../hooks/useCredits";
import { useVideoQA } from "../../hooks/useVideoQA";
import { plainAnswer } from "../../utils/answerFormat";
import { requireSignIn } from "../../utils/authGate";
import { documentError } from "../../utils/pdfChat";
import { QUESTIONS_MESSAGE } from "../../utils/videoInput";
import SiteLink from "../common/SiteLink";
import MessageBubble from "../workspace/MessageBubble";

const DOCUMENT = { ask: askDocumentStream, history: readDocumentHistory, describeError: documentError };
const STARTERS = ["What is this document about?", "What are the key points?", "इस PDF की मुख्य बातें क्या हैं?"];
const AT_BOTTOM_PX = 40;

export default function PdfChat({ documentId, pageCount, onPage }) {
  const { messages, pending, finished, fetchHistory, askVideo: ask, stop, historyRead, error } = useVideoQA(documentId, DOCUMENT);
  const credits = useCredits();
  const questionsLeft = credits?.questions_left ?? null; // null: not known, allow asking
  const limitReached = questionsLeft === 0;
  const [question, setQuestion] = useState("");
  useEffect(() => { void fetchHistory(); }, [fetchHistory]);

  // Follow the answer as it grows, unless the reader has scrolled up.
  const boxRef = useRef(null);
  const followRef = useRef(true);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box && followRef.current) box.scrollTop = box.scrollHeight;
  }, [messages, pending]);

  const send = async (text) => {
    const trimmed = text.trim();
    if (!trimmed || pending || limitReached || !requireSignIn()) return;
    setQuestion("");
    followRef.current = true;
    // The hook shows the error; the question comes back to be sent again.
    if (!await ask(trimmed)) setQuestion(trimmed);
  };

  return (
    <section className="chat pdf-chat" aria-label="Chat with this PDF">
      <div className="chat-tabs">
        <span className="chat-tab active">Ask this PDF</span>
        {questionsLeft !== null && <span className="question-counter">{questionsLeft} questions left today</span>}
      </div>
      <div className="messages messages--scroll" ref={boxRef} role="region" aria-label="Questions and answers" tabIndex={0}
        onScroll={({ currentTarget: box }) => { followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < AT_BOTTOM_PX; }}>
        {messages.map((message) => (
          <div className="chat-exchange" key={message.id}>
            <MessageBubble role="user" text={message.question} />
            <MessageBubble role="ai" text={message.answer} note={message.note} pages={pageCount} onSeek={onPage} />
          </div>
        ))}
        {pending && <div className="chat-exchange">
          <MessageBubble role="user" text={pending.question} />
          {pending.text ? <MessageBubble role="ai" text={pending.text} streaming pages={pageCount} onSeek={onPage} />
            : pending.status === "waiting" && <div className="ai-msg"><p className="answer-waiting">Reading the PDF…</p></div>}
          {pending.status === "recovering" && <p className="answer-note">Connection lost. Vidora is finishing your answer…</p>}
        </div>}
        {!pending && !messages.length && !limitReached && (!historyRead ? <p className="answer-note">Loading your questions…</p>
          : <div className="chat-starters">
            <p>Ask in English, Hindi or Hinglish, or start with one of these:</p>
            {STARTERS.map((text) => <button type="button" className="chat-starter" key={text}
              onClick={() => { void send(text); boxRef.current?.focus({ preventScroll: true }); }}>{text}</button>)}
          </div>)}
      </div>
      <div className="sr-only" aria-live="polite">{pending ? "Reading the PDF…" : finished ? `Answer: ${plainAnswer(finished.answer)}` : ""}</div>
      {error && !limitReached && <div className="error-text" role="alert">{error}</div>}
      {limitReached && !pending ? <div className="limit-reached-text">
        {QUESTIONS_MESSAGE}
        {!credits?.is_paid && <> <SiteLink href="/pricing">Credit packs include more questions.</SiteLink></>}
      </div> : <div className="ask">
        <input value={question} onChange={(event) => setQuestion(event.target.value)} readOnly={!!pending}
          // Enter also accepts a word on Hindi and other composing keyboards.
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) void send(question); }}
          placeholder="Ask a question..." aria-label="Your question" maxLength={config.maxQuestionChars} />
        <button type="button" className={`send${pending ? " send--stop" : ""}`} aria-label={pending ? "Stop the answer" : "Send"}
          title={pending ? "Stop" : "Send"} onClick={(event) => { if (!pending) void send(question); else if (event.detail < 2) stop(); }}>
          {pending ? null : "↑"}</button>
      </div>}
    </section>
  );
}
