// Where the text of a page stands, and what has to move with an edit. Everything is
// in points of the page as the user sees it. No browser needed, so node can test it.
import { lineBox, rotatePoint, toPagePoint, toViewPoint } from "./pdfEdit.js";

const SAME = 1.5; // edges this close are the same edge

// Every text on the page now: {line?, item?, upright, left, right, top, bottom, base, size}.
// lines: the PDF's own lines; those with an item in their place are replaced by it.
export function piecesOf(page, lines) {
  const texts = page.items.filter((item) => item.type === "text");
  const replaced = new Map(texts.filter((item) => item.line !== undefined).map((item) => [item.line, item]));
  const piece = (box, baseline, size, more) => {
    const corners = [[0, 0], [box.w, 0], [0, box.h], [box.w, box.h]].map((corner) => {
      const [dx, dy] = rotatePoint(corner, box.turn);
      return toViewPoint(page, [box.x + dx, box.y + dy]);
    });
    const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
    return {
      ...more, size, upright: (box.turn + page.turn) % 360 === 0, base: toViewPoint(page, baseline)[1],
      left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys),
    };
  };
  const ofItem = (item, line) => {
    const [dx, dy] = rotatePoint([0, item.size], item.turn);
    return piece(item, [item.x + dx, item.y + dy], item.size, { item, line });
  };
  return [
    ...lines.map((line) => (replaced.has(line.key) ? ofItem(replaced.get(line.key), line)
      : piece({ ...lineBox(line), x: line.x + rotatePoint([0, -line.ascent * line.size], line.angle)[0], w: line.width }, [line.x, line.y], line.size, { line }))),
    ...texts.filter((item) => item.line === undefined).map((item) => ofItem(item)),
  ].filter(({ item }) => !item || item.text.trim());
}

// From top to bottom, each from left to right.
export function rowsOf(pieces) {
  const rows = [];
  for (const piece of pieces.filter(({ upright }) => upright).sort((a, b) => a.base - b.base)) {
    const row = rows.at(-1);
    if (row && piece.base - row[0].base < Math.max(piece.size, row[0].size) * 0.4) row.push(piece);
    else rows.push([piece]);
  }
  return rows.map((row) => row.sort((a, b) => a.left - b.left));
}

const follows = (piece, next) => next.left > piece.left && next.left - piece.right > -piece.size * 0.5 && next.left - piece.right < piece.size * 1.2;

// Texts that do not go on from another one, like a label but not its value.
const headsOf = (pieces) => rowsOf(pieces).flatMap((row) => row.filter((piece, index) => !index || !follows(row[index - 1], piece)));

// The texts right after this one in its row, like the value after "Name:".
export function followers(pieces, piece) {
  const found = [];
  const row = rowsOf(pieces).find((other) => other.includes(piece)) ?? [];
  for (const next of row.slice(row.indexOf(piece) + 1)) {
    if (!follows(found.at(-1) ?? piece, next)) break;
    found.push(next);
  }
  return found;
}

// The side that stays when the text gets longer or shorter: the one that others share.
export function anchorOf(pieces, piece) {
  const middle = ({ left, right }) => (left + right) / 2;
  const shared = (edge) => pieces.filter((other) => other !== piece && other.upright && Math.abs(edge(other) - edge(piece)) < SAME).length;
  if (shared(({ left }) => left)) return "left";
  if (shared(({ right }) => right) >= 2) return "right";
  return shared(middle) >= 2 ? "center" : "left";
}

// Closes the gap that removed texts leave: Map piece -> how far it goes up. Only lines of the
// same block and column move; the next heading, with its rules and boxes, stays.
export function closeGap(pieces, removed) {
  const rows = rowsOf(pieces);
  const moves = new Map();
  rows.forEach((row, index) => {
    const gone = row.filter((piece) => removed.has(piece));
    if (!gone.length) return;
    const kept = row.filter((piece) => !removed.has(piece));
    if (kept.some((piece) => gone.some((other) => follows(piece, other) || follows(other, piece)))) return;
    let [left, right] = [Math.min(...gone.map((piece) => piece.left)), Math.max(...gone.map((piece) => piece.right))];
    const inColumn = (piece) => piece.left < right && piece.right > left;
    const above = rows.slice(0, index).findLast((other) => other.some(inColumn));
    const { base, size } = gone[0];
    let pitch = above ? base - above[0].base : Infinity;
    let last = base;
    let shift = 0;
    for (const next of rows.slice(index + 1)) {
      const joined = next.filter(inColumn);
      if (!joined.length) continue;
      const step = joined[0].base - last;
      if (step > Math.min(pitch * 1.3, size * 2.4) || Math.abs(joined[0].size - size) > size * 0.2) break;
      pitch = Math.min(pitch, step);
      last = joined[0].base;
      shift ||= step;
      for (const piece of joined) {
        if (!removed.has(piece)) moves.set(piece, (moves.get(piece) ?? 0) - shift);
        left = Math.min(left, piece.left);
        right = Math.max(right, piece.right);
      }
    }
  });
  return moves;
}

