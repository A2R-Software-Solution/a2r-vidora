// The editor's clip range and caption lines as one undoable document. Pure: the
// component fetches the transcript captions ("draft") of a range and hands them in.
import { autoSync, captionWords, fromDraft, settleCaption, validWordStarts } from "./reelEditor.js";

export const MIN_CLIP_SECONDS = 20;
export const MAX_CLIP_SECONDS = 60;
export const DEFAULT_CLIP_SECONDS = 30;
const MAX_UNDO = 100;
const SHORTEST_LINE = 0.1;
const round3 = (value) => Math.round(value * 1000) / 1000;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export const sameRange = (a, b) => a.start_time === b.start_time && a.end_time === b.end_time;
export const rangeSeconds = (range) => range.end_time - range.start_time;
const lengthOf = (videoDuration) => (videoDuration > 0 ? Math.floor(videoDuration) : Infinity);

// ---- choosing a range ----

// Moves one edge to `value`. A handle stops at the 20-60 s limits; `carry` (a typed
// time) moves the other edge along instead, keeping the clip's length.
export function moveEdge(range, edge, value, videoDuration, { carry = false } = {}) {
  const total = lengthOf(videoDuration);
  const { start_time: start, end_time: end } = range;
  const at = Math.round(value);
  if (edge === "start") {
    const next = clamp(at, 0, total - MIN_CLIP_SECONDS);
    if (!carry) return { start_time: clamp(next, Math.max(0, end - MAX_CLIP_SECONDS), end - MIN_CLIP_SECONDS), end_time: end };
    const fits = end - next >= MIN_CLIP_SECONDS && end - next <= MAX_CLIP_SECONDS;
    return { start_time: next, end_time: fits ? end : Math.min(total, next + end - start) };
  }
  const next = clamp(at, MIN_CLIP_SECONDS, total);
  if (!carry) return { start_time: start, end_time: clamp(next, start + MIN_CLIP_SECONDS, Math.min(total, start + MAX_CLIP_SECONDS)) };
  const fits = next - start >= MIN_CLIP_SECONDS && next - start <= MAX_CLIP_SECONDS;
  return { start_time: fits ? start : Math.max(0, next - (end - start)), end_time: next };
}

export function moveRange(range, start, videoDuration) {
  const length = rangeSeconds(range);
  const next = clamp(Math.round(start), 0, Math.max(0, lengthOf(videoDuration) - length));
  return { start_time: next, end_time: next + length };
}

// A clip to start from at `time`, or null when the video is too short for a reel.
export function defaultRange(time, videoDuration) {
  const total = lengthOf(videoDuration);
  if (total < MIN_CLIP_SECONDS) return null;
  const length = Math.min(DEFAULT_CLIP_SECONDS, total);
  const start = clamp(Math.floor(Number.isFinite(time) ? time : 0), 0, total - length);
  return { start_time: start, end_time: start + length };
}

// The part of the video the trim bar shows. It stays put while the clip fits
// comfortably, so the bar doesn't jump after every change.
const WINDOW_SECONDS = 120;
const WINDOW_MARGIN = 5;
export function trimWindow(current, range, videoDuration) {
  // A clip can end a moment after a rounded-down duration.
  const total = Math.max(lengthOf(videoDuration), range.end_time);
  if (current && (current.start === 0 || range.start_time - current.start >= WINDOW_MARGIN) && range.start_time >= current.start
    && (current.end >= total || current.end - range.end_time >= WINDOW_MARGIN) && range.end_time <= current.end) return current;
  const length = Math.min(WINDOW_SECONDS, total);
  const middle = (range.start_time + range.end_time) / 2;
  const start = clamp(Math.round(middle - length / 2), 0, Math.max(0, total - length));
  return { start, end: start + length };
}

// ---- moving captions with the range ----

const touchesClip = (caption, duration) => caption.end > 0 && caption.start < duration;

