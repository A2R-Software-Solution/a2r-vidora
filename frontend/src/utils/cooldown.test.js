import test from "node:test";
import assert from "node:assert/strict";
import { createCooldown, waitText } from "./cooldown.js";
import { mergeError, mergeRepeatMessage, mergeSignature, startMergeCooldown } from "./audioMerge.js";

test("an action is blocked only for its own key and only until the time is up", () => {
  let time = 1000;
  const cooldown = createCooldown(5000, () => time);
  assert.equal(cooldown.secondsLeft("a"), 0);
  cooldown.start("a");
  assert.equal(cooldown.secondsLeft("a"), 5);
  assert.equal(cooldown.secondsLeft("b"), 0);
  time += 4500;
  assert.equal(cooldown.secondsLeft("a"), 1);
  time += 500;
  assert.equal(cooldown.secondsLeft("a"), 0);
});

test("waits read naturally", () => {
  assert.equal(waitText(1), "1 second");
  assert.equal(waitText(59), "59 seconds");
  assert.equal(waitText(60), "1 minute");
  assert.equal(waitText(61), "2 minutes");
});

test("the same merge cannot be sent twice in a row, a changed one can", () => {
  const request = (end, size = 10) => ({ spec: { tracks: [{ end_time: end }] }, files: [{ name: "a.mp3", size, lastModified: 1 }] });
  const sent = mergeSignature(request(30));
  assert.equal(mergeRepeatMessage(sent), "");
  startMergeCooldown(sent);
  assert.match(mergeRepeatMessage(mergeSignature(request(30))), /already/);
  assert.equal(mergeRepeatMessage(mergeSignature(request(31))), "");
  assert.equal(mergeRepeatMessage(mergeSignature(request(30, 11))), "");
});

test("a rate limit says how long to wait when the server tells us", () => {
  assert.match(mergeError({ response: { status: 429, headers: { "retry-after": "20" } } }), /20 seconds/);
  assert.match(mergeError({ response: { status: 429, headers: { "retry-after": "1800" } } }), /30 minutes/);
  assert.match(mergeError({ response: { status: 429 } }), /Wait a while/);
});
