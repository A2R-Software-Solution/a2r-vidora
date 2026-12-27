import assert from "node:assert/strict";
import test from "node:test";
import {
  createTimeline, defaultRange, moveEdge, moveRange, shiftCaptions, timelineReducer, trimWindow,
} from "./reelTimeline.js";
import {
  captionErrors, captionsForRequest, insertCaption, mergeWithNext, setCaptionText, setCaptionTimes, splitCaption, validWordStarts,
} from "./reelEditor.js";

const range = (start_time, end_time) => ({ start_time, end_time });
const line = (start, end, text = "hello there", word_starts) => ({ start, end, text, ...(word_starts ? { word_starts } : {}) });
const plain = (captions) => captions.map(({ start, end, text }) => [start, end, text]);
const run = (timeline, ...actions) => actions.reduce(timelineReducer, timeline);

// A fake transcript: one word every half second of the video, four words a line.
function draftOf({ start_time, end_time }, { timed = true } = {}) {
  const lines = [];
  for (let at = Math.floor(start_time / 2) * 2; at < end_time; at += 2) {
    const words = [0, 1, 2, 3].map((i) => ({ word: `w${at * 2 + i}`, at: at + i / 2 })).filter((w) => w.at >= start_time && w.at < end_time);
    if (!words.length) continue;
    lines.push(line(words[0].at - start_time, Math.min(end_time, words[words.length - 1].at + 0.5) - start_time,
      words.map((w) => w.word).join(" "), timed ? words.map((w) => w.at - start_time) : undefined));
  }
  return lines;
}
const opened = (clip, options) => run(createTimeline(clip), { type: "draft", range: clip, captions: draftOf(clip, options) });
const trimmed = (timeline, clip, options) => run(timeline, { type: "trim", range: clip }, { type: "draft", range: clip, captions: draftOf(clip, options) });
const retype = (timeline, index, text) => run(timeline, { type: "edit", key: "t", captions: setCaptionText(timeline.present.captions, index, text) }, { type: "settle" });
const allWords = (timeline) => timeline.present.captions.map((caption) => caption.text).join(" ").split(" ");

test("a handle stops at 20 and 60 seconds and at the ends of the video", () => {
  assert.deepEqual(moveEdge(range(100, 130), "start", 125, 600), range(110, 130));
  assert.deepEqual(moveEdge(range(100, 130), "start", 10, 600), range(70, 130));
  assert.deepEqual(moveEdge(range(100, 130), "end", 101, 600), range(100, 120));
  assert.deepEqual(moveEdge(range(100, 130), "end", 500, 600), range(100, 160));
  assert.deepEqual(moveEdge(range(100, 130), "end", 500, 140), range(100, 140));
  assert.deepEqual(moveEdge(range(0, 30), "start", -5, 600), range(0, 30));
  assert.deepEqual(moveEdge(range(100, 130), "start", 104.6, 600), range(105, 130));
  assert.deepEqual(moveEdge(range(100, 130), "end", 140, null), range(100, 140));
});

test("a typed time carries the other edge along", () => {
  assert.deepEqual(moveEdge(range(0, 30), "start", 300, 600, { carry: true }), range(300, 330));
  assert.deepEqual(moveEdge(range(0, 30), "start", 5, 600, { carry: true }), range(5, 30));
  assert.deepEqual(moveEdge(range(0, 30), "end", 300, 600, { carry: true }), range(270, 300));
  assert.deepEqual(moveEdge(range(0, 30), "start", 599, 600, { carry: true }), range(580, 600));
  assert.deepEqual(moveEdge(range(40, 70), "end", 5, 600, { carry: true }), range(0, 20));
  assert.deepEqual(moveRange(range(10, 40), -20, 600), range(0, 30));
  assert.deepEqual(moveRange(range(10, 40), 595, 600), range(570, 600));
});

test("the first range of an own clip follows the player and fits the video", () => {
  assert.deepEqual(defaultRange(12.7, 600), range(12, 42));
  assert.deepEqual(defaultRange(undefined, 600), range(0, 30));
  assert.deepEqual(defaultRange(595, 600), range(570, 600));
  assert.deepEqual(defaultRange(3, 25), range(0, 25));
  assert.deepEqual(defaultRange(5, null), range(5, 35));
  assert.equal(defaultRange(0, 19), null);
});

test("the trim window stays put until the clip nears its edge", () => {
  const first = trimWindow(null, range(200, 230), 600);
  assert.deepEqual(first, { start: 155, end: 275 });
  assert.equal(trimWindow(first, range(190, 240), 600), first);
  assert.notEqual(trimWindow(first, range(156, 200), 600), first);
  assert.deepEqual(trimWindow(null, range(0, 30), 45), { start: 0, end: 45 });
  const start = trimWindow(null, range(0, 30), 600);
  assert.equal(trimWindow(start, range(0, 40), 600), start);
  // A clip that ends after a rounded-down duration still settles on one window.
  const over = trimWindow(null, range(70, 101), 100);
  assert.deepEqual(over, { start: 0, end: 101 });
  assert.equal(trimWindow(over, range(70, 101), 100), over);
});

