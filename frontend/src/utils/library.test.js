import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIBRARY_PAGE_SIZE, allReels, expiryWarning, filterItems, isItemPending, isProfileMissing, isRouteMissing, libraryError,
  liveItems, mergePage, pageFromVideos, reelDownloadError, refreshOffsets, rememberVideo, retentionText, videoActions,
} from "./library.js";
import { FALLBACK_PLANS } from "./pricing.js";
import { REELS_VIDEO_ID_STORAGE_KEY, previousVideoKey } from "./videoStorage.js";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const at = (hours) => new Date(NOW + hours * 3600000).toISOString();
const video = (id, created = 0, extra = {}) => ({
  id, title: `Video ${id}`, status: "completed", source_type: "youtube", purpose: "analyze",
  created_at: at(created), expires_at: at(24), ...extra,
});
const item = (id, created, extra, reels = []) => ({ video: video(id, created, extra), reels });
const page = (items, total, offset = 0) => ({ items, total, limit: LIBRARY_PAGE_SIZE, offset });
const ids = (items) => items.map((entry) => entry.video.id).join("");

test("a next page that overlaps after a new video adds no duplicates", () => {
  const first = mergePage([], page([item("c", -1), item("b", -2)], 4));
  assert.equal(ids(mergePage(first, page([item("b", -2), item("a", -3)], 5, 2))), "cba");
});

test("a refresh updates, adds and removes, but keeps the older pages", () => {
  const loaded = [item("d", -1, { status: "processing" }), item("c", -2), item("b", -3), item("a", -4)];
  const merged = mergePage(loaded, page([item("e", 0), item("d", -1), item("b", -3)], 4));
  assert.equal(ids(merged), "edba"); // c is gone from the server
  assert.equal(merged[1].video.status, "completed");
  assert.equal(ids(mergePage(loaded, page([item("d", -1)], 1))), "d");
  assert.equal(ids(mergePage(loaded, page([], 0))), "");
  assert.equal(ids(mergePage(loaded, page([], 4, 4))), "dcba");
});

test("expired videos and reels are not shown", () => {
  const reels = [{ id: "r1", status: "completed", expires_at: at(1) }, { id: "r2", status: "completed", expires_at: at(-1) },
    { id: "r3", status: "expired", expires_at: at(1) }];
  const live = liveItems([item("a", -1, {}, reels), item("b", -30, { expires_at: at(0) })], NOW);
  assert.equal(ids(live), "a");
  assert.deepEqual(live[0].reels.map((reel) => reel.id), ["r1"]);
  assert.equal(liveItems([{ video: video("a"), reels: null }], NOW)[0].reels, null);
});

test("only pages with unfinished work are read again", () => {
  const many = Array.from({ length: 45 }, (_, i) => item(`v${i}`, -i));
  assert.deepEqual(refreshOffsets(many), [0]);
  many[41] = item("v41", -41, {}, [{ status: "queued" }]);
  assert.deepEqual(refreshOffsets(many), [0, 40]);
  assert.equal(isItemPending(many[41]), true);
  assert.equal(isItemPending(item("p", 0, { status: "processing" })), true);
  assert.equal(isItemPending({ video: video("a"), reels: null }), false);
});

test("the expiry warning appears only near the end", () => {
  assert.equal(expiryWarning(at(4), NOW), null);
  assert.equal(expiryWarning(at(2.5), NOW), "Removed in about 2 hours");
  assert.equal(expiryWarning(at(1), NOW), "Removed in about 1 hour");
  assert.equal(expiryWarning(at(1 / 60), NOW), "Removed in 1 minute");
  assert.equal(expiryWarning(at(0.005), NOW), "Removed in less than a minute");
  assert.equal(expiryWarning(undefined, NOW), null);
});

test("actions follow where the video came from", () => {
  const can = (extra) => { const { analyze, reels } = videoActions(video("a", 0, extra), NOW); return [analyze, reels]; };
  const kept = { source_type: "upload", purpose: "reels", has_video: true, upload_file_expires_at: at(5) };
  assert.deepEqual(can({}), [true, true]);
  assert.deepEqual(can({ source_type: undefined, purpose: undefined }), [true, true]); // older backend
  assert.deepEqual(can({ status: "failed" }), [false, false]);
  assert.deepEqual(can({ source_type: "upload" }), [true, false]);
  assert.deepEqual(can(kept), [false, true]);
  assert.deepEqual(can({ ...kept, status: "processing", has_video: null }), [false, true]);
  assert.deepEqual(can({ ...kept, has_video: false }), [false, false]);
  assert.deepEqual(can({ ...kept, upload_file_expires_at: at(-1) }), [false, false]);
  assert.match(videoActions(video("a", 0, { ...kept, upload_file_expires_at: at(-1) }), NOW).note, /has been removed/);
  assert.match(videoActions(video("a", 0, kept), NOW).note, /can be made until/);
});

test("search matches every word of the title", () => {
  const items = [item("a", 0, { title: "Physics Lecture 4" }), item("b", -1, { title: "Cooking" }), item("c", -2, { title: null })];
  assert.equal(ids(filterItems(items, "  lecture PHYS ")), "a");
  assert.equal(ids(filterItems(items, " ")), "abc");
  assert.equal(ids(filterItems(items, "youtube")), "c");
});

test("the reels list is newest first and survives unknown reels", () => {
  const reel = (id, hours) => ({ id, created_at: at(hours) });
  const list = allReels([item("a", 0, {}, [reel("1", -3)]), item("b", -1, {}, [reel("2", -1)]), { video: video("c"), reels: null }]);
  assert.deepEqual(list.map((entry) => entry.reel.id + entry.video.id), ["2b", "1a"]);
});

test("an older backend's video list becomes one page", () => {
  assert.deepEqual(pageFromVideos([{ id: "a" }]), { items: [{ video: { id: "a" }, reels: null }], total: 1, limit: 1, offset: 0 });
  assert.equal(pageFromVideos(null).total, 0);
});

test("only a missing route falls back; a missing profile does not", () => {
  const error = (status, detail) => ({ response: { status, data: { detail } } });
  assert.equal(isRouteMissing(error(404, "Not Found")), true);
  assert.equal(isRouteMissing(error(404, "No account found for this Firebase user.")), false);
  assert.equal(isProfileMissing(error(404, "No account found for this Firebase user.")), true);
  assert.equal(isProfileMissing(error(401, "x")), false);
  assert.match(libraryError(error(401)), /sign in/);
  assert.match(reelDownloadError(error(410)), /removed/);
});

test("an opened video is the one each tool page offers to resume", () => {
  const store = new Map([[REELS_VIDEO_ID_STORAGE_KEY, "old"]]);
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key) };
  const offered = (mode) => store.get(previousVideoKey(mode));
  rememberVideo(video("link"), "analyze");
  assert.deepEqual([offered("analyze"), offered("reels")], ["link", "old"]);
  rememberVideo(video("link"), "reels");
  assert.deepEqual([offered("analyze"), offered("reels")], ["link", "link"]);
  rememberVideo(video("file", 0, { source_type: "upload", purpose: "reels" }), "reels");
  assert.deepEqual([offered("analyze"), offered("reels")], ["link", "file"]);
});

test("the retention text uses the plan's hours", () => {
  assert.match(retentionText(FALLBACK_PLANS), /up to 24 hours .* or 7 days/);
  assert.match(retentionText({ free_retention_hours: 48, paid_retention_hours: 720 }), /up to 2 days .* or 30 days/);
});