// The texts under a heading, up to the next one that looks like it, in its column.
export function sectionOf(pieces, heading) {
  const look = ({ line, item, size }) => { const { bold, italic, text } = item ?? line; return [!!bold, !!italic, text === text.toUpperCase() && text !== text.toLowerCase(), Math.round(size)].join(); };
  const alike = headsOf(pieces).filter((piece) => piece !== heading && look(piece) === look(heading));
  const right = Math.min(Infinity, ...alike.filter((piece) => piece.left > heading.right).map((piece) => piece.left)) - 1;
  const left = alike.some((piece) => piece.right < heading.left) ? heading.left - heading.size * 3 : -Infinity;
  const column = (piece) => piece.left >= left && piece.left < right;
  const near = heading.size * 0.4;
  const end = Math.min(Infinity, ...alike.filter((piece) => column(piece) && piece.base > heading.base + near).map((piece) => piece.base));
  return pieces.filter((piece) => piece.upright && column(piece) && piece.base > heading.base + near && piece.base < end - near);
}

// How a block of texts fits where another one stood: {left, base} of its new start, scale of
// its texts, pitch: scale of its line distances, fits. Lines come closer first, then
// the texts get smaller; what stands below does not move, as its rules and boxes could not.
export function fitBlock(block, pieces, old, pageWidth) {
  const rows = rowsOf(block);
  const edges = (all) => ({ left: Math.min(...all.map((piece) => piece.left)), right: Math.max(...all.map((piece) => piece.right)) });
  const [from, to] = [edges(block), edges(old)];
  const [start, end] = [Math.min(...old.map(({ base }) => base)), Math.max(...old.map(({ base }) => base))];
  const others = pieces.filter((piece) => piece.upright && !old.includes(piece));
  const height = rows.at(-1)[0].base - rows[0][0].base;
  const width = from.right - from.left;
  // As wide a margin as on the left.
  const right = Math.max(to.right, pageWidth - Math.min(to.left, ...others.map((piece) => piece.left)), ...others.map((piece) => piece.right));
  const below = others.filter((piece) => piece.base > end + 1 && piece.left < to.left + width && piece.right > to.left);
  const next = below.sort((a, b) => a.base - b.base)[0];
  const room = next ? Math.max(end, next.base - next.size * 2) - start : Infinity;
  const pitch = height > 0 ? Math.min(1, room / height) : 1;
  const tightest = Math.min(...rows.slice(1).map((row, index) => (row[0].base - rows[index][0].base) / Math.max(...row.map(({ size }) => size))));
  const wanted = Math.min(1, pitch < 1 ? (pitch * tightest) / 1.12 : 1, (right - to.left) / width);
  const scale = Math.max(0.6, wanted);
  return { left: to.left, base: start, from: { left: from.left, base: rows[0][0].base }, scale, pitch, fits: scale === wanted };
}

// Lines up rows: Map piece -> how far it goes right. like: a text to match, else the
// page's own margins, or its middle.
export function alignMoves(pieces, chosen, to, like, pageWidth) {
  const others = pieces.filter((piece) => piece.upright && !chosen.includes(piece));
  const all = others.length ? others : chosen;
  const edges = like ?? { left: Math.min(...all.map((piece) => piece.left)), right: Math.max(...all.map((piece) => piece.right)) };
  const middle = like ? (like.left + like.right) / 2 : pageWidth / 2;
  const moves = new Map();
  for (const row of rowsOf(chosen)) {
    const [left, right] = [row[0].left, Math.max(...row.map((piece) => piece.right))];
    const by = to === "left" ? edges.left - left : to === "right" ? edges.right - right : middle - (left + right) / 2;
    if (Math.abs(by) > 0.2) row.forEach((piece) => moves.set(piece, by));
  }
  return moves;
}

// Starts of lines that are a little off the line most others keep: Map piece -> how far right.
export function tidyMoves(pieces) {
  const heads = headsOf(pieces).filter((piece) => anchorOf(pieces, piece) === "left").sort((a, b) => a.left - b.left);
  const groups = [];
  for (const head of heads) {
    if (groups.length && head.left - groups.at(-1)[0].left <= 4) groups.at(-1).push(head);
    else groups.push([head]);
  }
  const moves = new Map();
  for (const group of groups) {
    const counts = group.map((head) => group.filter((other) => Math.abs(other.left - head.left) < 0.5).length);
    const most = Math.max(...counts);
    if (most < 2) continue;
    const target = group[counts.indexOf(most)].left;
    for (const head of group) {
      const by = target - head.left;
      if (Math.abs(by) > 0.75) [head, ...followers(pieces, head)].forEach((piece) => moves.set(piece, by));
    }
  }
  return moves;
}

// The items after moving texts. moves: Map piece -> [right, down]. itemFor: the item of a
// piece, made for a line of the PDF that has none yet. A highlight goes with its text.
export function movePieces(page, moves, itemFor) {
  const [ox, oy] = toPagePoint(page, [0, 0]);
  const moved = (item, by) => { const [x, y] = toPagePoint(page, by); return { ...item, x: item.x + x - ox, y: item.y + y - oy }; };
  const texts = new Map();
  for (const [piece, by] of moves) { const item = itemFor(piece); texts.set(item.id, moved(item, by)); }
  const items = page.items.map((item) => {
    if (texts.has(item.id)) { const next = texts.get(item.id); texts.delete(item.id); return next; }
    if (item.type !== "highlight") return item;
    const on = highlighted(page, item, [...moves.keys()]);
    return on ? moved(item, moves.get(on)) : item;
  });
  return [...items, ...texts.values()];
}

// The text that a highlight lies on.
export function highlighted(page, item, pieces) {
  const [dx, dy] = rotatePoint([item.w / 2, item.h / 2], item.turn);
  const [x, y] = toViewPoint(page, [item.x + dx, item.y + dy]);
  return pieces.find((piece) => x >= piece.left && x <= piece.right && y >= piece.top && y <= piece.bottom);
}
