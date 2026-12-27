import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_CAPTIONS, activeCaptionIndex, applyHinglish, autoSync, captionErrors, captionsForRequest, cleanText, hexToRgba, hindiLines,
  insertCaption, karaokeWords, mergeWithNext, previewScale, renderKey, restoreHindi, retimeCaption, setCaptionText, setCaptionTimes,
  settleCaption, splitCaption, validWordStarts,
} from "./reelEditor.js";

const line = (start, end, text = "hello") => ({ start, end, text });

test("captions are checked like the server does", () => {
  assert.deepEqual(captionErrors([line(0, 2), line(2, 4)], 30), []);
  assert.match(captionErrors([], 30)[0], /at least one/);
  assert.match(captionErrors([line(0, 2), line(1, 3)], 30).join(), /overlaps/);
  assert.match(captionErrors([line(0, 31)], 30).join(), /after the clip/);
  assert.match(captionErrors([line(3, 3)], 30).join(), /end after it starts/);
  assert.match(captionErrors([line(0, 2, "  ")], 30).join(), /empty/);
  assert.match(captionErrors([line(0, 2, "x".repeat(121))], 30).join(), /120/);
  assert.match(captionErrors(Array.from({ length: 61 }, (_, i) => line(i * 0.5, i * 0.5 + 0.4)), 60).join(), /at most 60/);
});

test("subtitle markup characters are stripped", () => {
  assert.equal(cleanText(" a {b}\\c <d>\n e "), "a b c d e");
});

test("auto sync spreads lines over the clip without gaps or overlap", () => {
  const synced = autoSync([line(5, 6, "short"), line(9, 9.5, "a much longer line of text"), line(1, 2, "  ")], 30);
  assert.equal(synced.length, 2);
  assert.equal(synced[0].start, 0);
  assert.equal(synced[0].end, synced[1].start);
  assert.equal(synced[1].end, 30);
  assert.ok(synced[1].end - synced[1].start > synced[0].end - synced[0].start);
  assert.deepEqual(captionErrors(synced, 30), []);
  assert.deepEqual(autoSync([], 30), []);
});

test("the active caption follows the playback time", () => {
  const captions = [line(0, 2), line(3, 5)];
  assert.equal(activeCaptionIndex(captions, 1), 0);
  assert.equal(activeCaptionIndex(captions, 2.5), -1);
  assert.equal(activeCaptionIndex(captions, 3), 1);
  assert.equal(activeCaptionIndex(captions, 5), -1);
});

test("karaoke lights words in order", () => {
  const lit = (time) => karaokeWords("one two three", 0, 3, time).map((item) => item.lit);
  assert.deepEqual(lit(0), [true, false, false]);
  assert.deepEqual(lit(3), [true, true, true]);
  assert.deepEqual(lit(-1), [false, false, false]);
});

test("scale and colours", () => {
  assert.equal(previewScale(540, 960), 0.5);
  assert.equal(previewScale(960, 540), 0.5);
  assert.equal(hexToRgba("#FF8000", 50), "rgba(255, 128, 0, 0.5)");
  assert.equal(hexToRgba("nope", 200), "rgba(0, 0, 0, 1)");
});

test("requests carry rounded, cleaned captions", () => {
  assert.deepEqual(captionsForRequest([line(0.123456, 1.987654, " hi <b> ")]), [{ start: 0.12, end: 1.99, text: "hi b" }]);
});

const timed = (start, end, text, word_starts) => ({ start, end, text, word_starts });
const times = ({ start, end, text, word_starts }) => (word_starts ? [start, end, text, word_starts] : [start, end, text]);

test("known word times drive the highlight, and only while they fit the text", () => {
  const caption = timed(0, 3, "one two three", [0, 2, 2.5]);
  const lit = (item, time) => karaokeWords(item.text, item.start, item.end, time, validWordStarts(item)).map((word) => word.lit);
  assert.deepEqual(lit(caption, 1.9), [true, false, false]);
  assert.deepEqual(lit(caption, 2.1), [true, true, false]);
  // Two words now: back to the approximation.
  assert.deepEqual(lit({ ...caption, text: "one two" }, 1.9), [true, true]);
  for (const bad of [[0, 2], [0, 2, 1], [0, 2, 9], [0, NaN, 2], "x", null]) assert.equal(validWordStarts({ ...caption, word_starts: bad }), null);
});

