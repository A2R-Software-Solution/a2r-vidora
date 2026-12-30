import assert from "node:assert/strict";
import test from "node:test";
import { parseAnswer, plainAnswer, splitTimestamps } from "./answerFormat.js";

const times = (text, options) => splitTimestamps(text, options).filter((part) => part.type === "time").map((part) => [part.text, part.start]);
const flat = (parts) => parts.map((part) => (part.type === "bold" ? `<b>${flat(part.children)}</b>` : part.type === "time" ? `<${part.start}>` : part.text)).join("");
const show = (text, options) => parseAnswer(text, options).map((block) => (block.items
  ? `${block.type}${block.start ?? ""}(${block.items.map((entry) => entry.lines.map(flat).join("/")).join("|")})`
  : `${block.type}(${block.lines.map(flat).join("/")})`)).join(" ");

test("timestamps, ranges and hours", () => {
  assert.deepEqual(times("At 01:20, then [01:20-02:05] and 1:02:03."), [["01:20", 80], ["01:20-02:05", 80], ["1:02:03", 3723]]);
  assert.deepEqual(times("【00:45‑01:10】 (02:00 – 02:30) 0:05"), [["00:45‑01:10", 45], ["02:00 – 02:30", 120], ["0:05", 5]]);
  assert.deepEqual(times("75:20 और ०१:२० पर"), [["75:20", 4520], ["०१:२०", 80]]);
  assert.deepEqual(times("(**01:20**)"), [["01:20", 80]]);
});

test("the text around a timestamp is kept, without its square brackets", () => {
  assert.deepEqual(splitTimestamps("See [01:20-02:05]."), [
    { type: "text", text: "See " }, { type: "time", text: "01:20-02:05", start: 80 }, { type: "text", text: "." }]);
  assert.deepEqual(splitTimestamps("[00:45, 01:10]").map((part) => part.text), ["[", "00:45", ", ", "01:10", "]"]);
  assert.deepEqual(splitTimestamps(""), []);
});

test("ratios, clock times and other numbers are not moments", () => {
  for (const text of ["16:9 video", "a 9:16 ratio", "aspect ratio of 9:16", "9:16 vertical", "ratio 4:30", "at 10:30 pm", "10:30 a.m.",
    "सुबह 10:30 बजे", "1:75", "12:345", "1:2:03", "5.01:20", "01:20.5", "2:99:10", "v1:02:03:04"]) {
    assert.deepEqual(times(text), [], text);
  }
});

test("times after the end of the video stay text", () => {
  assert.deepEqual(times("01:20 02:00 05:00", { duration: 120 }), [["01:20", 80], ["02:00", 120]]);
  assert.deepEqual(times("05:00", { duration: null }), [["05:00", 300]]);
});

test("while streaming, a time that may still grow waits", () => {
  for (const text of ["01:20", "01:20:", "01:20:0", "01:20-", "01:20 - 02:"]) {
    assert.deepEqual(times(text, { streaming: true }), [], text);
  }
  assert.deepEqual(times("01:20 he", { streaming: true }), [["01:20", 80]]);
  assert.deepEqual(times("01:20-02:05.", { streaming: true }), [["01:20-02:05", 80]]);
});

test("paragraphs, line breaks, bold, headings and lists", () => {
  assert.equal(show("One\ntwo\n\nThree **bold 01:20** end"), "p(One/two) p(Three <b>bold <80></b> end)");
  assert.equal(show("Points:\n- **A**: x\n- B\n\nEnd"), "p(Points:) ul(<b>A</b>: x|B) p(End)");
  assert.equal(show("1. A\n\n2. B\n   - x\n3. C"), "ol1(A|B) ul(x) ol3(C)");
  assert.equal(show("- A\n  more\n* B\r\n• C"), "ul(A/more|B|C)");
  assert.equal(show("## **Title**\ntext\n---\n2026. was"), "heading(Title) p(text) p(2026. was)");
  assert.equal(show("- नमस्ते **दुनिया** [00:10-00:20]"), "ul(नमस्ते <b>दुनिया</b> <10>)");
});

test("unfinished or odd Markdown never breaks", () => {
  assert.equal(show("a **b"), "p(a **b)");
  assert.equal(show("a **b", { streaming: true }), "p(a <b>b</b>)");
  assert.equal(show("a **b*", { streaming: true }), "p(a <b>b</b>)");
  assert.equal(show("a **", { streaming: true }), "p(a )");
  assert.equal(show("a\n- ", { streaming: true }), "p(a)");
  assert.equal(show("a\n2.", { streaming: true }), "p(a)");
  assert.equal(show("2 * 3 * 4 <b>x</b>"), "p(2 * 3 * 4 <b>x</b>)");
  assert.equal(show(""), "");
  assert.equal(show(null), "");
  const full = "**A** 01:20\n\n- b **c**\n- d [00:10-00:20]\n\n1. e";
  for (let end = 0; end <= full.length; end += 1) parseAnswer(full.slice(0, end), { streaming: true });
});

test("copied text has no Markdown marks", () => {
  assert.equal(plainAnswer("## Title\n**A**: b\n- c 2 ** 3"), "Title\nA: b\n- c 2 ** 3");
});
