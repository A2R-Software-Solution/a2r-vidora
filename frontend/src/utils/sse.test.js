import assert from "node:assert/strict";
import test from "node:test";
import { AnswerStreamError, createSseParser, isStreamRouteMissing, readAnswerStream } from "./sse.js";

const bytes = (text) => new TextEncoder().encode(text);
const parse = (chunks) => {
  const events = [];
  const parser = createSseParser((event) => events.push(event));
  chunks.forEach((chunk) => parser.push(chunk));
  parser.end();
  return events;
};
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const streamOf = (...chunks) => new ReadableStream({
  start(controller) { chunks.forEach((chunk) => controller.enqueue(bytes(chunk))); controller.close(); },
});
const DONE = { id: "1", question: "q", answer: "पूरा जवाब" };

test("events survive being cut at any byte, with every kind of line end", () => {
  for (const newline of ["\n", "\r\n", "\r"]) {
    const source = bytes((`: hello\n\n${event("token", { text: "नमस्ते 😀" })}: ping\n${event("done", DONE)}`).replaceAll("\n", newline));
    const whole = parse([source]);
    assert.deepEqual(whole.map((item) => item.event), ["token", "done"]);
    assert.equal(JSON.parse(whole[0].data).text, "नमस्ते 😀");
    for (let cut = 1; cut < source.length; cut += 1) {
      assert.deepEqual(parse([source.slice(0, cut), source.slice(cut)]), whole, `cut at ${cut}`);
    }
    assert.deepEqual(parse(Array.from(source, (byte) => Uint8Array.of(byte))), whole);
  }
});

test("field rules: no name, several data lines, no space, no data", () => {
  assert.deepEqual(parse([bytes("data:a\ndata: b\n\nevent: empty\n\ndata: c\nid: 4\n\n")]),
    [{ event: "message", data: "a\nb" }, { event: "message", data: "c" }]);
});

test("a last event without its blank line is still handed over", () => {
  assert.deepEqual(parse([bytes("event: done\ndata: {}")]), [{ event: "done", data: "{}" }]);
});

test("an answer: tokens in order, then the saved one; unknown events are ignored", async () => {
  const tokens = [];
  let active = 0;
  const saved = await readAnswerStream(streamOf(
    ": ping\n\n", event("token", { text: "पू" }) + event("token", { text: "रा" }) + event("later", { text: "x" }),
    event("done", DONE) + event("token", { text: "after the end" })),
  { onToken: (text) => tokens.push(text), onActivity: () => { active += 1; } });
  assert.deepEqual(saved, DONE);
  assert.equal(tokens.join(""), "पूरा");
  assert.equal(active, 3);
});

test("an error event and a stream that just ends are told apart", async () => {
  const kind = (body) => readAnswerStream(body).then(() => null, (error) => error instanceof AnswerStreamError && error.kind);
  assert.equal(await kind(streamOf(event("token", { text: "a" }), event("error", { detail: "x", code: "server_error" }))), "failed");
  assert.equal(await kind(streamOf(event("token", { text: "a" }))), "interrupted");
  assert.equal(await kind(streamOf('event: done\ndata: {"answer": "cut he')), "interrupted");
  assert.equal(await kind(streamOf()), "interrupted");
  assert.equal(await kind(new ReadableStream({ pull(controller) { controller.error(new Error("reset")); } })), "interrupted");
});

test("only a missing route falls back to the old endpoint", () => {
  assert.equal(isStreamRouteMissing(404, { detail: "Not Found" }), true);
  assert.equal(isStreamRouteMissing(405, { detail: "Method Not Allowed" }), true);
  assert.equal(isStreamRouteMissing(404, { detail: "Video not found." }), false);
  assert.equal(isStreamRouteMissing(404, "<html>"), false);
  assert.equal(isStreamRouteMissing(503, { detail: "Not Found" }), false);
});
