import { CREDITS_MESSAGE } from "./videoInput.js";

export const clipKey = (clip) => `${clip.start_time}-${clip.end_time}`;
export const cardKey = (card) => (card.older ? card.job.id : clipKey(card));
export const isShortPending = (job) => job.status === "queued" || job.status === "rendering";
export const isShortExpired = (job, now = Date.now()) => job.status === "expired" ||
  (Number.isFinite(Date.parse(job.expires_at)) && Date.parse(job.expires_at) <= now);

const createdAt = (job) => Date.parse(job.created_at) || 0;

// One card per range, showing the newest reel made from it: a clip can be rendered
// again with another look. Ideas first, then reels of other ranges, newest first,
// then earlier versions that can still be downloaded.
export function shortCards(suggestions, jobs) {
  const newestFirst = [...jobs].reverse().sort((a, b) => createdAt(b) - createdAt(a));
  const byRange = new Map();
  for (const job of newestFirst) if (!byRange.has(clipKey(job))) byRange.set(clipKey(job), job);
  const cards = suggestions.map((idea) => ({ ...idea, job: byRange.get(clipKey(idea)) }));
  const ideaKeys = new Set(suggestions.map(clipKey));
  for (const [key, job] of byRange) {
    if (!ideaKeys.has(key)) cards.push({ ...job, title: "Your Short", job });
  }
  for (const job of newestFirst) {
    if (byRange.get(clipKey(job)) !== job && job.status === "completed" && !isShortExpired(job)) {
      cards.push({ ...job, title: "Your Short (earlier version)", job, older: true });
    }
  }
  return cards;
}

// The AI's 0-100 rating of an idea, or null (older servers send none).
export const ideaScore = (idea) => (Number.isFinite(idea?.score) ? Math.round(Math.min(100, Math.max(0, idea.score))) : null);

// Best first. Ideas without a score keep the order the server gave them.
export const rankIdeas = (ideas) => (ideas.every((idea) => ideaScore(idea) != null)
  ? [...ideas].sort((a, b) => ideaScore(b) - ideaScore(a)) : ideas);

// Adds a new batch of ideas, without ranges that are already listed.
export function addIdeas(known, found, batch) {
  const keys = new Set(known.map(clipKey));
  const fresh = found.filter((idea) => !keys.has(clipKey(idea)) && keys.add(clipKey(idea)));
  return [...known, ...fresh.map((idea) => ({ ...idea, batch }))];
}

// The transcript has no words in this range; captions can still be typed by hand.
export const isNoSpeech = (error) => error?.response?.status === 422 && /no transcript/i.test(String(error.response.data?.detail));

// Upload reel errors carry their own text (file no longer kept, not a Reels upload).
const UPLOAD_REEL_CODES = new Set(["UPLOAD_FILE_EXPIRED", "SHORTS_UNAVAILABLE_FOR_UPLOAD"]);

export function shortError(error) {
  const status = error?.response?.status;
  const coded = error?.response?.data?.detail;
  if (UPLOAD_REEL_CODES.has(coded?.code) && typeof coded.message === "string") return coded.message;
  if (status === 402) return CREDITS_MESSAGE;
  if (status === 404) return "Short creation isn't available on this server yet.";
  if (status === 410) return "This video or Short has expired. Analyze the video again to continue.";
  if (status === 401 || status === 403) return "Sign in to the account that owns this video to access its Shorts.";
  if (status === 429) return "Too many requests. Wait a while before trying again.";
  const detail = error?.response?.data?.detail;
  if (typeof detail === "string" && detail.length < 300) return detail;
  return "We couldn't complete that request. Please try again.";
}
