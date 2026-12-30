import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { streamPdfEdits } from "../../api/pdfEditApi";
import { config } from "../../config";
import { refreshCredits } from "../../hooks/useCredits";
import { requireSignIn } from "../../utils/authGate";
import { documentError, plural } from "../../utils/pdfChat";
import { AnswerStreamError } from "../../utils/sse";
import SiteLink from "../common/SiteLink";

const EXAMPLES = ["Change the name to …", "Highlight the total amount", "Page 2 delete kar do"];
const MAX_HISTORY = 3;
const SHOWN = 12;

function problemOf(error, changed) {
  if (error instanceof AnswerStreamError) {
    if (error.message === "not_understood") return "Vidu could not work out how to do this. No credits were used. Try asking for one smaller change, and name the text you mean.";
    const what = error.kind === "failed" ? "Vidu stopped before it was done. No credits were used." : "The connection was lost.";
    return changed ? `${what} The changes made so far are kept.` : `${what} Please try again.`;
  }
  return error?.response || error?.code ? documentError(error) : "Something went wrong. Please try again.";
}

// The chat box beside the page. describe(): the request's part about the PDF, with
// what `apply` needs to make an edit. pages: the pages shown now, to know
// whether undoing would undo just this request.
export default function PdfAgent({ cost, pages, describe, apply, onEnd, onUndo }) {
  const [messages, setMessages] = useState([]); // {id, request, status, reply, changes, after, error, pricing}
  const [text, setText] = useState("");
  const [working, setWorking] = useState(false);
  const run = useRef(null);
  const boxRef = useRef(null);
  useEffect(() => () => run.current?.abort(), []);
  useLayoutEffect(() => { boxRef.current.scrollTop = boxRef.current.scrollHeight; }, [messages]);

  const send = async () => {
    const request = text.trim();
    if (!request || run.current || !requireSignIn()) return;
    const controller = new AbortController();
    const { signal } = controller;
    run.current = controller;
    const id = crypto.randomUUID();
    const update = (change) => setMessages((all) => all.map((message) => (message.id === id ? { ...message, ...change(message) } : message)));
    const history = messages.filter((message) => message.reply).slice(-MAX_HISTORY).map((message) => ({ request: message.request, reply: message.reply.slice(0, 900) }));
    setMessages((all) => [...all, { id, request, status: "Vidu is reading the PDF…", changes: [] }]);
    setText("");
    setWorking(true);
    let changed = 0;
    let wanted = 0;
    let edits = Promise.resolve(); // one after the other, while the next ones still arrive
    let broken = null;
    const onChange = (change, after) => { changed += 1; update((message) => ({ status: "Vidu is editing…", changes: [...message.changes, change], after })); };
    try {
      const { body, context } = await describe();
      signal.throwIfAborted();
      const { reply } = await streamPdfEdits({ ...body, request, history }, {
        signal,
        onAction: (action) => {
          wanted += 1;
          edits = edits.then(() => apply(action, context, { signal, onChange })).catch((error) => { broken ??= error; });
        },
      });
      await edits;
      if (signal.aborted) throw signal.reason;
      if (broken) throw broken;
      update(() => ({
        reply: wanted && !changed ? "I looked, but there was nothing to change for that. If something is still off, please say which text you mean."
          : reply || (changed ? "Done." : "Please tell me what to change."),
      }));
    } catch (error) {
      await edits;
      if (signal.aborted) update(() => ({ reply: changed ? "Stopped. The changes made so far are kept." : "Stopped." }));
      else {
        if (!changed) setText((now) => now || request);
        update(() => ({ error: problemOf(error, changed), pricing: error?.response?.status === 402 }));
      }
    } finally {
      run.current = null;
      update(() => ({ status: null }));
      setWorking(false);
      onEnd();
      void refreshCredits();
    }
  };

  return <section className="pdf-agent" aria-label="Let Vidu Edit">
    <h2>Let Vidu Edit <span className="pdf-agent-beta">Beta</span></h2>
    <p className="pdf-agent-note">Vidu is in beta and can make mistakes. Please check the changes before you download.</p>
    <div className="pdf-agent-log" ref={boxRef} role="log" tabIndex={0} aria-label="Your requests">
      {!messages.length && <div className="pdf-agent-start">
        <p>Tell Vidu what to change, in English, Hindi or Hinglish, and watch it happen on the page. You can always undo it.</p>
        {EXAMPLES.map((example) => <button type="button" className="chat-starter" key={example} onClick={() => setText(example)}>{example}</button>)}
      </div>}
      {messages.map((message) => <div className="pdf-agent-turn" key={message.id}>
        <div className="user-msg">{message.request}</div>
        {message.changes.length > 0 && <ul>
          {message.changes.length > SHOWN && <li>{message.changes.length - SHOWN} earlier changes</li>}
          {message.changes.slice(-SHOWN).map((change, index) => <li key={index}>{change}</li>)}
        </ul>}
        {message.status && <p className="answer-waiting">{message.status}</p>}
        {message.error && <p className="dl-error">{message.error}{message.pricing && <> <SiteLink href="/pricing">See pricing</SiteLink></>}</p>}
        {message.reply && <p>{message.reply}</p>}
        {!message.status && message.after && message.after === pages && <button type="button" className="pdf-secondary" onClick={onUndo}>Undo</button>}
      </div>)}
    </div>
    <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea rows={2} value={text} onChange={(event) => setText(event.target.value)} maxLength={config.maxQuestionChars}
        placeholder="e.g. Change the name to Rahul" aria-label="What should Vidu change?"
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); } }} />
      {working ? <button type="button" className="pdf-secondary" onClick={() => run.current?.abort()}>Stop</button>
        : <button type="submit" className="dl-primary" disabled={!text.trim()}>Edit</button>}
    </form>
    <p className="dl-hint">{plural(cost, "credit")} for each request that changes something. The PDF’s text is sent to our server and our AI provider, and is not stored.</p>
  </section>;
}
