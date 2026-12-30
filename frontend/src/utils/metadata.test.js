import assert from "node:assert/strict";
import test from "node:test";
import { allMetadataText, metadataError, metadataKey, metadataRequest, readMetadata } from "./metadata.js";

test("a reel sends its range, a whole video neither time", () => {
  assert.deepEqual(metadataRequest({ start_time: 0, end_time: 30, title: "x" }, "hi"), { start_time: 0, end_time: 30, language: "hi" });
  assert.deepEqual(metadataRequest(null, "auto"), { start_time: null, end_time: null, language: "auto" });
  assert.notEqual(metadataKey("v", { start_time: 0, end_time: 30 }, "en"), metadataKey("v", null, "en"));
  assert.notEqual(metadataKey("v", null, "en"), metadataKey("v", null, "hi"));
});

test("only usable strings are shown", () => {
  assert.deepEqual(readMetadata({ titles: ["A", " A ", null, "B"], description: 5, hashtags: ["#One", "Two", { a: 1 }] }),
    { titles: ["A", "B"], description: "", hashtags: ["#One", "#Two"] });
  assert.equal(readMetadata({ titles: [], description: " " }), null);
  assert.equal(readMetadata("<html>"), null);
});

test("copy all joins what is there", () => {
  assert.equal(allMetadataText("Title", "About", ["#A", "#B"]), "Title\n\nAbout\n\n#A #B");
  assert.equal(allMetadataText("Title", "", []), "Title");
});

test("errors are plain sentences", () => {
  const message = (status, detail) => metadataError({ response: { status, data: { detail } } });
  assert.match(message(404, "Not Found"), /aren't available on this server/);
  assert.match(message(404, "Video not found."), /expired or is no longer/);
  assert.match(message(429, "20 per 1 hour"), /limit/);
  assert.match(message(503, "x"), /temporarily/);
  assert.equal(message(422, "No transcript for this part."), "No transcript for this part.");
  assert.equal(typeof message(422, [{ msg: "bad" }]), "string");
  assert.match(metadataError({ code: "ERR_NETWORK" }), /connect/);
  assert.match(metadataError(undefined), /try again/);
});
