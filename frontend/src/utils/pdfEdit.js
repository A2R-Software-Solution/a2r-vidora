// The PDF editor's model: pages in order, each with the items put on it.
//
// page: {key, source, index, turn, width, height, items}. source: the opened file
// the page comes from, index: its place there, turn: extra clockwise degrees.
// width/height: the page as the file shows it, in points, before `turn`.
//
// item: {id, type, x, y, turn, w, h, ...}. x, y is its top left corner in that
// untouched view, turn its own rotation about it, so that something added to a
// rotated page stands upright. w, h is its size in its own direction.
// A text may replace one of the PDF's own lines: `line` is that line's key and
// `patch` {x, y, turn, w, h, color} hides it, staying there when the text is moved.
// Types: text {text, size, color, bold, italic, family, stretch}, draw {points, width, color}, highlight
// {color}, cover {color}, image {image}.

export const LINE_HEIGHT = 1.3;
const HINDI = '"Nirmala UI", "Noto Sans Devanagari"';
const FAMILIES = {
  sans: `"Helvetica Neue", Arial, ${HINDI}, sans-serif`,
  serif: `"Times New Roman", Times, ${HINDI}, serif`,
  mono: `"Courier New", Courier, ${HINDI}, monospace`,
};
const fontOf = ({ size, bold, italic, family }) =>
  `${italic ? "italic " : ""}${bold ? "bold " : ""}${size}px ${FAMILIES[family] ?? FAMILIES.sans}`;

const radians = (degrees) => (degrees * Math.PI) / 180;

export function rotatePoint([x, y], degrees) {
  const cos = Math.round(Math.cos(radians(degrees)) * 1e12) / 1e12;
  const sin = Math.round(Math.sin(radians(degrees)) * 1e12) / 1e12;
  return [x * cos - y * sin, x * sin + y * cos];
}

export const turnedSize = ({ width, height, turn }) => (turn % 180 ? [height, width] : [width, height]);

// Canvas matrix from the untouched view to the page as turned by the user.
export function viewMatrix({ width, height, turn }) {
  if (turn === 90) return [0, 1, -1, 0, height, 0];
  if (turn === 180) return [-1, 0, 0, -1, width, height];
  if (turn === 270) return [0, -1, 1, 0, 0, width];
  return [1, 0, 0, 1, 0, 0];
}

// A point on the turned page, in the untouched view.
export function toPagePoint({ width, height, turn }, [x, y]) {
  if (turn === 90) return [y, height - x];
  if (turn === 180) return [width - x, height - y];
  if (turn === 270) return [width - y, x];
  return [x, y];
}

// The other way round: a point of the untouched view on the page as turned.
export function toViewPoint(page, [x, y]) {
  const [a, b, c, d, e, f] = viewMatrix(page);
  return [a * x + c * y + e, b * x + d * y + f];
}

export const uprightTurn = (page) => (360 - page.turn) % 360;

const toLocal = (item, [x, y]) => rotatePoint([x - item.x, y - item.y], -item.turn);

export function hitItem(items, point, margin = 4) {
  return items.findLast((item) => {
    const [x, y] = toLocal(item, point);
    return x >= -margin && y >= -margin && x <= item.w + margin && y <= item.h + margin;
  }) ?? null;
}

export function onHandle(item, point, reach) {
  if (!["cover", "highlight", "image"].includes(item?.type)) return false;
  const [x, y] = toLocal(item, point);
  return Math.hypot(x - item.w, y - item.h) <= reach;
}

// The item with its far corner at `point`. Pictures keep their shape.
export function resizeTo(item, point) {
  const [w, h] = toLocal(item, point);
  if (item.type !== "image") return { ...item, w, h };
  const width = Math.max(12, w, (h * item.w) / item.h);
  return { ...item, w: width, h: (width * item.h) / item.w };
}

// A box drawn up or to the left has negative sizes: the same box from its top left.
export function normalizeBox(item) {
  const [dx, dy] = rotatePoint([Math.min(0, item.w), Math.min(0, item.h)], item.turn);
  return { ...item, x: item.x + dx, y: item.y + dy, w: Math.abs(item.w), h: Math.abs(item.h) };
}

export function strokeItem(id, points, { width, color }) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.min(...xs) - width / 2;
  const y = Math.min(...ys) - width / 2;
  return {
    id, type: "draw", x, y, turn: 0, width, color,
    w: Math.max(...xs) - x + width / 2, h: Math.max(...ys) - y + width / 2,
    points: points.map(([px, py]) => [px - x, py - y]),
  };
}

export function measureText(context, item) {
  context.font = fontOf(item);
  const lines = item.text.split("\n");
  return { ...item, w: Math.max(item.size / 2, ...lines.map((line) => context.measureText(line).width * (item.stretch ?? 1))), h: lines.length * item.size * LINE_HEIGHT };
}

