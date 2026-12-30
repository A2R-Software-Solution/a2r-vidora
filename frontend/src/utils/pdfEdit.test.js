import assert from "node:assert/strict";
import test from "node:test";
import {
  dropPaper, editedName, hitItem, hitLine, lineBox, lineItem, movePage, normalizeBox, onHandle, overlayMatrix, pickColors, resizeTo, strokeItem, textLines, toPagePoint, turnedSize, uprightTurn, viewMatrix,
} from "./pdfEdit.js";

const page = (turn) => ({ width: 600, height: 800, turn });
const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];

test("a click on a turned page finds the point the matrix put there", () => {
  for (const turn of [0, 90, 180, 270]) {
    for (const point of [[0, 0], [600, 800], [120, 340]]) {
      const shown = apply(viewMatrix(page(turn)), point);
      const [width, height] = turnedSize(page(turn));
      assert.ok(shown[0] >= 0 && shown[0] <= width && shown[1] >= 0 && shown[1] <= height, `${turn}`);
      assert.deepEqual(toPagePoint(page(turn), shown), point);
    }
  }
});

test("something added to a turned page is upright and can be hit", () => {
  const turned = page(90);
  const [x, y] = toPagePoint(turned, [100, 50]);
  const item = { id: 1, type: "cover", x, y, turn: uprightTurn(turned), w: 80, h: 20 };
  assert.equal(hitItem([item], toPagePoint(turned, [170, 65])), item);
  assert.equal(hitItem([item], toPagePoint(turned, [170, 95])), null);
  assert.ok(onHandle(item, toPagePoint(turned, [180, 70]), 1));
});

test("a box drawn backwards is the same box", () => {
  const box = normalizeBox(resizeTo({ type: "cover", x: 100, y: 100, turn: 0, w: 0, h: 0 }, [60, 70]));
  assert.deepEqual([box.x, box.y, box.w, box.h], [60, 70, 40, 30]);
});

test("pictures keep their shape", () => {
  const image = resizeTo({ type: "image", x: 0, y: 0, turn: 0, w: 100, h: 50 }, [200, 10]);
  assert.deepEqual([image.w, image.h], [200, 100]);
});

test("a stroke keeps its place", () => {
  const item = strokeItem(1, [[10, 20], [30, 60]], { width: 4, color: "#000" });
  assert.deepEqual([item.x, item.y, item.w, item.h], [8, 18, 24, 44]);
  assert.deepEqual([item.x + item.points[1][0], item.y + item.points[1][1]], [30, 60]);
});

test("pages move within the document only", () => {
  assert.deepEqual(movePage(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(movePage(["a", "b"], 0, -1), ["a", "b"]);
});

test("the overlay covers the page", () => {
  assert.deepEqual(overlayMatrix(600, 800, (x, y) => [x, 800 - y]), [600, 0, 0, 800, 0, 0]);
  assert.equal(editedName("Bill.PDF"), "Bill-edited.pdf");
});

const piece = (text, x, y, width, more) => ({
  text, x, y, width, angle: 0, size: 10, end: false, bold: false, italic: false, family: "sans", ascent: 0.9, descent: 0.25, ...more,
});

test("pieces on one baseline are one line, styles and columns are not mixed", () => {
  const lines = textLines([
    piece("Name:", 0, 100, 30, { bold: true }), piece(" ", 30, 100, 3), piece("Asha", 33, 100, 20), piece("Rao", 56, 100, 15, { end: true }),
    piece("Total", 0, 115, 25), piece("500", 200, 115, 15),
  ]);
  assert.deepEqual(lines.map((line) => line.text), ["Name:", "Asha Rao", "Total", "500"]);
  assert.equal(lines[1].width, 38);
  assert.equal(hitLine(lines, [40, 97]).text, "Asha Rao");
  assert.equal(hitLine(lines, [120, 112]), null);
});

test("Hindi that the PDF does not store correctly is marked", () => {
  const read = (text) => textLines([piece(text, 0, 0, 50)])[0];
  assert.deepEqual([read("7 \u093fदन म\u0000").garbled, read("7 \u093fदन म\u0000").text], [true, "7 \u093fदन म"]);
  assert.equal(read("7 दिन में करें।").garbled, false);
});

test("an edited line starts on the old baseline and hides the old words", () => {
  const [line] = textLines([piece("Hi", 50, 200, 20, { angle: 90 })]);
  const item = lineItem("a", line, { background: "#ffffff", color: "#000000" });
  assert.deepEqual([item.x, item.y, item.turn], [60, 200, 90]);
  assert.deepEqual({ ...item.patch, color: undefined }, { ...lineBox(line), color: undefined });
  assert.ok(hitItem([item.patch], [48, 210], 0));
});

test("paper and ink are read from the page", () => {
  const pixels = (...groups) => groups.flatMap(([count, ...rgb]) => Array(count).fill([...rgb, 255]).flat());
  assert.deepEqual(pickColors(pixels([80, 255, 240, 200], [5, 128, 120, 180], [10, 0, 0, 160])), { background: "#fff0c8", color: "#0000a0" });
  assert.equal(pickColors(pixels([9, 255, 255, 255])).background, "#ffffff");
});

test("a moved line keeps its ink and loses its paper", () => {
  const data = [255, 255, 255, 255, 0, 0, 160, 255, 128, 128, 208, 255];
  dropPaper(data, { background: "#ffffff", color: "#0000a0" });
  assert.deepEqual([data[3], ...data.slice(4, 8)], [0, 0, 0, 160, 255]);
  assert.ok(data[8] <= 1 && Math.abs(data[10] - 160) <= 2 && Math.abs(data[11] - 127) <= 1);
});