// Part of a line inside [from, to]: by word when word times are known, else the
// whole text if at least half of its time is inside. null: nothing worth showing.
function cutCaption(caption, from, to) {
  if (caption.start >= from && caption.end <= to) return caption;
  const start = Math.max(caption.start, from);
  const end = Math.min(caption.end, to);
  const starts = validWordStarts(caption);
  if (!starts) {
    const enough = end - start >= SHORTEST_LINE && end - start >= (caption.end - caption.start) / 2;
    return enough ? { ...caption, start, end } : null;
  }
  const words = captionWords(caption.text);
  const inside = starts.map((_, index) => index).filter((index) => {
    const spokenTo = index + 1 < starts.length ? starts[index + 1] : caption.end;
    const middle = (starts[index] + Math.max(starts[index], spokenTo)) / 2;
    return middle >= from && middle < to;
  });
  if (!inside.length) return null;
  const last = inside[inside.length - 1];
  const next = { ...caption, text: inside.map((index) => words[index]).join(" "),
    start: inside[0] === 0 ? start : Math.max(from, starts[inside[0]]),
    end: last === starts.length - 1 ? end : Math.min(to, starts[last + 1]) };
  if (next.end - next.start < SHORTEST_LINE) return null;
  next.word_starts = inside.map((index) => clamp(starts[index], next.start, next.end));
  if (next.hindi && next.text !== caption.text) delete next.hindi;
  return next;
}

const shiftCaption = (caption, seconds) => {
  const next = { ...caption, start: round3(caption.start + seconds), end: round3(caption.end + seconds) };
  if (caption.word_starts) next.word_starts = caption.word_starts.map((value) => round3(value + seconds));
  return next;
};

// The lines of clip `from`, on the clock of clip `to`. Lines outside are gone;
// a line cut by an edge is marked, so the transcript can complete it.
export function shiftCaptions(captions, from, to) {
  const duration = rangeSeconds(to);
  return captions.map((caption) => shiftCaption(caption, from.start_time - to.start_time))
    .filter((caption) => touchesClip(caption, duration))
    .map((caption) => {
      const cut = cutCaption(caption, 0, duration);
      return cut && cut !== caption ? { ...cut, cut: true } : cut;
    }).filter(Boolean);
}

// Seconds of `range` that `covered` leaves out, on the clip's clock.
function exposedParts(range, covered) {
  const duration = rangeSeconds(range);
  if (!covered || covered.end_time <= range.start_time || covered.start_time >= range.end_time) return [[0, duration]];
  return [[0, covered.start_time - range.start_time], [covered.end_time - range.start_time, duration]].filter(([from, to]) => to > from);
}

const subtract = (parts, line) => parts.flatMap(([from, to]) => (line.end <= from || line.start >= to ? [[from, to]] :
  [[from, line.start], [line.end, to]].filter(([a, b]) => b - a >= SHORTEST_LINE)));

function joinParts(parts) {
  const joined = [];
  for (const [from, to] of [...parts].sort((a, b) => a[0] - b[0])) {
    const last = joined[joined.length - 1];
    if (last && from <= last[1] + 0.001) last[1] = Math.max(last[1], to); else joined.push([from, to]);
  }
  return joined;
}

// Adds transcript lines only to the time the user hasn't had captions for yet.
// A deleted line therefore stays deleted. Untouched lines at the old edge are
// replaced, because the old edge had cut them short.
function fillFromDraft(captions, range, covered, draft) {
  const exposed = exposedParts(range, covered);
  const nearEdge = (line) => line.cut || exposed.some(([from, to]) => line.start <= to + 0.05 && line.end >= from - 0.05);
  const stale = captions.filter((line) => line.auto && nearEdge(line));
  const kept = captions.filter((line) => !stale.includes(line)).map((line) => {
    const next = { ...line };
    delete next.cut;
    return next;
  });
  const parts = kept.reduce(subtract, joinParts([...exposed, ...stale.map((line) => [line.start, line.end])]));
  const added = parts.flatMap(([from, to]) => draft.map((line) => (line.end > from && line.start < to ? cutCaption(line, from, to) : null)).filter(Boolean));
  return [...kept, ...fromDraft(added)].sort((a, b) => a.start - b.start);
}

