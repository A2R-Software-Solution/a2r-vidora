// The browser remembers the last video so "Resume previous analysis" / "Use
// previous video for reels" can reopen it. A file uploaded on the Reels page is
// kept under its own key: it must not show up in Analyze.
export const VIDEO_ID_STORAGE_KEY = "vidora_video_id";
export const REELS_VIDEO_ID_STORAGE_KEY = "vidora_reels_video_id";

// The key holding the previous video for this page, or null.
export function previousVideoKey(mode) {
  try {
    if (mode === "reels" && localStorage.getItem(REELS_VIDEO_ID_STORAGE_KEY)) return REELS_VIDEO_ID_STORAGE_KEY;
    return localStorage.getItem(VIDEO_ID_STORAGE_KEY) ? VIDEO_ID_STORAGE_KEY : null;
  } catch {
    return null;
  }
}

// A video uploaded for reels is analysed but belongs to the Reels page only.
export const isReelsOnly = (video) => video?.purpose === "reels";

// Whether reels can still be cut from an uploaded file: only a video uploaded
// on the Reels page, until the server deletes the kept file.
export function uploadKeptForReels(video, now = Date.now()) {
  if (!isReelsOnly(video) || video.has_video === false || !video.upload_file_expires_at) return false;
  return new Date(video.upload_file_expires_at).getTime() > now;
}
