// Writes the edited PDF in the browser. Loaded when something is saved.
import {
  PDFDocument, concatTransformationMatrix, degrees, drawObject, popGraphicsState, pushGraphicsState, rgb,
} from "@cantoo/pdf-lib";
import { drawItems, overlayMatrix } from "./pdfEdit.js";

// Texts, drawings and pictures become a transparent picture of the page: the browser shapes
// Hindi and other scripts correctly, which PDF fonts alone do not. 3 = 216 dpi.
const OVERLAY_SCALE = 3;
const MAX_SIDE = 5000;

async function drawOverlay(page, items) {
  const scale = Math.min(OVERLAY_SCALE, MAX_SIDE / Math.max(page.width, page.height));
  const canvas = Object.assign(document.createElement("canvas"), {
    width: Math.round(page.width * scale), height: Math.round(page.height * scale),
  });
  const context = canvas.getContext("2d");
  context.scale(canvas.width / page.width, canvas.height / page.height);
  drawItems(context, items);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The page is too large to save.");
  return new Uint8Array(await blob.arrayBuffer());
}

// What to write, from bottom to top: boxes, and runs of other items. Boxes are real PDF
// shapes: in a transparent picture many viewers show a grey line around them.
export function layersOf(items) {
  const layers = items.filter(({ patch }) => patch).map(({ patch }) => ({ box: { ...patch, type: "cover" } }));
  for (const item of items) {
    if (["cover", "highlight"].includes(item.type)) layers.push({ box: item });
    else if (layers.at(-1)?.items) layers.at(-1).items.push({ ...item, patch: null });
    else layers.push({ items: [{ ...item, patch: null }] });
  }
  return layers.filter(({ items: run }) => !run || run.some((item) => item.type !== "text" || item.text.trim()));
}

function drawBox(target, { type, x, y, turn, w, h, color }, toPdf) {
  const [[ox, oy], [ax, ay], [bx, by]] = [toPdf(0, 0), toPdf(1, 0), toPdf(0, 1)];
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);
  target.pushOperators(pushGraphicsState(), concatTransformationMatrix(ax - ox, ay - oy, bx - ox, by - oy, ox, oy), concatTransformationMatrix(cos, sin, -sin, cos, x, y));
  target.drawRectangle({ x: 0, y: 0, width: w, height: h, color: rgb(red, green, blue), opacity: type === "highlight" ? 0.4 : undefined });
  target.pushOperators(popGraphicsState());
}

// pages: see pdfEdit.js; a source is {pdf, file}. Returns a Blob.
export async function writePdf(pages) {
  const output = await PDFDocument.create();
  const copies = new Map();
  for (const source of new Set(pages.map((page) => page.source))) {
    let input;
    try {
      input = await PDFDocument.load(await source.file.arrayBuffer());
    } catch (error) {
      if (/encrypt/i.test(`${error?.name} ${error?.message}`)) throw new Error("This PDF is protected against changes, so it can’t be saved.", { cause: error });
      throw error;
    }
    const used = pages.filter((page) => page.source === source);
    const copied = await output.copyPages(input, used.map((page) => page.index));
    used.forEach((page, index) => copies.set(page, copied[index]));
  }
  for (const page of pages) {
    const target = output.addPage(copies.get(page));
    if (page.turn) target.setRotation(degrees((target.getRotation().angle + page.turn) % 360));
    if (!page.items.length) continue;
    const viewport = (await page.source.pdf.getPage(page.index + 1)).getViewport({ scale: 1 });
    const toPdf = (x, y) => viewport.convertToPdfPoint(x, y);
    const matrix = overlayMatrix(page.width, page.height, toPdf);
    for (const { box, items } of layersOf(page.items)) {
      if (box) { drawBox(target, box, toPdf); continue; }
      const image = await output.embedPng(await drawOverlay(page, items));
      const name = target.node.newXObject("VidoraEdit", image.ref);
      target.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix), drawObject(name), popGraphicsState());
    }
  }
  return new Blob([await output.save()], { type: "application/pdf" });
}
