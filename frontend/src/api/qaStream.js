import { config } from "../config";
import { auth } from "../firebase";
import { handleSignInRequired } from "../utils/authGate";
import { isBanError, showBanNotice } from "../utils/banNotice";
import { AnswerStreamError, isStreamRouteMissing, readAnswerStream } from "../utils/sse";
import apiClient from "./client";

// Give up after this long without anything from the server. The wait for the first
// word is longer: a cold instance loads the embedding model before it can answer.
const START_MS = 180_000;
const STALL_MS = 90_000;

// fetch instead of apiClient, which only hands over whole responses. Its errors
// get the axios shape, so that friendlyApiError and creditProblem read them.
function requestError(message, extra) {
  return Object.assign(new Error(message), extra);
}

async function refusal(response) {
  const text = await response.text().catch(() => "");
  let data = text;
  try { data = JSON.parse(text); } catch { /* Not JSON: a proxy's error page. */ }
  return requestError(`Request failed with status code ${response.status}`, {
    code: "ERR_BAD_RESPONSE", response: { status: response.status, data },
  });
}

// Asks a question and resolves to the saved answer; onToken gets the text as it
// is written. Rejects with an axios-like error when the question was refused, or
// with an AnswerStreamError when the answer stopped half-way.
export async function askQuestionStream(videoId, question, { signal, onToken }) {
  const token = await auth.currentUser?.getIdToken();
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  let stalled = false;
  let timer = 0;
  const waitFor = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => { stalled = true; abort(); }, ms);
  };
  waitFor(START_MS);
  try {
    let response;
    try {
      response = await fetch(`${config.apiBaseUrl.replace(/\/+$/, "")}/videos/${videoId}/qa/ask/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json", Accept: "text/event-stream",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ question }),
        signal: controller.signal,
      });
    } catch (error) {
      throw requestError(error.message, { code: stalled ? "ETIMEDOUT" : "ERR_NETWORK" });
    }
    if (response.ok) {
      // From here on the question may be counted: never send it again.
      if (!response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) {
        throw new AnswerStreamError("interrupted", "Not an event stream");
      }
      return await readAnswerStream(response.body, { onToken, onActivity: () => waitFor(STALL_MS) });
    }
    const error = await refusal(response);
    if (!isStreamRouteMissing(response.status, error.response.data)) {
      console.error("API Error:", response.status);
      if (isBanError(error)) showBanNotice(error.response.data.reason);
      handleSignInRequired(error);
      throw error;
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
  // An older backend: the whole answer in one go. apiClient handles its errors.
  const { data } = await apiClient.post(`/videos/${videoId}/qa/ask`, { question }, { signal });
  return data;
}

// Newest first.
export async function readQaHistory(videoId, { signal, timeout } = {}) {
  const { data } = await apiClient.get(`/videos/${videoId}/qa`, { signal, timeout });
  return data.items;
}
