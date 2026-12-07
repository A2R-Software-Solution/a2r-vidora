import { test } from "node:test";
import assert from "node:assert/strict";
import { isReelsOnly, previousVideoKey, REELS_VIDEO_ID_STORAGE_KEY, uploadKeptForReels,
  VIDEO_ID_STORAGE_KEY } from "./videoStorage.js";

function useStorage(values) {
  const store = new Map(Object.entries(values));
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null };
}

test("Analyze never offers the video uploaded for reels", () => {
  useStorage({ [REELS_VIDEO_ID_STORAGE_KEY]: "r" });
  assert.equal(previousVideoKey("analyze"), null);
  assert.equal(previousVideoKey("reels"), REELS_VIDEO_ID_STORAGE_KEY);
});

test("Reels prefers its own upload and falls back to the shared video", () => {
  useStorage({ [VIDEO_ID_STORAGE_KEY]: "v", [REELS_VIDEO_ID_STORAGE_KEY]: "r" });
  assert.equal(previousVideoKey("reels"), REELS_VIDEO_ID_STORAGE_KEY);
  assert.equal(previousVideoKey("analyze"), VIDEO_ID_STORAGE_KEY);
  useStorage({ [VIDEO_ID_STORAGE_KEY]: "v" });
  assert.equal(previousVideoKey("reels"), VIDEO_ID_STORAGE_KEY);
});

test("only a Reels upload is hidden from Analyze", () => {
  assert.equal(isReelsOnly({ purpose: "reels" }), true);
  assert.equal(isReelsOnly({ purpose: "analyze" }), false);
  assert.equal(isReelsOnly(null), false);
});

test("reels can be cut only while the kept video has not expired", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  const kept = { purpose: "reels", has_video: true, upload_file_expires_at: "2026-12-07T11:00:00Z" };
  assert.equal(uploadKeptForReels(kept, now), true);
  assert.equal(uploadKeptForReels({ ...kept, upload_file_expires_at: "2026-12-07T09:00:00Z" }, now), false);
  assert.equal(uploadKeptForReels({ ...kept, upload_file_expires_at: null }, now), false);
  assert.equal(uploadKeptForReels({ ...kept, has_video: false }, now), false);
  assert.equal(uploadKeptForReels({ ...kept, purpose: "analyze" }, now), false);
});