// Draws in points; the caller has scaled the context. Used for the screen and the saved file.
// All patches come first: a line moved to another line's old place must not be hidden there.
export function drawItems(context, items) {
  items.forEach(({ patch }) => { if (patch) drawItem(context, { ...patch, type: "cover" }); });
  items.forEach((item) => drawItem(context, item));
}

// While a line of the PDF only moves, its own picture is drawn: the exact font. Not after
// a change of its words or look.
const lookOf = ({ text, size, color, bold, italic }) => JSON.stringify([text, size, color, !!bold, !!italic]);

// A text item in another size, with its picture.
export function scaleText(item, by) {
  const next = { ...item, size: item.size * by, w: item.w * by, h: item.h * by };
  const { shot } = item;
  if (shot?.look === lookOf(item)) next.shot = { ...shot, x: shot.x * by, y: shot.y * by, w: shot.w * by, h: shot.h * by, look: lookOf(next) };
  return next;
}

function drawItem(context, item) {
  context.save();
  context.translate(item.x, item.y);
  context.rotate(radians(item.turn));
  if (item.type === "text" && item.shot?.look === lookOf(item)) {
    const { canvas, x, y, w, h } = item.shot;
    context.drawImage(canvas, x, y, w, h);
  } else if (item.type === "text") {
    context.font = fontOf(item);
    context.fillStyle = item.color;
    context.scale(item.stretch ?? 1, 1);
    item.text.split("\n").forEach((line, index) => context.fillText(line, 0, (index * LINE_HEIGHT + 1) * item.size));
  } else if (item.type === "draw") {
    context.strokeStyle = context.fillStyle = item.color;
    context.lineWidth = item.width;
    context.lineCap = context.lineJoin = "round";
    context.beginPath();
    item.points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
    if (item.points.length === 1) context.lineTo(item.points[0][0] + 0.01, item.points[0][1]);
    context.stroke();
  } else if (item.type === "image") context.drawImage(item.image, 0, 0, item.w, item.h);
  else {
    if (item.type === "highlight") context.globalAlpha = 0.4;
    context.fillStyle = item.color;
    context.fillRect(0, 0, item.w, item.h);
  }
  context.restore();
}

export function movePage(pages, from, to) {
  if (to < 0 || to >= pages.length) return pages;
  const next = [...pages];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

// PDF matrix that lays a picture of the untouched view over the page.
// toPdf: the view's point in the PDF's own coordinates.
export function overlayMatrix(width, height, toPdf) {
  const [ox, oy] = toPdf(0, height);
  const [rx, ry] = toPdf(width, height);
  const [ux, uy] = toPdf(0, 0);
  return [rx - ox, ry - oy, ux - ox, uy - oy, ox, oy];
}

export const editedName = (name) => `${name.replace(/\.pdf$/i, "") || "document"}-edited.pdf`;

// Many PDFs store Hindi as shapes without their letters: characters are missing, or
// a vowel sign stands without its consonant.
// eslint-disable-next-line no-control-regex
const GARBLED = /[\u0000-\u0008\ufffd]|(?:^|\s)[\u093e-\u094d]/;

// The PDF's own text as lines that can be edited. pieces: pdf.js text items as
// {text, x, y, angle, size, width, end, bold, italic, family, ascent, descent}, x, y
// being the start of the baseline in the untouched view. A line breaks where the
// style changes, so a bold label keeps its look when the words after it are edited.
export function textLines(pieces) {
  const lines = [];
  let line = null;
  for (const piece of pieces) {
    if (piece.text && piece.size > 0) {
      const [along, across] = line ? rotatePoint([piece.x - line.x, piece.y - line.y], -line.angle) : [0, 0];
      const gap = line ? along - line.width : 0;
      const blank = !piece.text.trim();
      const joins = line && Math.abs(piece.angle - line.angle) < 1 && Math.abs(across) < line.size * 0.3
        && gap > -line.size * 0.5 && gap < line.size * 1.5
        && (blank || (Math.abs(piece.size - line.size) < line.size * 0.15
          && piece.bold === line.bold && piece.italic === line.italic && piece.family === line.family));
      if (joins) {
        const space = gap > line.size * 0.15 && !/\s$/.test(line.text) && !blank;
        line.text += (space ? " " : "") + piece.text;
        if (!blank) line.width = Math.max(line.width, along + piece.width);
      } else if (!blank) {
        line = { ...piece };
        lines.push(line);
      }
    }
    if (piece.end) line = null;
  }
  return lines.map((found, key) => ({
    ...found, key, garbled: GARBLED.test(found.text),
    // eslint-disable-next-line no-control-regex
    text: found.text.replace(/[\u0000-\u001f\ufffd]/g, "").trimEnd(),
  }));
}

// Where a line stands, as a box that hides it.
export function lineBox(line) {
  const [dx, dy] = rotatePoint([-0.5, -line.ascent * line.size], line.angle);
  return { x: line.x + dx, y: line.y + dy, turn: line.angle, w: line.width + 1, h: (line.ascent + line.descent) * line.size };
}

export const hitLine = (lines, point) => lines.find((line) => hitItem([lineBox(line)], point, 1)) ?? null;

// A line as an item, before measuring. Its first baseline is `size` below its top.
export function lineItem(id, line, { background, color }) {
  const [dx, dy] = rotatePoint([0, -line.size], line.angle);
  const { text, size, bold, italic, family, garbled } = line;
  return {
    id, type: "text", line: line.key, x: line.x + dx, y: line.y + dy, turn: line.angle,
    text, size, bold, italic, family, garbled, color, patch: { ...lineBox(line), color: background },
  };
}

// The item that takes a line's place: as wide as the original, although its font is
// only a similar one. measure: measureText with a canvas.
export function replaceLine(id, line, colors, measure) {
  const plain = measure(lineItem(id, line, colors));
  return measure({ ...plain, stretch: Math.min(1.25, Math.max(0.75, line.width / plain.w)) });
}

// The item for a line of a drawn page, with the line's own picture. sheet: {canvas, scale}.
export function copyLine(id, line, { canvas, scale }, measure) {
  const box = lineBox(line);
  const colors = boxColors(canvas, box, (point) => point.map((value) => value * scale));
  const item = replaceLine(id, line, colors, measure);
  const picture = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(box.w * scale)), height: Math.max(1, Math.round(box.h * scale)) });
  const context = picture.getContext("2d", { willReadFrequently: true });
  context.scale(scale, scale);
  context.rotate(radians(-box.turn));
  context.translate(-box.x, -box.y);
  context.drawImage(canvas, 0, 0, canvas.width / scale, canvas.height / scale);
  const image = context.getImageData(0, 0, picture.width, picture.height);
  dropPaper(image.data, colors);
  context.putImageData(image, 0, 0);
  return { ...item, shot: { canvas: picture, x: -0.5, y: (1 - line.ascent) * line.size, w: box.w, h: box.h, look: lookOf(item) } };
}

