// Uploaded files stay playable from the user's own device: the server keeps
// no copy after analysis, so the player uses a local object URL, per video.
const media = new Map();
const listeners = new Set();

export function mediaKindOf(file) {
  return file?.type?.startsWith("audio/") || /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i.test(file?.name || "")
    ? "audio" : "video";
}

export function setLocalMedia(videoId, file, kind = mediaKindOf(file)) {
  if (!videoId || !file) return;
  const previous = media.get(videoId);
  if (previous) URL.revokeObjectURL(previous.url);
  media.set(videoId, { url: URL.createObjectURL(file), kind, name: file.name });
  listeners.forEach((listener) => listener(videoId));
}

export function getLocalMedia(videoId) {
  return media.get(videoId) || null;
}

export function subscribeLocalMedia(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
