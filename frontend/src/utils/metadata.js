// Titles, description and hashtags for a reel or a whole video: request keys,
// what gets copied, and plain messages for what can go wrong.

export const METADATA_LANGUAGES = [["auto", "Auto"], ["en", "English"], ["hi", "Hindi"], ["hinglish", "Hinglish"]];

// range: {start_time, end_time} of a reel, or null for the whole video.
export const metadataKey = (videoId, range, language) =>
  `${videoId}|${range ? `${range.start_time}-${range.end_time}` : "video"}|${language}`;

export const metadataRequest = (range, language) => ({
  start_time: range?.start_time ?? null, end_time: range?.end_time ?? null, language,
});

const text = (value) => (typeof value === "string" ? value.trim() : "");

// Only strings reach the page, whatever the server sent. null: nothing usable.
export function readMetadata(data) {
  const list = (value) => (Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : []);
  const result = {
    titles: list(data?.titles), description: text(data?.description),
    hashtags: list(data?.hashtags).map((tag) => (tag.startsWith("#") ? tag : `#${tag}`)),
  };
  return result.titles.length || result.description || result.hashtags.length ? result : null;
}

export const allMetadataText = (title, description, hashtags) => [title, description, hashtags.join(" ")].filter(Boolean).join("\n\n");

export function metadataError(error) {
  const status = error?.response?.status;
  const detail = error?.response?.data?.detail;
  // An older server has no such route; its answer says only "Not Found".
  if (status === 405 || (status === 404 && !/video/i.test(String(detail)))) return "Titles and hashtags aren't available on this server yet.";
  if (status === 404 || status === 410) return "This video has expired or is no longer available. Analyze it again to continue.";
  if (status === 401) return "Sign in to get titles and hashtags.";
  if (status === 403) return "Sign in to the account that owns this video.";
  if (status === 429) return "You've reached the limit for now. Please try again later.";
  if (status === 503) return "Titles and hashtags are temporarily unavailable. Please try again in a minute.";
  if (status === 422 && typeof detail === "string" && detail.length < 300) return detail;
  if (error?.code === "ERR_NETWORK") return "We couldn't connect. Check your internet connection and try again.";
  return "We couldn't get titles and hashtags. Please try again.";
}