test("changing a word keeps the word times, changing the count drops them", () => {
  const [kept] = setCaptionText([timed(0, 2, "helo world", [0, 1])], 0, "hello world");
  assert.deepEqual(settleCaption(kept).word_starts, [0, 1]);
  const [dropped] = setCaptionText([timed(0, 2, "hello world", [0, 1])], 0, "hello big world");
  assert.equal("word_starts" in settleCaption(dropped), false);
  // Half way through retyping a word, the times are only set aside.
  const [half] = setCaptionText([timed(0, 2, "hello world", [0, 1])], 0, "hello ");
  assert.equal(validWordStarts(half), null);
  assert.deepEqual(validWordStarts(setCaptionText([half], 0, "hello there")[0]), [0, 1]);
});

test("new line times and auto sync stretch the word times", () => {
  assert.deepEqual(times(retimeCaption(timed(2, 4, "a b", [2, 3]), 10, 14)), [10, 14, "a b", [10, 12]]);
  assert.deepEqual(times(setCaptionTimes([timed(2, 4, "a b", [2, 3])], 0, { start: 3 })[0]), [3, 4, "a b", [3, 3.5]]);
  assert.equal("word_starts" in retimeCaption(timed(2, 4, "a b", [2, 3]), 5, 4), false);
  const synced = autoSync([timed(5, 6, "a b", [5, 5.5]), timed(7, 9, "c d", [7, 8])], 20);
  assert.deepEqual(synced.map(times), [[0, 10, "a b", [0, 5]], [10, 20, "c d", [10, 15]]]);
});

test("split uses the word's own time, else its share of the line", () => {
  const known = splitCaption([timed(0, 4, "one two three four", [0, 0.5, 3, 3.5])], 0, 8);
  assert.deepEqual(known.captions.map(times), [[0, 3, "one two", [0, 0.5]], [3, 4, "three four", [3, 3.5]]]);
  assert.equal(known.index, 1);
  const guessed = splitCaption([line(0, 4, "one two six ten")], 0, 7);
  assert.deepEqual(guessed.captions.map(times), [[0, 2, "one two"], [2, 4, "six ten"]]);
  // Inside a word the nearest gap wins: "th|ree" goes to the second line, "thre|e" to the first.
  assert.equal(splitCaption([line(0, 4, "one three six")], 0, 6).captions[0].text, "one");
  assert.equal(splitCaption([line(0, 4, "one three six")], 0, 8).captions[0].text, "one three");
  assert.deepEqual(captionErrors(known.captions, 30), []);
});

test("a split that cannot be made says why", () => {
  assert.match(splitCaption([line(0, 4, "one")], 0, 1).error, /only one word/);
  assert.match(splitCaption([line(0, 4, "one two")], 0, 0).error, /Click in the text/);
  assert.match(splitCaption([line(0, 4, "one two ")], 0, 8).error, /Click in the text/);
  assert.match(splitCaption([line(0, 4, "one two")], 0, null).error, /Click in the text/);
  assert.match(splitCaption([line(0, 0.15, "one two")], 0, 3).error, /too short/);
  const full = Array.from({ length: MAX_CAPTIONS }, (_, i) => line(i, i + 0.9, "one two"));
  assert.match(splitCaption(full, 0, 3).error, /60 caption lines/);
  assert.match(insertCaption(full, 0, 60).error, /60 caption lines/);
});

test("merge joins text, time and word times", () => {
  const both = mergeWithNext([timed(0, 2, "a b", [0, 1]), timed(3, 4, "c", [3]), line(5, 6)], 0);
  assert.deepEqual(both.captions.map(times), [[0, 4, "a b c", [0, 1, 3]], [5, 6, "hello"]]);
  const mixed = mergeWithNext([timed(0, 2, "a b", [0, 1]), line(3, 4, "c")], 0);
  assert.deepEqual(times(mixed.captions[0]), [0, 4, "a b c"]);
  assert.match(mergeWithNext([line(0, 1)], 0).error, /no line after/);
  assert.match(mergeWithNext([line(0, 1, "x".repeat(70)), line(1, 2, "y".repeat(70))], 0).error, /120/);
});

