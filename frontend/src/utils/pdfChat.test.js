import assert from "node:assert/strict";
import test from "node:test";
import { countCharacters, documentCost, documentError, pdfProblem } from "./pdfChat.js";
import { parseAnswer, splitPages } from "./answerFormat.js";

const limits = { max_pages: 200, max_chars: 600_000, pages_per_credit: 5, chars_per_page: 2500 };
const cited = (text, pages = 20) => splitPages(text, pages).filter((part) => part.type === "page").map((part) => part.page);

test("the price matches the server's", () => {
  for (const [pages, characters, cost] of [[0, 0, 0], [1, 10, 1], [5, 5000, 1], [6, 5000, 2], [50, 100_000, 10], [1, 600_000, 48]]) {
    assert.equal(documentCost(pages, characters, limits), cost);
  }
  assert.equal(countCharacters("  a   b \n\n c "), 5);
});

test("a PDF that cannot be started says why", () => {
  assert.match(pdfProblem({ pageCount: 201, pages: [1], characters: 1 }, limits), /201 pages/);
  assert.match(pdfProblem({ pageCount: 2, pages: [], characters: 0 }, limits), /scan/);
  assert.equal(pdfProblem({ pageCount: 2, pages: [1], characters: 9 }, limits), "");
});

test("cited pages become links, others stay text", () => {
  assert.deepEqual(cited("Tea (p. 12) (p. 15)."), [12, 15]);
  assert.deepEqual(cited("(p. 3, p. 5) (pp. 7-8) (page 9)"), [3, 5, 7, 8, 9]);
  assert.deepEqual(cited("चाय (p. ३) है"), [3]);
  assert.deepEqual(cited("(p. 21) (p. 0) step 5 (5) at 10:30"), []);
  const text = "**Tea** (p. 2) and (p. 99)";
  assert.equal(splitPages(text, 20).map((part) => part.text).join(""), text);
});

test("an answer about a PDF has pages and no timestamps", () => {
  const [block] = parseAnswer("Opens 7:30 (p. 1)", { pages: 3 });
  assert.deepEqual(block.lines[0].map((part) => part.type), ["text", "page", "text"]);
});

test("the server's own message is shown", () => {
  assert.equal(documentError({ response: { status: 422, data: { detail: { message: "Too long." } } } }), "Too long.");
  assert.match(documentError({ response: { status: 402, data: { needed: 4, available: 1 } } }), /4 credits.*have 1/);
  assert.match(documentError({}), /connect/);
});