// ---- the document and its history ----

// range: the clip. captions: its lines. covered: the part of the video whose
// transcript the lines already account for. filled: covered is all of the range.
// silent: its transcript has no words. edited: the user changed something. origin: the last document before trimming, so
// trimming back restores what a shorter clip had cut off.
const blank = (range) => ({ range, captions: [], covered: null, filled: false, silent: false, edited: false, autoSync: false, origin: null });

export const createTimeline = (range) => ({
  past: [], present: blank({ start_time: range.start_time, end_time: range.end_time }), future: [], key: null,
});

const push = (timeline, present, key = null) => ({
  past: key && key === timeline.key ? timeline.past : [...timeline.past, timeline.present].slice(-MAX_UNDO),
  present, future: [], key,
});

const synced = (doc, options) => (doc.autoSync
  ? { ...doc, captions: autoSync(doc.captions, rangeSeconds(doc.range), options).map((line) => ({ ...line, auto: false })) } : doc);

function trimDocument(doc, range) {
  const { origin: before, ...current } = doc;
  const base = before || current;
  if (sameRange(base.range, range)) return { ...base, origin: null };
  const covered = base.covered && {
    start_time: Math.max(base.covered.start_time, range.start_time), end_time: Math.min(base.covered.end_time, range.end_time) };
  return synced({ ...base, range, captions: shiftCaptions(base.captions, base.range, range),
    covered: covered && covered.end_time > covered.start_time ? covered : null, filled: false, origin: base });
}

function draftDocument(doc, draft) {
  const lines = draft || [];
  const captions = doc.edited ? fillFromDraft(doc.captions, doc.range, doc.covered, lines) : fromDraft(lines);
  return synced({ ...doc, captions, covered: doc.range, filled: true, silent: !lines.length });
}

// Actions:
//   trim {range}            a new clip range
//   draft {range, captions} the transcript lines of a range ([] = no speech there)
//   edit {captions, key}    changed lines (or a function of the current ones); steps
//                           with the same key undo together
//   settle                  the user left a line: stop grouping, drop stale word times
//   autoSync {on}, reset {captions?}, undo, redo
export function timelineReducer(timeline, action) {
  const { past, present, future } = timeline;
  switch (action.type) {
    case "trim":
      if (sameRange(present.range, action.range)) return timeline;
      // Quick nudges before the captions arrive are one step to undo.
      return push(timeline, trimDocument(present, action.range), "trim");
    case "draft":
      if (present.filled || !sameRange(present.range, action.range)) return timeline;
      return { ...timeline, present: draftDocument(present, action.captions), key: timeline.key === "trim" ? null : timeline.key };
    case "edit":
      return push(timeline, synced({ ...present, edited: true, origin: null,
        captions: typeof action.captions === "function" ? action.captions(present.captions) : action.captions }, { keepBlank: true }), action.key);
    case "settle": {
      const captions = present.captions.map(settleCaption);
      const changed = captions.some((line, index) => line !== present.captions[index]);
      return changed || timeline.key ? { ...timeline, present: changed ? { ...present, captions } : present, key: timeline.key === "trim" ? "trim" : null } : timeline;
    }
    case "autoSync":
      return push(timeline, synced({ ...present, autoSync: action.on, edited: present.edited || action.on, origin: null }));
    case "reset":
      return push(timeline, action.captions
        ? { ...blank(present.range), captions: fromDraft(action.captions), covered: present.range, filled: true, silent: !action.captions.length } : blank(present.range));
    case "undo":
      return past.length ? { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future], key: null } : timeline;
    case "redo":
      return future.length ? { past: [...past, present], present: future[0], future: future.slice(1), key: null } : timeline;
    default:
      return timeline;
  }
}
