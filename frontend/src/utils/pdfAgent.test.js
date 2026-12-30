import assert from "node:assert/strict";
import test from "node:test";
import { applyStep, describePages, expandAction, nearestPages } from "./pdfAgent.js";
import { replaceLine } from "./pdfEdit.js";

const line = (key, text, y) => ({ key, text, x: 60, y, angle: 0, size: 10, width: 100, bold: false, italic: false, family: "sans", ascent: 0.9, descent: 0.28 });
const own = { a: [line(0, "Name: Asha", 100), line(1, "Asha owes 500", 200)], b: [line(0, "ASHA", 100)], c: [] };
const page = (key, items = [], turn = 0) => ({ key, turn, width: 600, height: 800, items });
let id = 0;
const measure = (item) => ({ ...item, w: item.text.length * item.size * 0.5 * (item.stretch ?? 1), h: item.size * 1.3 });
const run = (pages, actions, selected = null, lines = own) => {
  const sent = describePages(pages, nearestPages(pages.length, 0), (one) => lines[one.key], selected);
  const context = {
    refs: sent.refs, order: pages.map((one) => one.key), linesOf: (key) => lines[key], measure, newId: () => `n${++id}`,
    copyOf: (one) => replaceLine(`n${++id}`, one, { background: "#ffffff", color: "#0000ff" }, measure),
  };
  const changes = [];
  let now = pages;
  for (const step of actions.flatMap((action) => expandAction(action, sent.refs))) {
    const result = applyStep(now, step, context);
    if (result) { now = result.pages; changes.push(result.change); }
  }
  return { sent, pages: now, changes };
};
const texts = (pages) => pages.map((one) => one.items.map((item) => item.text ?? item.type));

test("the AI gets each line as it is now, with its place", () => {
  const changed = { id: "x", type: "text", line: 0, x: 60, y: 91, turn: 0, text: "Name: Ravi" };
  const { sent } = run([page("a", [changed]), page("b")], [], "x");
  assert.deepEqual(sent.pages[0].lines, [{ id: 1, text: "Name: Ravi", x: 10, y: 11 }, { id: 2, text: "Asha owes 500", x: 10, y: 24 }]);
  assert.equal(sent.selected, 1);
  assert.deepEqual(nearestPages(100, 50, 4), [48, 49, 50, 51]);
  assert.deepEqual(nearestPages(3, 2, 4), [0, 1, 2]);
});

test("replacing everywhere changes each line once and keeps the rest of it", () => {
  const result = run([page("a"), page("b")], [{ type: "replace_all", find: "Asha", replace: "$& Rao" }]);
  assert.deepEqual(texts(result.pages), [["Name: $& Rao", "$& Rao owes 500"], []]);
  assert.equal(result.pages[0].items[0].color, "#0000ff");
  assert.equal(result.changes.length, 2);
  assert.deepEqual(texts(run([page("b")], [{ type: "replace_all", find: "asha", replace: "Ravi" }]).pages), [["Ravi"]]);
});

test("two edits of one line make one item", () => {
  const { pages, changes } = run([page("a")], [{ type: "set_text", line: 1, text: "Name: Ravi" }, { type: "style", line: 1, bold: true, color: null }]);
  assert.equal(pages[0].items.length, 1);
  assert.deepEqual([pages[0].items[0].text, pages[0].items[0].bold], ["Name: Ravi", true]);
  assert.deepEqual(changes, ["“Name: Asha” → “Name: Ravi”", "Changed the look of “Name: Ravi”"]);
});

test("page numbers are the ones the AI saw", () => {
  const { pages, changes } = run([page("a"), page("b"), page("c")], [{ type: "delete_page", page: 1 }, { type: "rotate_page", page: 2, degrees: 90 }, { type: "move_page", page: 3, to: 1 }]);
  assert.deepEqual(pages.map((one) => [one.key, one.turn]), [["c", 0], ["b", 90]]);
  assert.equal(changes.length, 3);
  assert.equal(run([page("a")], [{ type: "delete_page", page: 1 }]).pages.length, 1);
});

test("new text stays on the page, also a turned one", () => {
  const add = { type: "add_text", page: 1, x: 95, y: 50, text: "x".repeat(20) };
  const [item] = run([page("c")], [add]).pages[0].items;
  assert.deepEqual([item.x, item.y], [480, 400]);
  const turned = run([page("c", [], 90)], [add]).pages[0].items[0];
  assert.deepEqual([turned.x, turned.y, turned.turn], [300, 120, 270]);
});

test("an edit that changes nothing is not reported", () => {
  const start = [page("a")];
  const result = run(start, [{ type: "set_text", line: 1, text: "Name: Asha" }]);
  assert.equal(result.pages, start);
  assert.deepEqual(result.changes, []);
});

// A page like a resume: labels with their values, a heading further down, contact lines on the right.
const words = (key, text, x, y, more) => ({ ...line(key, text, y), x, width: text.length * 5, ...more });
const resume = { a: [
  words(0, "Programming Languages:", 40, 100, { bold: true }), words(1, "Python, Java", 155, 100),
  words(2, "Frontend:", 40, 114, { bold: true }), words(3, "React", 90, 114),
  words(4, "Databases:", 40, 128, { bold: true }), words(5, "SQL", 95, 128),
  words(6, "Tools:", 42, 142, { bold: true }), words(7, "Git", 77, 142),
  words(8, "PROJECTS", 40, 170), words(9, "Vidora", 40, 184),
  words(10, "+91 12345", 505, 30), words(11, "asha@x.in", 505, 44), words(12, "Delhi", 525, 58),
] };
const placed = (pages) => Object.fromEntries(pages[0].items.map((item) => [item.line, [item.text, Math.round(item.x), Math.round(item.y + item.size)]]));

