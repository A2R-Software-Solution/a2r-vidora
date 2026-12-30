const ACTIVE = new Set(["queued", "processing"]);
export const isDocumentActive = (document) => ACTIVE.has(document?.status);

export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The same formula as the server, which has the last word.
export function documentCost(textPages, characters, limits) {
  if (!textPages) return 0;
  return Math.ceil(Math.max(textPages, Math.ceil(characters / limits.chars_per_page)) / limits.pages_per_credit);
}

// About what the server counts: runs of spaces and empty lines are dropped there.
export const countCharacters = (text) =>
  text.replace(/[^\S\n]+/g, " ").replace(/ ?\n[ \n]*/g, "\n").trim().length;

// Why a PDF that was just read cannot be started, or "".
export function pdfProblem({ pageCount, pages, characters }, limits) {
  if (pageCount > limits.max_pages) return `This PDF has ${pageCount} pages. The most is ${limits.max_pages}.`;
  if (!pages.length) return "This PDF has no text we can read. It may be a scan, which is not supported yet.";
  if (characters > limits.max_chars) return "This PDF has too much text. Please try a shorter one.";
  return "";
}

const FAILURES = {
  AI_UNAVAILABLE: "The AI service was not available.",
  JOB_TIMED_OUT: "Preparing this PDF took too long.",
  QUEUE_UNAVAILABLE: "The queue was busy.",
};

export const documentFailure = (document) =>
  `${FAILURES[document?.error_code] || "We couldn’t prepare this PDF."} Your credits were returned. Please try again.`;

export function documentError(error) {
  const status = error?.response?.status;
  const data = error?.response?.data;
  if (status === 402) return `This needs ${plural(data?.needed ?? 0, "credit")} and you have ${data?.available ?? 0}.`;
  if (data?.code === "daily_question_limit") return "You’ve used today’s questions. They renew at midnight IST.";
  if (typeof data?.detail?.message === "string") return data.detail.message;
  if (status === 401) return "Please sign in again.";
  if (status === 404 || status === 410) return "This PDF is no longer available. Please open it again.";
  if (status === 429) return "Too many requests. Please wait a few minutes and try again.";
  if (status === 503 && typeof data?.detail === "string") return data.detail;
  if (!error?.response) return "We couldn’t connect. Please check your internet connection and try again.";
  return "Something went wrong. Please try again.";
}
