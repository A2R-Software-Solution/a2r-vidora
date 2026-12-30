import assert from "node:assert/strict";
import test from "node:test";
import { layersOf } from "./pdfWriter.js";

test("hidden lines come first, and the order of everything else stays", () => {
  const text = (value, patch) => ({ type: "text", text: value, patch });
  const layers = layersOf([text("a", { x: 1 }), text("b"), { type: "cover" }, { type: "draw" }, text("", { x: 2 }), { type: "highlight" }]);
  assert.deepEqual(layers.map(({ box, items }) => box?.x ?? box?.type ?? items.map((item) => item.type)), [1, 2, ["text", "text"], "cover", ["draw", "text"], "highlight"]);
  assert.deepEqual(layersOf([text("", { x: 1 })]).length, 1);
});