test("untouched captions become the new range's transcript as it is", () => {
  const timeline = trimmed(opened(range(100, 130)), range(104, 140));
  assert.deepEqual(captionsForRequest(timeline.present.captions), captionsForRequest(draftOf(range(104, 140))));
  assert.equal(timeline.present.edited, false);
});

test("a later start shifts edited lines and their word times", () => {
  let timeline = retype(opened(range(100, 130)), 5, "my own words here");
  assert.deepEqual(plain(timeline.present.captions)[5], [10, 12, "my own words here"]);
  timeline = trimmed(timeline, range(104, 130));
  assert.deepEqual(plain(timeline.present.captions)[3], [6, 8, "my own words here"]);
  assert.deepEqual(timeline.present.captions[3].word_starts, [6, 6.5, 7, 7.5]);
  assert.equal(timeline.present.captions.length, 13);
  assert.deepEqual(captionErrors(timeline.present.captions, 26), []);
});

test("an earlier start and a later end are filled from the transcript, once", () => {
  for (const options of [{ timed: true }, { timed: false }]) {
    let timeline = retype(opened(range(100, 130), options), 5, "my own words here");
    timeline = trimmed(timeline, range(95, 137), options);
    const { captions } = timeline.present;
    assert.deepEqual(captionErrors(captions, 42), []);
    assert.deepEqual(plain(captions).find((caption) => caption[2] === "my own words here"), [15, 17, "my own words here"]);
    const words = allWords(timeline);
    assert.equal(new Set(words).size, words.length, "no word twice");
    assert.ok(words.includes("w273"), "the new end has captions");
    assert.ok(words.includes("w191"), "the new start has captions");
  }
});

test("a line at the old edge is completed when it was not edited", () => {
  // 129 cuts the line that runs from 128 to 130.
  const timeline = trimmed(retype(opened(range(100, 129)), 0, "mine"), range(100, 135));
  assert.ok(plain(timeline.present.captions).some((caption) => caption[2] === "w256 w257 w258 w259"));
  assert.equal(timeline.present.captions[0].text, "mine");
});

test("deleted lines stay deleted when the clip grows", () => {
  let timeline = opened(range(100, 130));
  timeline = run(timeline, { type: "edit", captions: timeline.present.captions.filter((_, index) => index !== 4) });
  timeline = trimmed(timeline, range(98, 134));
  assert.ok(!allWords(timeline).includes("w216"));
  assert.ok(allWords(timeline).includes("w196"));
  assert.ok(allWords(timeline).includes("w266"));
});

test("trimming back brings back what the shorter clip had cut off", () => {
  const edited = retype(opened(range(100, 130)), 0, "first line of mine");
  const back = run(trimmed(edited, range(108, 130)), { type: "trim", range: range(100, 130) });
  assert.deepEqual(plain(back.present.captions), plain(edited.present.captions));
  assert.equal(back.present.filled, true);
  // Through a third range, too.
  const wider = trimmed(trimmed(edited, range(108, 130)), range(98, 130));
  assert.ok(wider.present.captions.some((caption) => caption.text === "first line of mine"));
});

test("lines cut by an edge keep only the words inside, or go when little is left", () => {
  const timed = line(1, 4, "one two three", [1, 2, 3]);
  const [cut] = shiftCaptions([timed], range(0, 30), range(2, 30));
  assert.deepEqual([cut.start, cut.end, cut.text, cut.word_starts], [0, 2, "two three", [0, 1]]);
  const [tail] = shiftCaptions([line(18, 22, "a b c d", [18, 19, 20, 21])], range(0, 30), range(0, 20));
  assert.deepEqual([tail.start, tail.end, tail.text], [18, 20, "a b"]);
  assert.deepEqual(plain(shiftCaptions([line(1, 4)], range(0, 30), range(2, 30))), [[0, 2, "hello there"]]);
  assert.deepEqual(shiftCaptions([line(1, 4)], range(0, 30), range(3, 30)), []);
  assert.deepEqual(shiftCaptions([line(0, 3)], range(0, 30), range(3, 30)), []);
  assert.deepEqual(shiftCaptions([line(0, 3)], range(0, 30), range(200, 230)), []);
});

test("edits made before the new captions arrive survive them", () => {
  let timeline = run(retype(opened(range(100, 130)), 5, "mine"), { type: "trim", range: range(90, 130) });
  const index = timeline.present.captions.findIndex((caption) => caption.text === "mine");
  timeline = retype(timeline, index, "mine again");
  assert.equal(timeline.present.filled, false);
  timeline = run(timeline, { type: "draft", range: range(90, 130), captions: draftOf(range(90, 130)) });
  assert.ok(timeline.present.captions.some((caption) => caption.text === "mine again"));
  assert.ok(allWords(timeline).includes("w180"));
  assert.deepEqual(captionErrors(timeline.present.captions, 40), []);
});

test("captions for another range are ignored", () => {
  const timeline = run(opened(range(100, 130)), { type: "trim", range: range(110, 140) });
  assert.equal(run(timeline, { type: "draft", range: range(105, 135), captions: [] }), timeline);
});

