import { streamAnswer } from "./qaStream";

// Resolves to {reply, credits_charged}; onAction gets each edit as soon as the AI has
// written it. Rejects like the other streams, see streamAnswer().
export const streamPdfEdits = (body, { signal, onAction }) => streamAnswer("/pdf-edits", body, {
  signal,
  reading: { isAnswer: (data) => typeof data.reply === "string", onEvent: (event, data) => { if (event === "action") onAction(data); } },
});
