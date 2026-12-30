// Let Vidu Edit: what the AI is told about the open PDF, and its edits made on
// the editor's pages. No imports from the browser side, so node can test it.
import { lineBox, movePage, rotatePoint, scaleText, toPagePoint, toViewPoint, turnedSize, uprightTurn } from "./pdfEdit.js";
import { alignMoves, anchorOf, closeGap, fitBlock, followers, highlighted, movePieces, piecesOf, sectionOf, tidyMoves } from "./pdfLayout.js";

export const MAX_AGENT_PAGES = 60; // the server's limit
const MAX_LINES = 6000;
const MAX_CHARS = 290_000;
const MAX_LINE_CHARS = 1000;
const HIGHLIGHT = "#ffd400";

// Places of the pages the AI gets: the nearest to the open one, in order.
export function nearestPages(count, position, most = MAX_AGENT_PAGES) {
  const first = Math.max(0, Math.min(position - Math.floor(most / 2), count - most));
  return Array.from({ length: Math.min(count, most) }, (_, index) => first + index);
}

// The request body's part about the PDF, and refs: line id -> where it is.
// linesOf(page): the PDF's own lines on that page. Lines already changed are sent as they are now.
export function describePages(pages, places, linesOf, selected) {
  const refs = new Map();
  const sent = [];
  let characters = 0;
  let selectedId = null;
  for (const place of places) {
    const page = pages[place];
    const [width, height] = turnedSize(page);
    const lines = [];
    const add = (text, point, ref) => {
      if (!text.trim() || refs.size >= MAX_LINES || characters + text.length > MAX_CHARS) return null;
      const id = refs.size + 1;
      const [x, y] = toViewPoint(page, point);
      const percent = (value, whole) => Math.max(-100, Math.min(200, Math.round((value / whole) * 100)));
      refs.set(id, { ...ref, pageKey: page.key, text });
      lines.push({ id, text: text.slice(0, MAX_LINE_CHARS), x: percent(x, width), y: percent(y, height) });
      characters += text.length;
      return id;
    };
    const texts = page.items.filter((item) => item.type === "text");
    const replaced = new Map(texts.filter((item) => item.line !== undefined).map((item) => [item.line, item]));
    const addItem = (item) => { const id = add(item.text, [item.x, item.y], { itemId: item.id }); if (item.id === selected) selectedId = id; };
    for (const line of linesOf(page)) {
      if (replaced.has(line.key)) addItem(replaced.get(line.key));
      else { const box = lineBox(line); add(line.text, [box.x, box.y], { line }); }
    }
    texts.filter((item) => item.line === undefined).forEach(addItem);
    sent.push({ page: place + 1, lines });
  }
  return { refs, selected: selectedId, pages: sent };
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// One step for each line that "change it everywhere" changes, and for each page.
export function expandAction(action, refs) {
  if (action.lines) {
    const pages = new Map();
    for (const line of action.lines) {
      const key = refs.get(line)?.pageKey;
      if (key !== undefined) pages.set(key, [...(pages.get(key) ?? []), line]);
    }
    return [...pages.values()].map((lines) => ({ ...action, lines }));
  }
  if (action.type !== "replace_all") return [action];
  const withFlags = (flags) => new RegExp(escapeRegExp(action.find), flags);
  const exact = [...refs].filter(([, ref]) => withFlags("").test(ref.text));
  // Not found as written: perhaps only the capitals differ.
  const [found, flags] = exact.length ? [exact, "g"] : [[...refs].filter(([, ref]) => withFlags("i").test(ref.text)), "gi"];
  return found.map(([line]) => ({ type: "replace", line, find: withFlags(flags), replace: action.replace }));
}

// Key of the page a step is about.
export const pageOfStep = (step, { refs, order }) => (step.page ? order[step.page - 1] : refs.get(step.line ?? step.to_heading ?? step.lines[0])?.pageKey);

// Keys of the pages whose lines a step needs: what it copies may be on another page.
export const pagesOfStep = (step, context) => [...new Set([pageOfStep(step, context), ...(step.type === "copy_section" ? [context.refs.get(step.heading)?.pageKey] : [])])];

const short = (text) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > 60 ? `${line.slice(0, 59)}…` : line; };
const quoted = (pieces) => `${pieces.slice(0, 3).map((piece) => `“${short((piece.item ?? piece.line).text)}”`).join(", ")}${pieces.length > 3 ? ` and ${pieces.length - 3} more` : ""}`;

