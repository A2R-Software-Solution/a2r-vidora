import { REELS_VIDEO_ID_STORAGE_KEY, VIDEO_ID_STORAGE_KEY, isReelsOnly, uploadKeptForReels } from "./videoStorage.js";
import { isShortPending } from "./shorts.js";
import { formatHours } from "./pricing.js";

export const LIBRARY_PAGE_SIZE = 20;
// Free results are kept for a day, so "soon" is the last few hours of it.
export const EXPIRES_SOON_MS = 3 * 60 * 60 * 1000;
const MAX_REFRESH_PAGES = 3;

const time = (iso) => Date.parse(iso);
const isLive = (thing, now) => !(time(thing.expires_at) <= now);
const newestFirst = (a, b) => time(b.created_at) - time(a.created_at);

// The route itself is missing (an older backend), unlike the 404 for an account
// that has no profile yet.
export const isRouteMissing = (error) => error?.response?.status === 404 && error.response.data?.detail === "Not Found";
export const isProfileMissing = (error) => error?.response?.status === 404 && !isRouteMissing(error);

// GET /videos as a library page; `reels: null` means "not known".
export function pageFromVideos(videos) {
  const items = (Array.isArray(videos) ? videos : []).map((video) => ({ video, reels: null }));
  return { items, total: items.length, limit: items.length, offset: 0 };
}

// Puts a freshly read page into the list: known videos are updated, new ones
// added, and those the server no longer has in that page's range are dropped.
export function mergePage(current, page) {
  if (!page.items.length) return page.offset ? current : [];
  const created = ({ video }) => time(video.created_at);
  const fresh = new Set(page.items.map(({ video }) => video.id));
  const newest = page.offset ? created(page.items[0]) : Infinity;
  const isLast = page.offset + page.items.length >= page.total;
  const oldest = isLast ? -Infinity : created(page.items.at(-1));
  const kept = current.filter((item) => !fresh.has(item.video.id)
    && !(created(item) < newest && created(item) > oldest));
  return [...kept, ...page.items].sort((a, b) => newestFirst(a.video, b.video));
}

// What is still available: the server deletes a video and its reels at expiry.
export function liveItems(items, now = Date.now()) {
  return items.filter(({ video }) => isLive(video, now)).map((item) => (
    item.reels?.some((reel) => reel.status === "expired" || !isLive(reel, now))
      ? { ...item, reels: item.reels.filter((reel) => reel.status !== "expired" && isLive(reel, now)) } : item));
}

export const isItemPending = ({ video, reels }) => video.status === "processing" || !!reels?.some(isShortPending);

// The first page, plus the pages that hold something still being prepared.
export function refreshOffsets(items) {
  const offsets = new Set([0]);
  items.forEach((item, index) => {
    if (isItemPending(item)) offsets.add(Math.floor(index / LIBRARY_PAGE_SIZE) * LIBRARY_PAGE_SIZE);
  });
  return [...offsets].slice(0, MAX_REFRESH_PAGES);
}

export function filterItems(items, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter(({ video }) => {
    const title = videoTitle(video).toLowerCase();
    return words.every((word) => title.includes(word));
  });
}

// Every reel with the video it was cut from, newest first.
export const allReels = (items) => items
  .flatMap(({ video, reels }) => (reels || []).map((reel) => ({ reel, video })))
  .sort((a, b) => newestFirst(a.reel, b.reel));

export const videoTitle = (video) => video.title || (video.source_type === "upload" ? "Uploaded file" : "YouTube video");

export const formatWhen = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// The warning for something about to be removed, or null while there is time.
export function expiryWarning(iso, now = Date.now()) {
  const left = time(iso) - now;
  if (!(left <= EXPIRES_SOON_MS)) return null;
  const minutes = Math.floor(left / 60000);
  if (minutes < 1) return "Removed in less than a minute";
  if (minutes < 60) return `Removed in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  return `Removed in about ${hours} hour${hours === 1 ? "" : "s"}`;
}

// Where a video may be opened, the same rules the tool pages and the server
// apply. `note` says why something is missing.
export function videoActions(video, now = Date.now()) {
  if (video.status === "failed") return { analyze: false, reels: false, note: "" };
  if (video.source_type !== "upload") return { analyze: true, reels: true, note: "" };
  if (!isReelsOnly(video)) return {
    analyze: true, reels: false,
    note: "Files uploaded in Analyze can't be made into reels. Upload the video on the Create Reel page instead.",
  };
  if (video.has_video === false) return {
    analyze: false, reels: false, note: "This file has no picture, so reels can't be made from it.",
  };
  if (!uploadKeptForReels(video, now)) return {
    analyze: false, reels: false,
    note: "The uploaded file has been removed, so no new reels can be made. Upload it again to make more.",
  };
  return {
    analyze: false, reels: true,
    note: time(video.upload_file_expires_at) < time(video.expires_at)
      ? `Uploaded for reels. New reels can be made until ${formatWhen(video.upload_file_expires_at)}.` : "Uploaded for reels.",
  };
}

// The opened video becomes the "previous" one the tool pages offer, under the
// same keys as useVideoAnalyze and useVideoUpload.
export function rememberVideo(video, page) {
  try {
    localStorage.setItem(isReelsOnly(video) ? REELS_VIDEO_ID_STORAGE_KEY : VIDEO_ID_STORAGE_KEY, video.id);
    // On the Reels page an earlier upload would otherwise still come first.
    if (page === "reels" && !isReelsOnly(video)) localStorage.removeItem(REELS_VIDEO_ID_STORAGE_KEY);
  } catch { /* storage is blocked: nothing to resume later */ }
}

export const retentionText = (plans) => `Videos and reels are removed automatically: up to ${formatHours(plans.free_retention_hours)} after you add them on free credits, or ${formatHours(plans.paid_retention_hours)} if you had purchased credits at the time.`;

export function libraryError(error) {
  const status = error?.response?.status;
  if (error?.code === "ERR_NETWORK") return "We couldn't connect. Check your internet connection and try again.";
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 429) return "Too many requests right now. Please wait a moment and try again.";
  return "We couldn't load your library. Please try again in a moment.";
}

export function reelDownloadError(error) {
  const status = error?.response?.status;
  if (status === 404 || status === 410) return "This reel has been removed and can't be downloaded any more.";
  if (status === 409) return "This reel isn't ready yet. Please try again in a moment.";
  if (status === 401 || status === 403) return "Please sign in again to download this reel.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  return "We couldn't start the download. Please try again.";
}
