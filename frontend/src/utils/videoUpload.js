// Uploading a video/audio file for analysis: file checks, the browser's
// duration reading, and a resumable chunked upload straight to Cloud Storage.

// Cloud Storage needs every chunk except the last to be a multiple of 256 KiB.
export const CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_RETRIES = 6;

export const UPLOAD_MESSAGES = {
  unsupported: "This file type is not supported. Upload a video (MP4, MOV, WebM, MKV…) or audio file (MP3, M4A, WAV…).",
  videoOnly: "Reels need a video file. Upload a video (MP4, MOV, WebM, MKV…).",
  tooLarge: (kind, limit) => `This ${kind} file is larger than the ${formatBytes(limit)} limit.`,
  rights: "Please confirm that you own this file or have permission to analyse it.",
  tooMany: "You already have uploads in progress. Finish or cancel them first.",
  tooLong: "This file is longer than the analysis limit.",
  unavailable: "File uploads are not available right now. Please try again later.",
  interrupted: "The upload was interrupted. Check your connection and try again.",
  expired: "This upload expired. Please choose the file again.",
};

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(name || "");
  return match ? match[1].toLowerCase() : "";
}

// "video" or "audio" by extension, as the server decides; null when not accepted.
export function fileKind(name, limits) {
  const extension = extensionOf(name);
  if (limits?.video_extensions?.includes(extension)) return "video";
  if (limits?.audio_extensions?.includes(extension)) return "audio";
  return null;
}

// Problem with a picked file before anything is sent, or null.
export function checkFile(file, limits) {
  const unsupported = allowsAudio(limits) ? UPLOAD_MESSAGES.unsupported : UPLOAD_MESSAGES.videoOnly;
  if (!file) return unsupported;
  const kind = fileKind(file.name, limits);
  if (!kind) return unsupported;
  if (!file.size) return unsupported;
  const limit = kind === "video" ? limits.max_video_bytes : limits.max_audio_bytes;
  if (file.size > limit) return UPLOAD_MESSAGES.tooLarge(kind, limit);
  return null;
}

// The Reels page takes video files only: reels need a picture.
export function videoOnly(limits) {
  return limits ? { ...limits, audio_extensions: [] } : limits;
}

export const allowsAudio = (limits) => Boolean(limits?.audio_extensions?.length);

export function acceptList(limits) {
  return [...(limits?.video_extensions || []), ...(limits?.audio_extensions || [])].map((e) => `.${e}`).join(",");
}

// Whole seconds read by the browser, or null when it cannot tell (the
// server reads the real length anyway). Never rejects.
export function readMediaDuration(file, kind, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let url;
    let element;
    const finish = (value) => {
      clearTimeout(timer);
      if (element) { element.removeAttribute("src"); element.load?.(); }
      if (url) URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      element = document.createElement(kind === "audio" ? "audio" : "video");
      element.preload = "metadata";
      element.muted = true;
      element.onloadedmetadata = () => {
        const seconds = element.duration;
        finish(Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null);
      };
      element.onerror = () => finish(null);
      url = URL.createObjectURL(file);
      element.src = url;
    } catch {
      finish(null);
    }
  });
}

// Next byte the server needs, from a 308 response's Range header ("bytes=0-N").
export function nextOffset(range) {
  const match = /bytes=0-(\d+)/.exec(range || "");
  return match ? Number(match[1]) + 1 : 0;
}

export class UploadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function abortError() {
  return new DOMException("Upload cancelled.", "AbortError");
}

// One PUT to the session URL through XHR, which reports upload progress.
// Resolves {status, range}; rejects only on network failure or abort.
export function xhrSend({ url, body, contentRange, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Range", contentRange);
    if (onProgress) xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () => resolve({ status: xhr.status, range: xhr.getResponseHeader("Range") });
    xhr.onerror = () => reject(new UploadError("network", UPLOAD_MESSAGES.interrupted));
    xhr.ontimeout = xhr.onerror;
    const onAbort = () => { xhr.abort(); reject(abortError()); };
    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", onAbort);
    xhr.send(body ?? null);
  });
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); reject(abortError()); }, { once: true });
});

const transient = (status) => status === 408 || status === 429 || status >= 500;

// Sends `file` to a resumable session in chunks. After a dropped connection
// it asks the server how much arrived and continues from there.
export async function uploadResumable(url, file, { onProgress, signal, send = xhrSend,
  chunkBytes = CHUNK_BYTES, backoffMs = 1000 } = {}) {
  const total = file.size;
  let offset = 0;
  let failures = 0;

  const recover = async (cause) => {
    failures += 1;
    if (failures > MAX_RETRIES) throw cause instanceof UploadError ? cause : new UploadError("network", UPLOAD_MESSAGES.interrupted);
    await wait(backoffMs * 2 ** (failures - 1), signal);
    const status = await send({ url, body: null, contentRange: `bytes */${total}`, signal })
      .catch((error) => { if (error?.name === "AbortError") throw error; return null; });
    if (!status) return offset;
    if (status.status === 200 || status.status === 201) return total;
    if (status.status === 308) return nextOffset(status.range);
    if (status.status === 404 || status.status === 410) throw new UploadError("expired", UPLOAD_MESSAGES.expired);
    return offset;
  };

  while (offset < total) {
    const end = Math.min(offset + chunkBytes, total);
    let result;
    try {
      result = await send({
        url, body: file.slice(offset, end), contentRange: `bytes ${offset}-${end - 1}/${total}`, signal,
        onProgress: (loaded) => onProgress?.(Math.min(total, offset + loaded), total),
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      offset = await recover(error);
      continue;
    }
    if (result.status === 200 || result.status === 201) { offset = total; break; }
    if (result.status === 308) {
      offset = nextOffset(result.range);
      failures = 0;
    } else if (transient(result.status)) {
      offset = await recover(null);
    } else if (result.status === 404 || result.status === 410) {
      throw new UploadError("expired", UPLOAD_MESSAGES.expired);
    } else {
      throw new UploadError("rejected", UPLOAD_MESSAGES.interrupted);
    }
    onProgress?.(offset, total);
  }
  onProgress?.(total, total);
}

// Our own text for upload API errors; the server's codes pick the message.
export function uploadErrorCode(error) {
  const detail = error?.response?.data?.detail;
  return typeof detail === "object" && detail ? detail.code : null;
}

export function uploadMessage(error, fallback) {
  if (error instanceof UploadError) return error.message;
  const status = error?.response?.status;
  const code = uploadErrorCode(error);
  if (code === "UNSUPPORTED_FILE") return UPLOAD_MESSAGES.unsupported;
  if (code === "REELS_NEED_VIDEO") return UPLOAD_MESSAGES.videoOnly;
  if (code === "FILE_TOO_LARGE") return "This file is larger than the upload limit.";
  if (code === "TOO_MANY_UPLOADS") return UPLOAD_MESSAGES.tooMany;
  if (code === "video_duration_limit") return UPLOAD_MESSAGES.tooLong;
  if (status === 410) return UPLOAD_MESSAGES.expired;
  if (status === 503) return UPLOAD_MESSAGES.unavailable;
  return fallback(error);
}