test("a range without speech keeps edited lines and empties an untouched clip", () => {
  const silent = { type: "draft", range: range(110, 140), captions: [] };
  const move = { type: "trim", range: range(110, 140) };
  assert.deepEqual(run(opened(range(100, 130)), move, silent).present.captions, []);
  const kept = run(retype(opened(range(100, 130)), 6, "mine"), move, silent);
  assert.ok(kept.present.captions.some((caption) => caption.text === "mine" && caption.start === 2));
  const undone = run(kept, { type: "undo" });
  assert.deepEqual(undone.present.range, range(100, 130));
  assert.equal(undone.present.filled, true);
});

test("undo and redo restore lines and range together", () => {
  const start = opened(range(100, 130));
  const edited = retype(start, 0, "mine");
  const moved = trimmed(edited, range(105, 135));
  const once = run(moved, { type: "undo" });
  assert.equal(once.present, edited.present);
  const twice = run(once, { type: "undo" });
  assert.equal(twice.present, start.present);
  assert.equal(run(twice, { type: "undo" }), twice);
  assert.equal(run(twice, { type: "redo" }, { type: "redo" }).present, moved.present);
  // A new change forgets what could be redone.
  assert.deepEqual(retype(once, 1, "other").future, []);
});

test("typing in one line is one step, and so are quick nudges", () => {
  let timeline = opened(range(100, 130));
  for (const text of ["a", "ab", "abc"]) timeline = run(timeline, { type: "edit", key: "text:1", captions: setCaptionText(timeline.present.captions, 1, text) });
  assert.equal(timeline.past.length, 1);
  timeline = run(timeline, { type: "settle" }, { type: "trim", range: range(101, 130) }, { type: "trim", range: range(102, 130) });
  assert.equal(timeline.past.length, 2);
  assert.deepEqual(run(timeline, { type: "undo" }).present.range, range(100, 130));
});

test("reset returns to the transcript and can be undone", () => {
  const edited = retype(opened(range(100, 130)), 0, "mine");
  const reset = run(edited, { type: "reset", captions: draftOf(range(100, 130)) });
  assert.deepEqual(captionsForRequest(reset.present.captions), captionsForRequest(draftOf(range(100, 130))));
  assert.equal(reset.present.edited, false);
  assert.equal(run(reset, { type: "undo" }).present, edited.present);
  assert.equal(run(edited, { type: "reset" }).present.filled, false);
});

test("auto sync follows edits and the new length", () => {
  let timeline = run(opened(range(100, 130)), { type: "autoSync", on: true });
  const last = () => timeline.present.captions[timeline.present.captions.length - 1];
  assert.equal(last().end, 30);
  timeline = retype(timeline, 0, "");
  assert.equal(timeline.present.captions[0].text, "", "an emptied line stays while it is retyped");
  timeline = trimmed(timeline, range(100, 125));
  assert.equal(last().end, 25);
  assert.ok(timeline.present.captions.every((caption) => !caption.word_starts || validWordStarts(caption)));
  assert.equal(run(timeline, { type: "undo" }, { type: "undo" }, { type: "undo" }).present.autoSync, false);
});

test("random edits and trims never overlap lines or break word times", () => {
  let seed = 7;
  const random = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * max); };
  for (let round = 0; round < 60; round += 1) {
    const options = { timed: round % 3 !== 0 };
    let timeline = opened(range(200, 230), options);
    for (let step = 0; step < 25; step += 1) {
      const { captions, range: clip } = timeline.present;
      const duration = clip.end_time - clip.start_time;
      const index = random(captions.length);
      const kind = random(8);
      let result = {};
      if (kind === 0 && captions.length) result = splitCaption(captions, index, random(captions[index].text.length + 1));
      if (kind === 1) result = captions.length ? mergeWithNext(captions, index) : {};
      if (kind === 2) result = insertCaption(captions, captions.length ? index : -1, duration);
      if (kind === 3 && captions.length) result = { captions: setCaptionText(captions, index, "some new text here") };
      if (kind === 4 && captions.length) result = { captions: setCaptionTimes(captions, index, { end: captions[index].end - 0.05 > captions[index].start + 0.1 ? captions[index].end - 0.05 : undefined }) };
      if (result.captions) timeline = run(timeline, { type: "edit", captions: result.captions }, { type: "settle" });
      if (kind >= 5) {
        const start = Math.max(0, clip.start_time + random(21) - 10);
        const next = range(start, start + 20 + random(41));
        timeline = run(timeline, { type: "trim", range: next });
        if (random(4)) timeline = run(timeline, { type: "draft", range: next, captions: draftOf(next, options) });
      }
      const now = timeline.present;
      const problems = captionErrors(now.captions, now.range.end_time - now.range.start_time).filter((text) => !/at least one|at most/.test(text));
      assert.deepEqual(problems, []);
      now.captions.forEach((caption) => assert.ok(!caption.word_starts || validWordStarts(caption), JSON.stringify(caption)));
    }
  }
});
