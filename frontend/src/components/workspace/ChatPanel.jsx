import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVideoQA } from "../../hooks/useVideoQA";
import MessageBubble from "./MessageBubble";
import YouTubeUnavailable from "../landing/YouTubeUnavailable";
import SiteLink from "../common/SiteLink";
import { useCredits } from "../../hooks/useCredits";
import { QUESTIONS_MESSAGE, analysisFailure } from "../../utils/videoInput";

import { config } from "../../config";
import { requireSignIn } from "../../utils/authGate";
import { plainAnswer } from "../../utils/answerFormat";
import "./ChatPanel.css";
const MAX_CHARS = config.maxQuestionChars;
const STARTERS = ["What is this video mainly about?", "What are the key points?", "What conclusion or advice does it give?"];
const AT_BOTTOM_PX = 40;

export default function ChatPanel({ videoId, videoTitle, youtubeUrl, onSeek, ready = true, progress, active = true, onSignIn, signedIn = false }) {
  const { messages, pending, finished, fetchHistory, askVideo, stop, historyRead, error } = useVideoQA(videoId);
  const credits = useCredits();
  // Unknown (null) while the balance loads or on an older backend: allow asking.
  const questionsLeft = credits?.questions_left ?? null;
  const limitReached = questionsLeft === 0;
  const [question, setQuestion] = useState("");
  const [charError, setCharError] = useState("");
  const failed = progress?.status === "failed";
  const cookieFailure = failed && progress?.processing_stage === "youtube_session_unavailable";
  const failure = failed ? analysisFailure(progress?.processing_stage, signedIn) : null;

  useEffect(() => {
    if (ready) fetchHistory();
  }, [fetchHistory, ready]);

  // Follow the answer as it grows, unless the reader has scrolled up.
  const messagesRef = useRef(null);
  const followRef = useRef(true);
  const handleScroll = ({ currentTarget: box }) => {
    followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < AT_BOTTOM_PX;
  };
  useLayoutEffect(() => {
    const box = messagesRef.current;
    if (box && followRef.current) box.scrollTop = box.scrollHeight;
  }, [messages, pending, active]);

  // The player's seek is a new function on every render; answers are memoised.
  const seekRef = useRef(onSeek);
  useEffect(() => { seekRef.current = onSeek; });
  const [handleSeek] = useState(() => (seconds) => seekRef.current?.(seconds));

  const handleAsk = async (text = question) => {
    const trimmed = text.trim();
    if (!trimmed || pending || limitReached || !requireSignIn()) return;

    if (trimmed.length > MAX_CHARS) {
      setCharError(`Please keep questions under ${MAX_CHARS} characters.`);
      return;
    }

    setCharError("");
    setQuestion("");
    followRef.current = true;
    // The hook shows the error; the question comes back to be sent again.
    if (!await askVideo(trimmed)) setQuestion(trimmed);
  };

  const askStarter = (text) => {
    void handleAsk(text);
    // Its button goes away; keep the keyboard user's place.
    messagesRef.current?.focus({ preventScroll: true });
  };

  const handleKeyDown = (e) => {
    // Enter also accepts a word on Hindi and other composing keyboards.
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
    void handleAsk();
  };

  // Screen readers hear the finished answer once, not every word of it.
  const announcement = pending ? "Reading the transcript…" : finished ? `Answer: ${plainAnswer(finished.answer)}` : "";

  const downloadHistory = () => {
    const entries = messages.map((message, index) => [
      `Question ${index + 1}: ${message.question}`,
      `Answer: ${plainAnswer(message.answer)}${message.note ? " (incomplete)" : ""}`,
      message.created_at ? `Asked: ${new Date(message.created_at).toLocaleString()}` : null,
    ].filter(Boolean).join("\n")).join("\n\n");
    const content = [
      "Vidora AI - Video Q&A history",
      `Video: ${videoTitle || "Untitled video"}`,
      youtubeUrl ? `Source: ${youtubeUrl}` : null,
      `Downloaded: ${new Date().toLocaleString()}`,
      "",
      entries,
      "",
    ].filter(Boolean).join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "vidora-video-qa.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="chat">
      <div className="chat-tabs">
        <span className="chat-tab active">✨ AI Answer</span>
        <span className="chat-tab">💬 Chat</span>
        <span className="question-counter">
          {questionsLeft === null ? `${messages.length} questions` : `${questionsLeft} questions left today`}
        </span>
        {messages.length > 0 && <button type="button" className="download-history" onClick={downloadHistory}>Download Q&A</button>}
      </div>

      {!ready && cookieFailure && <YouTubeUnavailable onDismiss={() => window.location.reload()} active={active} />}
      {!ready && !cookieFailure && <div className="messages"><div className="message ai"><b>{failed ? "We couldn't process this video" : "Processing your video"}</b><br />
        {failed ? <>
          {failure.text}
          {(failure.pricing || failure.signIn) && <br />}
          {failure.pricing && <SiteLink className="duration-sign-in" href="/pricing">See pricing</SiteLink>}
          {failure.signIn && <button type="button" className="duration-sign-in" onClick={onSignIn}>Sign in</button>}
        </> : <>
          {progress?.processing_stage === "queued" && "Your analysis is queued."}
          {progress?.processing_stage === "download" && "Downloading and preparing audio."}
          {progress?.processing_stage === "vad_chunking" && "Detecting speech and creating audio chunks."}
          {progress?.processing_stage === "chunk_transcription" && `Transcribing audio (${progress?.processing_completed_chunks || 0}/${progress?.processing_total_chunks || 0} requests complete).`}
          {progress?.processing_stage === "waiting_for_quota" && "Waiting for transcription capacity. Your completed audio is saved."}
          {progress?.processing_stage === "embed" && "Making the transcript searchable."}
          {progress?.processing_stage === "summarize" && "Generating the video summary."}
          {progress?.processing_stage === "persist" && "Saving your analysis."}
        </>}
      </div></div>}
      {ready && <div className="messages messages--scroll" ref={messagesRef} onScroll={handleScroll}
        role="region" aria-label="Questions and answers" tabIndex={0}>
        {messages.map((msg) => (
          <div className="chat-exchange" key={msg.id}>
            <MessageBubble role="user" text={msg.question} />
            <MessageBubble role="ai" text={msg.answer} note={msg.note} duration={progress?.duration} onSeek={handleSeek} />
          </div>
        ))}
        {pending && <div className="chat-exchange">
          <MessageBubble role="user" text={pending.question} />
          {pending.text ? <MessageBubble role="ai" text={pending.text} streaming duration={progress?.duration} onSeek={handleSeek} />
            : pending.status === "waiting" && <div className="ai-msg"><p className="answer-waiting">Reading the transcript…</p></div>}
          {pending.status === "recovering" && <p className="answer-note">Connection lost. Vidora is finishing your answer…</p>}
        </div>}
        {!pending && !messages.length && !limitReached && (!historyRead ? <p className="answer-note">Loading your questions…</p>
          : <div className="chat-starters">
            <p>Ask anything about this video, or start with one of these:</p>
            {STARTERS.map((text) => <button type="button" className="chat-starter" key={text} onClick={() => askStarter(text)}>{text}</button>)}
          </div>)}
      </div>}
      {ready && <div className="sr-only" aria-live="polite">{announcement}</div>}

      {error && !limitReached && <div className="error-text" role="alert">{error}</div>}
      {charError && <div className="error-text">{charError}</div>}

      {!ready ? <div className="ask-hint">Questions unlock automatically when analysis is complete.</div> : limitReached && !pending ? (
        <div className="limit-reached-text">
          {QUESTIONS_MESSAGE}
          {!credits?.is_paid && <> <SiteLink href="/pricing">Credit packs include more questions.</SiteLink></>}
        </div>
      ) : (
        <>
          <div className="ask">
            <input
              value={question}
              onChange={(e) => {
                setQuestion(e.target.value);
                if (charError) setCharError("");
              }}
              onKeyDown={handleKeyDown}
              placeholder={messages.length || pending ? "Ask another question..." : "Ask a question..."}
              aria-label="Your question"
              readOnly={!!pending}
              maxLength={MAX_CHARS}
            />
            {/* One button, so focus stays; the second click of a double-click must not stop the answer. */}
            <button type="button" className={`send${pending ? " send--stop" : ""}`} aria-label={pending ? "Stop the answer" : "Send"}
              title={pending ? "Stop" : "Send"} onClick={(e) => { if (!pending) void handleAsk(); else if (e.detail < 2) stop(); }}>
              {pending ? null : "↑"}</button>
          </div>
          <div className="ask-hint">Keep your question under {MAX_CHARS} characters</div>
        </>
      )}
    </div>
  );
}
