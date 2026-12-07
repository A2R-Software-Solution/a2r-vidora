import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptList, allowsAudio, checkFile, fileKind, formatBytes, nextOffset, uploadMessage, uploadResumable,
  UploadError, UPLOAD_MESSAGES, videoOnly } from "./videoUpload.js";

const LIMITS = {
  enabled: true, max_video_bytes: 2 * 1024 ** 3, max_audio_bytes: 300 * 1024 ** 2,
  video_extensions: ["mkv", "mov", "mp4", "webm"], audio_extensions: ["m4a", "mp3", "wav"],
};

// A Blob-like file whose slices remember their range.
const fakeFile = (size, name = "talk.mp4") => ({
  name, size, slice: (start, end) => ({ start, end }),
});

test("files are recognised by extension, case-insensitively", () => {
  assert.equal(fileKind("Lecture.MP4", LIMITS), "video");
  assert.equal(fileKind("podcast.m4a", LIMITS), "audio");
  assert.equal(fileKind("notes.pdf", LIMITS), null);
  assert.equal(fileKind("noextension", LIMITS), null);
  assert.equal(acceptList(LIMITS), ".mkv,.mov,.mp4,.webm,.m4a,.mp3,.wav");
});

test("file checks enforce type, emptiness and the per-kind size limit", () => {
  assert.equal(checkFile(fakeFile(10), LIMITS), null);
  assert.equal(checkFile(fakeFile(10, "a.exe"), LIMITS), UPLOAD_MESSAGES.unsupported);
  assert.equal(checkFile(fakeFile(0), LIMITS), UPLOAD_MESSAGES.unsupported);
  assert.match(checkFile(fakeFile(301 * 1024 ** 2, "song.mp3"), LIMITS), /audio file is larger than the 300 MB/);
  assert.equal(checkFile(fakeFile(301 * 1024 ** 2, "talk.mp4"), LIMITS), null);
  assert.match(checkFile(fakeFile(3 * 1024 ** 3), LIMITS), /2\.0 GB/);
});

test("sizes read naturally", () => {
  assert.equal(formatBytes(512), "1 KB");
  assert.equal(formatBytes(5.5 * 1024 ** 2), "5.5 MB");
  assert.equal(formatBytes(300 * 1024 ** 2), "300 MB");
  assert.equal(formatBytes(2 * 1024 ** 3), "2.0 GB");
});

test("the next offset comes from the server's Range header", () => {
  assert.equal(nextOffset("bytes=0-8388607"), 8388608);
  assert.equal(nextOffset(null), 0);
  assert.equal(nextOffset("garbage"), 0);
});

test("a file is sent in chunks with correct Content-Range headers", async () => {
  const sent = [];
  const send = async ({ body, contentRange }) => {
    sent.push(contentRange);
    return body.end === 25 ? { status: 200 } : { status: 308, range: `bytes=0-${body.end - 1}` };
  };
  const progress = [];
  await uploadResumable("u", fakeFile(25), { send, chunkBytes: 10, onProgress: (loaded) => progress.push(loaded) });
  assert.deepEqual(sent, ["bytes 0-9/25", "bytes 10-19/25", "bytes 20-24/25"]);
  assert.equal(progress.at(-1), 25);
});

test("after a dropped connection the upload asks where to resume and continues", async () => {
  const sent = [];
  let dropped = false;
  const send = async ({ body, contentRange }) => {
    sent.push(contentRange);
    if (contentRange === "bytes */25") return { status: 308, range: "bytes=0-14" };
    if (body.start === 10 && !dropped) { dropped = true; throw new UploadError("network", "lost"); }
    return body.end === 25 ? { status: 200 } : { status: 308, range: `bytes=0-${body.end - 1}` };
  };
  await uploadResumable("u", fakeFile(25), { send, chunkBytes: 10, backoffMs: 0 });
  // The server had 15 bytes, so sending restarts at byte 15, not 10.
  assert.deepEqual(sent, ["bytes 0-9/25", "bytes 10-19/25", "bytes */25", "bytes 15-24/25"]);
});

test("an expired session and endless failures stop with our own message", async () => {
  await assert.rejects(uploadResumable("u", fakeFile(5), { send: async () => ({ status: 410 }) }),
    (error) => error.code === "expired" && error.message === UPLOAD_MESSAGES.expired);
  await assert.rejects(uploadResumable("u", fakeFile(5), {
    send: async () => { throw new UploadError("network", UPLOAD_MESSAGES.interrupted); }, backoffMs: 0,
  }), (error) => error.message === UPLOAD_MESSAGES.interrupted);
});

test("cancelling stops the upload", async () => {
  const controller = new AbortController();
  const send = async ({ signal }) => {
    controller.abort();
    if (signal.aborted) throw new DOMException("Upload cancelled.", "AbortError");
    return { status: 200 };
  };
  await assert.rejects(uploadResumable("u", fakeFile(5), { send, signal: controller.signal }),
    (error) => error.name === "AbortError");
});

test("upload API errors map to our own text", () => {
  const api = (status, detail) => ({ response: { status, data: { detail } } });
  const fallback = () => "fallback";
  assert.equal(uploadMessage(api(422, { code: "UNSUPPORTED_FILE", message: "x" }), fallback), UPLOAD_MESSAGES.unsupported);
  assert.equal(uploadMessage(api(429, { code: "TOO_MANY_UPLOADS" }), fallback), UPLOAD_MESSAGES.tooMany);
  assert.equal(uploadMessage(api(422, { code: "video_duration_limit" }), fallback), UPLOAD_MESSAGES.tooLong);
  assert.equal(uploadMessage(api(503, "File uploads are not available yet."), fallback), UPLOAD_MESSAGES.unavailable);
  assert.equal(uploadMessage(api(402, "credits"), fallback), "fallback");
  assert.equal(uploadMessage(new UploadError("expired", UPLOAD_MESSAGES.expired), fallback), UPLOAD_MESSAGES.expired);
});

test("the Reels page accepts video files only, with its own message", () => {
  const reels = videoOnly(LIMITS);
  assert.equal(allowsAudio(LIMITS), true);
  assert.equal(allowsAudio(reels), false);
  assert.equal(checkFile(fakeFile(10, "talk.mp4"), reels), null);
  assert.equal(checkFile(fakeFile(10, "song.mp3"), reels), UPLOAD_MESSAGES.videoOnly);
  assert.equal(checkFile(fakeFile(10, "song.mp3"), LIMITS), null);
  assert.ok(!acceptList(reels).includes(".mp3"));
  const refused = { response: { status: 422, data: { detail: { code: "REELS_NEED_VIDEO" } } } };
  assert.equal(uploadMessage(refused, () => "fallback"), UPLOAD_MESSAGES.videoOnly);
});
