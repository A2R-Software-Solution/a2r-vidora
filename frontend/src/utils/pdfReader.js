// Reads PDFs in the browser with pdf.js; the file itself is never uploaded.
// Loaded on first use, so other pages do not carry pdf.js.
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { countCharacters } from "./pdfChat";
import { textLines } from "./pdfEdit";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;

let library = null;
function loadLibrary() {
  library ??= import("pdfjs-dist/legacy/build/pdf.min.mjs").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
    return pdfjs;
  }).catch((error) => { library = null; throw error; });
  return library;
}

const ASSETS = `${import.meta.env.BASE_URL}pdfjs/`; // served by the plugin in vite.config.js

// The opened PDF; close() frees it. Throws an Error with a message for the user.
export async function openPdf(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error("This file is larger than 100 MB.");
  let task;
  try {
    const pdfjs = await loadLibrary();
    task = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: `${ASSETS}cmaps/`, cMapPacked: true, fontExtraProperties: true, // names and weights, for readLines()
      standardFontDataUrl: `${ASSETS}standard_fonts/`, wasmUrl: `${ASSETS}wasm/`,
    });
    const pdf = await task.promise;
    return { pdf, pageCount: pdf.numPages, close: () => void task.destroy() };
  } catch (error) {
    void task?.destroy();
    if (error?.name === "PasswordException") throw new Error("This PDF is locked with a password. Remove the password and try again.", { cause: error });
    if (error?.name === "InvalidPDFException") throw new Error("This file is damaged or is not a PDF.", { cause: error });
    throw new Error("We couldn’t open this PDF. Please try again.", { cause: error });
  }
}

// {pages: [{page, text}], characters}: only pages that have text.
export async function readPdfText(pdf, { onPage, signal }) {
  const pages = [];
  let characters = 0;
  for (let number = 1; number <= pdf.numPages; number += 1) {
    signal.throwIfAborted();
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const text = items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("");
    page.cleanup();
    const count = countCharacters(text);
    if (count) { pages.push({ page: number, text }); characters += count; }
    onPage(number);
  }
  return { pages, characters };
}

const clamp = (value, least, most) => Math.min(most, Math.max(least, value));

// The lines of text on a page, for the editor; see textLines().
export async function readLines(pdf, index) {
  const { Util } = await loadLibrary();
  const page = await pdf.getPage(index + 1);
  // The operator list brings the fonts, which say whether they are bold.
  const [{ items, styles }] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
  const { transform } = page.getViewport({ scale: 1 });
  return textLines(items.filter((item) => item.str !== undefined && !styles[item.fontName]?.vertical).map((item) => {
    const [a, b, c, d, x, y] = Util.transform(transform, item.transform);
    const style = styles[item.fontName] ?? {};
    const font = page.commonObjs.has(item.fontName) ? page.commonObjs.get(item.fontName) : null;
    const name = font?.name ?? "";
    return {
      text: item.str, x, y, width: item.width, end: item.hasEOL,
      angle: (Math.round((Math.atan2(b, a) * 1800) / Math.PI) / 10 + 360) % 360, size: Math.round(Math.hypot(c, d) * 10) / 10,
      bold: !!(font?.bold || font?.black) || /bold|black|heavy/i.test(name),
      italic: !!font?.italic || /italic|oblique/i.test(name),
      family: { serif: "serif", monospace: "mono" }[style.fontFamily] ?? "sans",
      ascent: clamp(style.ascent || 0.9, 0.85, 1.05), descent: clamp(-style.descent || 0.28, 0.28, 0.35),
    };
  }));
}

// A page drawn once at the resolution of the saved file, for copyLine(): {canvas, scale}.
export async function drawSheet(pdf, index) {
  const page = await pdf.getPage(index + 1);
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(3, 4000 / Math.max(width, height)) });
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
  canvas.getContext("2d", { willReadFrequently: true });
  await page.render({ canvas, viewport }).promise;
  return { canvas, scale: viewport.scale };
}
