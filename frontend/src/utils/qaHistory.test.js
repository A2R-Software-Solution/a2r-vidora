import assert from "node:assert/strict";
import test from "node:test";
import { findSavedAnswer, mergeHistory } from "./qaHistory.js";

const item = (id, extra) => ({ id, question: `q${id}`, answer: `a${id}`, ...extra });
const ids = (items) => items.map(({ id }) => id).join(" ");

test("history arrives newest first and is shown oldest first", () => {
  assert.equal(ids(mergeHistory([], [item(3), item(2), item(1)])), "1 2 3");
});

test("answers missing from the page of history keep their place", () => {
  assert.equal(ids(mergeHistory([item(9)], [item(2), item(1)])), "1 2 9"); // finished while history loaded
  assert.equal(ids(mergeHistory([item(1), item(2), item(3)], [item(4), item(3)])), "1 2 3 4"); // paged out
  const partial = item("local-1", { note: "stopped" });
  assert.equal(ids(mergeHistory([item(1), partial, item(2)], [item(2), item(1)])), "1 local-1 2");
});

test("a cut answer gives way to the saved one", () => {
  const partial = item("local-1", { note: "interrupted", question: "same" });
  assert.equal(ids(mergeHistory([item(1), partial], [item(2, { question: "same" }), item(1)])), "1 2");
  assert.equal(ids(mergeHistory([item(1, { question: "same" }), partial], [item(1, { question: "same" })])), "1 local-1");
});

test("the saved answer is a new one, not the same question asked before", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");
  const old = item(1, { question: "same", created_at: "2026-12-20T10:00:00Z" });
  const fresh = item(2, { question: "same", created_at: "2026-12-27T09:59:30Z" });
  assert.equal(findSavedAnswer([old], "same", new Set([1]), now), null);
  assert.equal(findSavedAnswer([fresh, old], "same", new Set([1]), now), fresh);
  assert.equal(findSavedAnswer([old], "same", null, now), null);
  assert.equal(findSavedAnswer([fresh, old], "same", null, now), fresh);
  assert.equal(findSavedAnswer([fresh], "other", new Set(), now), null);
});
