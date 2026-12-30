// Reads a text/event-stream response that came from fetch (EventSource can send
// neither a POST body nor a sign-in token). No imports, so node can test it.

// push() takes the bytes as they arrive: an event, a line end or one Hindi
// character may be cut anywhere between two chunks.
export function createSseParser(onEvent) {
  const decoder = new TextDecoder();
  let buffer = "";
  let skipNewline = false; // the last chunk ended in \r; a \n first in the next one belongs to it
  let event = "";
  let data = [];

  const dispatch = () => {
    if (data.length) onEvent({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
  };
  const readLine = (line) => {
    if (!line) return dispatch();
    if (line.startsWith(":")) return undefined; // comment or heartbeat
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    return undefined;
  };
  const read = (text) => {
    if (!text) return;
    buffer += skipNewline && text.startsWith("\n") ? text.slice(1) : text;
    skipNewline = buffer.endsWith("\r");
    const lines = buffer.split(/\r\n|\r|\n/);
    buffer = lines.pop();
    lines.forEach(readLine);
  };

  return {
    push: (bytes) => read(decoder.decode(bytes, { stream: true })),
    // Also hands over a last event whose closing blank line never arrived; the
    // caller drops it if its data was cut.
    end() {
      read(decoder.decode());
      if (buffer) readLine(buffer);
      buffer = "";
      dispatch();
    },
  };
}

// The answer stopped after it had started. "failed": the server said so, nothing
// was saved and the question was given back. "interrupted": the stream just
// ended, so the server may have saved the answer.
export class AnswerStreamError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "AnswerStreamError";
    this.kind = kind;
  }
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// Reads one answer: onToken gets each piece of text, the saved answer is
// returned. onActivity runs for every chunk, heartbeats included. Other streams have
// their own events (onEvent) and last event (isAnswer).
export async function readAnswerStream(body, { onToken, onActivity, onEvent, isAnswer = (data) => typeof data.answer === "string" } = {}) {
  let saved = null;
  let failure = null;
  const parser = createSseParser(({ event, data }) => {
    if (saved || failure) return;
    const payload = parseObject(data);
    if (event === "error") failure = new AnswerStreamError("failed", payload?.code || "server_error");
    else if (event === "done" && payload && isAnswer(payload)) saved = payload;
    else if (event === "token" && typeof payload?.text === "string") onToken?.(payload.text);
    else if (payload) onEvent?.(event, payload);
  });
  const reader = body.getReader();
  try {
    while (!saved && !failure) {
      const { done, value } = await reader.read();
      if (done) { parser.end(); break; }
      onActivity?.();
      parser.push(value);
    }
  } catch (error) {
    // Aborted by us, or the connection broke: the caller knows which.
    throw new AnswerStreamError("interrupted", error?.message || "Connection lost");
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (failure) throw failure;
  if (!saved) throw new AnswerStreamError("interrupted", "The answer ended early");
  return saved;
}

// Whether a refusal means "this backend cannot stream" (an older one), and not
// "Video not found.", which is final.
export const isStreamRouteMissing = (status, data) =>
  status === 405 || (status === 404 && data?.detail === "Not Found");
