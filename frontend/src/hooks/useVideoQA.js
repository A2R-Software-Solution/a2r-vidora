import { useCallback, useEffect, useRef, useState } from "react";
import { askQuestionStream, readQaHistory } from "../api/qaStream";
import { findSavedAnswer, mergeHistory } from "../utils/qaHistory";
import { friendlyApiError } from "../utils/videoInput";
import { refreshCredits } from "./useCredits";

const FAILED_MESSAGE = "The answer couldn’t be finished, so this question wasn’t counted. Please try again.";
const LOST_MESSAGE = "The connection was lost before the answer arrived. Please check your internet connection and ask again.";
// The server needs a moment to notice that this page is gone, or to give a question back.
const SETTLE_MS = 1500;
// It writes and saves the rest of the answer (at most 45 s of work): how long to
// wait before each look for it in the history.
const RECOVERY_WAITS_MS = [SETTLE_MS, 2500, 4000, 6000, 8000, 10_000, 15_000];

// What is being asked about. A source must be a constant, not made while rendering.
const VIDEO = { ask: askQuestionStream, history: readQaHistory, describeError: (err) => friendlyApiError(err, "qa") };

let localId = 0;

const settle = (signal, ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

// Question limits are daily and per account; the backend enforces them and
// GET /credits reports what is left (see useCredits).
//
// messages: oldest first; note is "stopped" or "interrupted" on an answer that
// was cut short. pending: the question being answered, {question, text, status}
// with status "waiting", "streaming" or "recovering", or null.
// finished: the message that completed the last question asked here, or null.
export function useVideoQA(videoId, source = VIDEO) {
  const [messages, setMessages] = useState([]);
  const [pending, setPending] = useState(null);
  const [finished, setFinished] = useState(null);
  const [historyRead, setHistoryRead] = useState(false); // loaded, or failed to
  const [error, setError] = useState(null);
  const [shownVideo, setShownVideo] = useState(videoId);
  const run = useRef(null); // the question in progress; replaced means "stop updating"
  const historyRequest = useRef(null);
  const knownIds = useRef(null); // answers saved so far; null until the history loads

  if (videoId !== shownVideo) {
    setShownVideo(videoId);
    setMessages([]);
    setPending(null);
    setFinished(null);
    setHistoryRead(false);
    setError(null);
  }

  // Another video, or the page is gone: nothing may update this state any more.
  useEffect(() => () => {
    run.current?.controller.abort();
    historyRequest.current?.abort();
    run.current = null;
    historyRequest.current = null;
    knownIds.current = null;
  }, [videoId]);

  const showHistory = (items) => {
    knownIds.current = new Set([...(knownIds.current ?? []), ...items.map((item) => item.id)]);
    setMessages((current) => mergeHistory(current, items));
  };

  const fetchHistory = useCallback(async () => {
    if (!videoId) return;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    if (!run.current) setError(null);
    try {
      const items = await source.history(videoId, { signal: controller.signal });
      if (historyRequest.current === controller) showHistory(items);
    } catch (err) {
      if (historyRequest.current === controller && !run.current) setError(source.describeError(err));
    } finally {
      if (historyRequest.current === controller) setHistoryRead(true);
    }
  }, [videoId, source]);

  // Resolves to false when the question got no answer, so that it can go back
  // into the input.
  const askVideo = async (question) => {
    if (run.current) return false;
    const controller = new AbortController();
    const { signal } = controller;
    const me = { controller, text: "", frame: 0 };
    run.current = me;
    const isCurrent = () => run.current === me;
    setError(null);
    setFinished(null);
    setPending({ question, text: "", status: "waiting" });

    // One render per frame, however many tokens arrive in it.
    const onToken = (text) => {
      me.text += text;
      me.frame ||= requestAnimationFrame(() => {
        me.frame = 0;
        if (isCurrent()) setPending({ question, text: me.text, status: "streaming" });
      });
    };
    const finish = (message) => {
      if (!message.note) knownIds.current?.add(message.id);
      setMessages((current) => [...current.filter((item) => item.id !== message.id), message]);
      setFinished(message);
      return true;
    };
    const keepPartial = (note) => finish({
      id: `local-${++localId}`, question, answer: me.text, note, created_at: new Date().toISOString(),
    });

    try {
      const answer = await source.ask(videoId, question, { signal, onToken });
      return !isCurrent() || finish(answer);
    } catch (err) {
      if (!isCurrent()) return true;
      if (signal.aborted) return me.text ? keepPartial("stopped") : false;
      if (err.kind === "failed") { setError(FAILED_MESSAGE); return false; }
      if (err.kind !== "interrupted") { setError(source.describeError(err)); return false; }
      cancelAnimationFrame(me.frame);
      setPending({ question, text: me.text, status: "recovering" });
      for (const wait of RECOVERY_WAITS_MS) {
        await settle(signal, wait);
        const items = signal.aborted ? null : await source.history(videoId, { signal, timeout: 10_000 }).catch(() => null);
        if (!isCurrent()) return true;
        const saved = items && findSavedAnswer(items, question, knownIds.current);
        if (items) showHistory(items);
        if (saved) { setFinished(saved); return true; }
        // Without a first word there is no answer to finish: the question was given back.
        if (signal.aborted || (items && !me.text)) break;
      }
      if (me.text) return keepPartial(signal.aborted ? "stopped" : "interrupted");
      if (!signal.aborted) setError(LOST_MESSAGE);
      return false;
    } finally {
      cancelAnimationFrame(me.frame);
      if (isCurrent()) { run.current = null; setPending(null); }
      if (signal.aborted) setTimeout(refreshCredits, SETTLE_MS);
      else void refreshCredits();
    }
  };

  const stop = () => run.current?.controller.abort();

  return { messages, pending, finished, fetchHistory, askVideo, stop, historyRead, error };
}