test("a line can be inserted anywhere without overlap", () => {
  const spaced = [line(1, 4), line(8, 10)];
  assert.deepEqual(insertCaption(spaced, 0, 30).captions.map(times)[1], [4, 6, "New caption"]);
  assert.deepEqual(insertCaption(spaced, 1, 30).captions.map(times)[2], [10, 12, "New caption"]);
  assert.deepEqual(insertCaption(spaced, -1, 30).captions.map(times)[0], [0, 1, "New caption"]);
  assert.deepEqual(insertCaption([], -1, 30).captions.map(times), [[0, 2, "New caption"]]);
  // No free time: the longer neighbour gives some of its own.
  const tight = insertCaption([timed(0, 4, "a b", [0, 2]), line(4, 5)], 0, 5);
  assert.deepEqual(tight.captions.map(times), [[0, 2, "a b", [0, 1]], [2, 4, "New caption"], [4, 5, "hello"]]);
  assert.deepEqual(insertCaption([line(0, 0.6), line(0.6, 5)], 0, 5).captions.map(times), [[0, 0.6, "hello"], [0.6, 2.6, "New caption"], [2.6, 5, "hello"]]);
  assert.deepEqual(insertCaption([line(0, 20)], 0, 20).captions.map(times), [[0, 18, "hello"], [18, 20, "New caption"]]);
  assert.match(insertCaption([line(0, 0.6), line(0.6, 1.2)], 0, 1.2).error, /no room/);
});

test("Hinglish converts only Hindi lines and can be taken back", () => {
  const captions = [{ ...timed(0, 2, "नमस्ते दोस्तों", [0, 1]), id: "a" }, { ...line(2, 4, "hello"), id: "b" }, { ...timed(4, 6, "यह है", [4, 5]), id: "c" }];
  const lines = hindiLines(captions);
  assert.deepEqual(lines.map((item) => item.id), ["a", "c"]);
  const latin = applyHinglish(captions, lines, ["namaste dosto", "yeh hai na"]);
  assert.deepEqual(latin.map(times), [[0, 2, "namaste dosto", [0, 1]], [2, 4, "hello"], [4, 6, "yeh hai na"]]);
  assert.deepEqual(restoreHindi(latin).map((item) => item.text), captions.map((item) => item.text));
  // A line changed while the request ran is left alone.
  assert.equal(applyHinglish(setCaptionText(captions, 0, "mine"), lines, ["namaste dosto", ""])[0].text, "mine");
  // Splitting a converted line splits its Hindi too.
  assert.deepEqual(restoreHindi(splitCaption(latin, 0, 7).captions).slice(0, 2).map((item) => item.text), ["नमस्ते", "दोस्तों"]);
});

test("word times are sent only for lines that have good ones, and nothing else is", () => {
  const sent = captionsForRequest([
    { ...timed(0, 2, "a <b>", [0.001, 1.23456]), id: "x", auto: true, hindi: "क ख", cut: true },
    { ...timed(2, 4, "a b c", [2, 3]), id: "y" }, { ...line(4, 5), id: "z", auto: false }]);
  assert.deepEqual(sent, [{ start: 0, end: 2, text: "a b", word_starts: [0, 1.23] }, { start: 2, end: 4, text: "a b c" }, { start: 4, end: 5, text: "hello" }]);
});

test("a render is recognised by its range, look and captions", () => {
  const request = (captions, size = 64) => ({ ratio: "9:16", style: { size }, captions: captionsForRequest(captions) });
  const range = { start_time: 10, end_time: 40 };
  const key = renderKey(range, request([line(0, 2)]));
  // A clip that also carries a title or a job is the same clip.
  assert.equal(renderKey({ ...range, title: "Idea" }, request([{ ...line(0, 2), id: "line-9", auto: true }])), key);
  assert.notEqual(renderKey({ ...range, end_time: 41 }, request([line(0, 2)])), key);
  assert.notEqual(renderKey(range, request([line(0, 2, "changed")])), key);
  assert.notEqual(renderKey(range, request([line(0, 2)], 80)), key);
});