// Makes the paper around the ink transparent, so that a line can stand on any background.
export function dropPaper(data, { background, color }) {
  const rgb = (value) => [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16));
  const [paper, ink] = [rgb(background), rgb(color)];
  const full = Math.max(1, ...paper.map((value, at) => Math.abs(value - ink[at])));
  for (let i = 0; i < data.length; i += 4) {
    const far = Math.max(...paper.map((value, at) => Math.abs(data[i + at] - value)));
    const alpha = Math.min(1, far / full);
    if (alpha) paper.forEach((value, at) => { data[i + at] = Math.min(255, Math.max(0, Math.round((data[i + at] - value * (1 - alpha)) / alpha))); });
    data[i + 3] = Math.round(alpha * 255);
  }
}

// The colors of a box on a drawn page. toCanvas: a point of the untouched view in pixels.
export function boxColors(canvas, box, toCanvas) {
  const corners = [[0, 0], [box.w, 0], [0, box.h], [box.w, box.h]].map((corner) => {
    const [dx, dy] = rotatePoint(corner, box.turn);
    return toCanvas([box.x + dx, box.y + dy]);
  });
  const [left, top] = [0, 1].map((axis) => Math.floor(Math.min(...corners.map((corner) => corner[axis]))));
  const [right, bottom] = [0, 1].map((axis) => Math.ceil(Math.max(...corners.map((corner) => corner[axis]))));
  return pickColors(canvas.getContext("2d").getImageData(left, top, Math.max(1, right - left), Math.max(1, bottom - top)).data);
}

const hex = (value) => `#${value.toString(16).padStart(6, "0")}`;

// Paper and ink from the pixels (RGBA) around a line: the most common color, and
// the most common one among those far from it.
export function pickColors(data) {
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const value = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const colors = [...counts].sort((a, b) => b[1] - a[1]);
  const paper = colors[0]?.[0] ?? 0xffffff;
  const distance = (value) => Math.abs((value >> 16) - (paper >> 16)) + Math.abs(((value >> 8) & 255) - ((paper >> 8) & 255)) + Math.abs((value & 255) - (paper & 255));
  const farthest = colors.reduce((most, [value]) => Math.max(most, distance(value)), 0);
  const ink = farthest ? colors.find(([value]) => distance(value) >= farthest * 0.85)[0] : 0x1a1a1a;
  return { background: hex(paper), color: hex(ink) };
}