// Makes one step: {pages, change, before, after}, or null when there is nothing to do.
// change: what happened, for the user. before/after: boxes of the texts it is about.
// order: page keys as they were sent, since the AI counts pages by them. linesOf(key): the
// PDF's own lines. copyOf(line, key): an item in a line's place. measure: sizes a text item.
export function applyStep(pages, step, { refs, order, linesOf, copyOf, measure, newId }) {
  const key = pageOfStep(step, { refs, order });
  const page = pages.find((other) => other.key === key);
  if (!page) return null;
  const pieces = piecesOf(page, linesOf(key));
  const itemFor = (piece) => piece.item ?? copyOf(piece.line, key);
  // null: removed in the meantime.
  const find = (id, among = pieces) => { const ref = refs.get(id); return ref && among.find((piece) => (ref.itemId ? piece.item?.id === ref.itemId : piece.line === ref.line || (piece.line && piece.line.key === ref.line.key))); };
  const done = (items, change, before, after = before) => ({ pages: pages.map((other) => (other === page ? { ...page, items } : other)), change, before, after });
  const put = (items, item) => (items.some((other) => other.id === item.id) ? items.map((other) => (other.id === item.id ? item : other)) : [...items, item]);
  // What moved, where it is now.
  const shifted = (moves) => [...moves].map(([{ left, right, top, bottom }, [x, y]]) => ({ left: left + x, right: right + x, top: top + y, bottom: bottom + y }));
  const sideways = (moves) => new Map([...moves].map(([piece, by]) => [piece, [by, 0]]));

  const emptied = (chosen) => {
    let items = page.items.filter((item) => item.type !== "highlight" || !highlighted(page, item, chosen));
    for (const piece of chosen) {
      // An empty text stays in a line's place: it hides the line.
      items = piece.line ? put(items, measure({ ...itemFor(piece), text: "" })) : items.filter((item) => item !== piece.item);
    }
    return items;
  };

  if (step.type === "copy_section") {
    const sourceKey = refs.get(step.heading)?.pageKey;
    const source = pages.find((other) => other.key === sourceKey);
    if (!source) return null;
    const theirs = source === page ? pieces : piecesOf(source, linesOf(sourceKey));
    const heading = find(step.heading, theirs);
    const target = find(step.to_heading);
    if (!heading?.upright || !target?.upright) return null;
    const block = sectionOf(theirs, heading);
    const old = sectionOf(pieces, target);
    if (!block.length || !old.length) return null;
    const { left, base, from, scale, pitch, fits } = fitBlock(block, pieces, old, turnedSize(page)[0]);
    const copies = block.map((piece) => {
      const item = scaleText(piece.item ?? copyOf(piece.line, sourceKey), scale);
      const start = [left + (piece.left - from.left) * scale, base + (piece.base - from.base) * pitch - item.size];
      const [x, y] = toPagePoint(page, start);
      return { item: { ...item, id: newId(), line: undefined, patch: undefined, x, y, turn: uprightTurn(page) }, box: { left: start[0], top: start[1], right: start[0] + item.w, bottom: start[1] + item.h } };
    });
    const note = !fits ? ". There is little room there, please check it" : scale < 0.99 ? ", a little smaller to fit" : "";
    return done([...emptied(old), ...copies.map(({ item }) => item)],
      `Copied what is under ${quoted([heading])} on page ${order.indexOf(sourceKey) + 1} to ${quoted([target])} on page ${order.indexOf(key) + 1}${note}`, old, copies.map(({ box }) => box));
  }
  if (step.lines) {
    const chosen = [...new Set(step.lines.map((id) => find(id)).filter(Boolean))];
    if (!chosen.length) return null;
    if (step.type === "remove_lines") {
      const removed = new Set(chosen);
      const moves = new Map([...closeGap(pieces, removed)].map(([piece, by]) => [piece, [0, by]]));
      return done(movePieces({ ...page, items: emptied(chosen) }, moves, itemFor), `Removed ${quoted(chosen)}${moves.size ? " and closed the gap" : ""}`, chosen, shifted(moves));
    }
    const [width, height] = turnedSize(page);
    const moves = step.type === "align_lines" ? sideways(alignMoves(pieces, chosen, step.to, find(step.like), width))
      : new Map(chosen.map((piece) => [piece, [(step.dx / 100) * width, (step.dy / 100) * height]]));
    if (!moves.size) return null;
    return done(movePieces(page, moves, itemFor), `${step.type === "align_lines" ? `Aligned ${step.to}:` : "Moved"} ${quoted(chosen)}`, chosen, shifted(moves));
  }
  if (step.type === "tidy") {
    const moves = sideways(tidyMoves(pieces));
    return moves.size ? done(movePieces(page, moves, itemFor), `Lined up ${moves.size} ${moves.size === 1 ? "text" : "texts"} on page ${step.page}`, [...moves.keys()], shifted(moves)) : null;
  }
  if (step.line !== undefined) {
    const piece = find(step.line);
    if (!piece) return null;
    if (step.type === "highlight") {
      const { x, y, turn, w, h } = piece.item ?? lineBox(piece.line);
      return done([...page.items, { id: newId(), type: "highlight", x, y, turn, w, h, color: step.color ?? HIGHLIGHT }], `Highlighted ${quoted([piece])}`, [piece]);
    }
    const item = itemFor(piece);
    const changed = { ...item };
    if (step.type === "set_text") changed.text = step.text;
    else if (step.type === "replace") changed.text = item.text.replace(step.find, () => step.replace);
    else for (const field of ["color", "size", "bold", "italic"]) if (step[field] != null) changed[field] = step[field];
    if (["text", "color", "size", "bold", "italic"].every((field) => (changed[field] || "") === (item[field] || ""))) return null;
    const next = measure(changed);
    let items = put(page.items, next);
    let after = [piece];
    if (piece.upright && next.text.trim()) {
      // What stands right after the text goes along; right and centered text keeps its side.
      const grown = next.w - (piece.right - piece.left);
      const behind = followers(pieces, piece);
      const anchor = behind.length ? "left" : anchorOf(pieces, piece);
      const by = anchor === "right" ? -grown : anchor === "center" ? -grown / 2 : 0;
      const moves = new Map(behind.map((other) => [other, [grown, 0]]));
      if (by) moves.set(piece, [by, 0]);
      items = movePieces({ ...page, items }, moves, (other) => (other === piece ? next : itemFor(other)));
      after = [{ ...piece, left: piece.left + by, right: piece.left + by + next.w }];
    }
    return done(items, step.type === "style" ? `Changed the look of ${quoted([piece])}`
      : changed.text.trim() ? `“${short(item.text)}” → “${short(changed.text)}”` : `Removed “${short(item.text)}”`, [piece], after);
  }
  if (step.type === "add_text") {
    const [width, height] = turnedSize(page);
    const [left, top] = [(step.x / 100) * width, (step.y / 100) * height];
    const [x, y] = toPagePoint(page, [left, top]);
    const item = measure({
      id: newId(), type: "text", x, y, turn: uprightTurn(page), text: step.text,
      size: step.size ?? 12, color: step.color ?? "#1a1a1a", bold: !!step.bold,
    });
    // Long text near the right edge moves left, as far as it can.
    const over = Math.max(0, Math.min(left, left + item.w - width));
    const [dx, dy] = rotatePoint([-over, 0], item.turn);
    const box = { left: left - over, right: left - over + item.w, top, bottom: top + item.h };
    return done([...page.items, { ...item, x: x + dx, y: y + dy }], `Added “${short(step.text)}” on page ${step.page}`, [box]);
  }
  if (step.type === "rotate_page") {
    return { pages: pages.map((other) => (other === page ? { ...page, turn: (page.turn + step.degrees) % 360 } : other)), change: `Rotated page ${step.page}`, before: [], after: [] };
  }
  if (step.type === "delete_page") {
    return pages.length > 1 ? { pages: pages.filter((other) => other !== page), change: `Deleted page ${step.page}`, before: [], after: [] } : null;
  }
  const moved = movePage(pages, pages.indexOf(page), Math.min(step.to, pages.length) - 1);
  const place = moved.indexOf(page);
  return place === pages.indexOf(page) ? null : { pages: moved, change: `Moved page ${step.page} to place ${place + 1}`, before: [], after: [] };
}
