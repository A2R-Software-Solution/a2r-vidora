import test from "node:test";
import assert from "node:assert/strict";
import { addIdeas, cardKey, ideaScore, isNoSpeech, rankIdeas, shortCards, shortError, isShortExpired, isShortPending } from "./shorts.js";

test("changing suggestions keeps existing generated clips visible without duplicating matches", () => {
  const jobs = [{ id: "a", start_time: 0, end_time: 30, status: "completed" },
    { id: "b", start_time: 60, end_time: 90, status: "rendering" }];
  const cards = shortCards([{ title: "New title", start_time: 0, end_time: 30 }], jobs);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].title, "New title");
  assert.equal(cards[0].job.id, "a");
  assert.equal(cards[1].job.id, "b");
});

test("jobs restore without regenerating suggestions", () => {
  assert.equal(shortCards([], [{ id: "a", start_time: 0, end_time: 30 }])[0].job.id, "a");
});

test("expiry hides completed media before scheduled cleanup", () => {
  const now = Date.parse("2026-10-05T10:00:00Z");
  assert.equal(isShortExpired({ status: "completed", expires_at: "2026-10-05T09:59:00Z" }, now), true);
  assert.equal(isShortExpired({ status: "completed", expires_at: "2026-10-05T10:01:00Z" }, now), false);
  assert.equal(isShortPending({ status: "rendering" }), true);
  assert.equal(isShortPending({ status: "failed" }), false);
});

test("validation error arrays are never rendered as React children", () => {
  const text = shortError({ response: { status: 422, data: { detail: [{ msg: "invalid range" }] } } });
  assert.equal(typeof text, "string");
  assert.match(shortError({ response: { status: 410 } }), /expired/);
  assert.match(shortError({ response: { status: 429 } }), /Wait/);
});

test("a range shows its newest reel, and earlier versions stay downloadable at the end", () => {
  const job = (id, start, created_at) => ({ id, start_time: start, end_time: start + 30, status: "completed", created_at });
  const jobs = [job("old", 0, "2026-10-05T10:00:00Z"), job("new", 0, "2026-10-05T12:00:00Z"), job("other", 60, "2026-10-05T11:00:00Z"),
    job("other-2", 60, "2026-10-05T11:30:00.5Z"), job("mid", 0, "2026-10-05T11:00:00Z")];
  assert.deepEqual(shortCards([{ title: "Idea", start_time: 0, end_time: 30 }], jobs).map((card) => card.job.id), ["new", "other-2", "mid", "other", "old"]);
  const cards = shortCards([], jobs);
  assert.deepEqual(cards.map((card) => [card.job.id, !!card.older]), [["new", false], ["other-2", false], ["mid", true], ["other", true], ["old", true]]);
  assert.equal(new Set(cards.map(cardKey)).size, 5);
  // A later version that failed must not hide the reel the user already has.
  const failed = { ...job("failed", 0, "2026-10-05T13:00:00Z"), status: "failed" };
  assert.deepEqual(shortCards([], [...jobs, failed]).map((card) => card.job.id), ["failed", "other-2", "new", "mid", "other", "old"]);
  const gone = { ...job("gone", 0, "2026-10-05T09:00:00Z"), expires_at: "2026-10-05T10:00:00Z" };
  assert.ok(!shortCards([], [...jobs, gone]).some((card) => card.job.id === "gone"));
  // Without dates the last one listed is the newest.
  assert.equal(shortCards([], [{ id: "a", start_time: 0, end_time: 30 }, { id: "b", start_time: 0, end_time: 30 }])[0].job.id, "b");
});

test("ideas are ranked by score, and an older server's order is kept", () => {
  const idea = (start_time, score) => ({ start_time, end_time: start_time + 30, score });
  assert.deepEqual(rankIdeas([idea(0, 60), idea(1, 91), idea(2, 60)]).map((item) => item.start_time), [1, 0, 2]);
  assert.deepEqual(rankIdeas([idea(0, null), idea(1, 91), idea(2)]).map((item) => item.start_time), [0, 1, 2]);
  assert.equal(ideaScore(idea(0, 0)), 0);
  assert.equal(ideaScore(idea(0, 250)), 100);
  assert.equal(ideaScore({}), null);
  assert.equal(ideaScore({ score: "87" }), null);
  const known = addIdeas([], [idea(0, 5), idea(0, 7)], 1);
  assert.equal(known.length, 1);
  assert.deepEqual(addIdeas(known, [idea(0, 9), idea(5, 3)], 2).map((item) => [item.start_time, item.batch]), [[0, 1], [5, 2]]);
});

test("a range without speech is told apart from other refusals", () => {
  const refusal = (status, detail) => ({ response: { status, data: { detail } } });
  assert.equal(isNoSpeech(refusal(422, "This range has no transcript for captions.")), true);
  assert.equal(isNoSpeech(refusal(422, "Clip exceeds the video duration.")), false);
  assert.equal(isNoSpeech(refusal(422, { code: "SHORTS_UNAVAILABLE_FOR_UPLOAD" })), false);
  assert.equal(isNoSpeech(new Error("offline")), false);
});