test("text after a changed label moves along, right-aligned text keeps its side", () => {
  const { pages } = run([page("a")], [{ type: "replace_all", find: "programming languages", replace: "Tech Stack" }, { type: "set_text", line: 13, text: "New Delhi" }], null, resume);
  assert.deepEqual(placed(pages), { 0: ["Tech Stack:", 40, 100], 1: ["Python, Java", 100, 100], 12: ["New Delhi", 505, 58] });
});

test("removing a label and its value closes the gap up to the next heading", () => {
  const { pages, changes } = run([page("a")], [{ type: "remove_lines", lines: [3, 4] }], null, resume);
  const now = placed(pages);
  assert.deepEqual([now[2][0], now[3][0]], ["", ""]);
  assert.deepEqual([now[4], now[5], now[6]], [["Databases:", 40, 114], ["SQL", 95, 114], ["Tools:", 42, 128]]);
  assert.equal(now[8], undefined);
  assert.deepEqual(changes, ["Removed “Frontend:”, “React” and closed the gap"]);
  // The value stays, so its row does too.
  assert.deepEqual(Object.keys(placed(run([page("a")], [{ type: "remove_lines", lines: [3] }], null, resume).pages)), ["2"]);
  const both = placed(run([page("a")], [{ type: "remove_lines", lines: [3, 4, 5, 6] }], null, resume).pages);
  assert.deepEqual(both[6], ["Tools:", 42, 114]);
});

test("lines are tidied, aligned and moved, with their highlight", () => {
  const tidy = run([page("a")], [{ type: "tidy", page: 1 }, { type: "tidy", page: 1 }], null, resume);
  assert.deepEqual(placed(tidy.pages), { 6: ["Tools:", 40, 142], 7: ["Git", 75, 142] });
  assert.deepEqual(tidy.changes, ["Lined up 2 texts on page 1"]);
  const { pages } = run([page("a")], [
    { type: "align_lines", lines: [9], to: "center" }, { type: "align_lines", lines: [10], to: "right", like: 11 },
    { type: "highlight", line: 1 }, { type: "move_lines", lines: [1], dx: 10, dy: -5 },
  ], null, resume);
  const now = placed(pages);
  assert.deepEqual([now[8], now[9], now[0]], [["PROJECTS", 280, 170], ["Vidora", 520, 184], ["Programming Languages:", 100, 60]]);
  const mark = pages[0].items.find((item) => item.type === "highlight");
  assert.deepEqual([Math.round(mark.x), Math.round(mark.y)], [100, 51]);
});

test("moves are the user's directions on a turned page too", () => {
  const turned = { key: "a", turn: 90, width: 800, height: 600, items: [] };
  const { pages } = run([turned], [{ type: "move_lines", lines: [1], dx: 10, dy: 0 }], null, { a: [words(0, "Hi", 100, 300)] });
  assert.deepEqual([pages[0].items[0].x, pages[0].items[0].y + 10], [100, 240]);
});

test("a section takes the place of another one, on its page and in its room", () => {
  const other = [words(0, "SKILLS", 50, 300), words(1, "Languages:", 60, 320, { bold: true }), words(2, "C++", 115, 320), words(3, "Tools:", 60, 334, { bold: true }), words(4, "Git", 95, 334), words(5, "EDUCATION", 50, 362), words(6, "BSc", 60, 382)];
  const own = [words(20, "SKILLS", 40, 80), ...resume.a];
  const lines = { a: own, b: other };
  const mark = { type: "highlight", line: 16 };
  const { pages, changes } = run([page("a"), page("b")], [mark, { type: "copy_section", heading: 1, to_heading: 15 }], null, lines);
  assert.deepEqual(pages[0].items, []);
  assert.deepEqual(pages[1].items.filter((item) => item.line !== undefined).map((item) => [item.line, item.text]), [[1, ""], [2, ""], [3, ""], [4, ""]]);
  const copies = pages[1].items.filter((item) => item.line === undefined);
  assert.deepEqual(copies.map((item) => item.text), resume.a.slice(0, 8).map((one) => one.text));
  assert.ok(copies.every((item) => !item.patch && item.type === "text"));
  assert.deepEqual([copies[0].x, copies[0].y + copies[0].size, copies[0].bold], [60, 320, true]);
  // Four rows where two were: closer and smaller, and above the next heading.
  const bottom = copies.at(-1).y + copies.at(-1).size;
  assert.ok(bottom <= 362 - 15 && copies[0].size < 10, `${bottom} ${copies[0].size}`);
  assert.match(changes[1], /^Copied what is under “SKILLS” on page 1 to “SKILLS” on page 2, a little smaller/);
  // With room enough nothing changes its size.
  const back = run([page("a"), page("b")], [{ type: "copy_section", heading: 15, to_heading: 1 }], null, lines).pages[0].items.filter((item) => item.line === undefined);
  assert.deepEqual(back.map((item) => [item.text, item.size, Math.round(item.x), Math.round(item.y + item.size)]), [["Languages:", 10, 40, 100], ["C++", 10, 95, 100], ["Tools:", 10, 40, 114], ["Git", 10, 75, 114]]);
});
