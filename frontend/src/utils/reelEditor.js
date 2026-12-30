// Pure helpers for the reel editor. They mirror the server's rules
// (functions/app/schemas/short_schema.py and pipeline/short_ass.py), so what the
// browser previews is what the renderer is asked to draw. The server still
// validates everything.

export const MAX_CAPTIONS = 60;
export const MAX_CAPTION_CHARS = 120;
export const MAX_TOTAL_CAPTION_CHARS = 4000;
export const SIZE_REFERENCE = 1080;
const EPSILON = 0.001;

// Same web fonts as the bundled render fonts, so the preview matches the video.
export const PREVIEW_FONTS = {
  poppins_semibold: { family: "Poppins", weight: 600 },
  poppins_bold: { family: "Poppins", weight: 700 },
  anton: { family: "Anton", weight: 400 },
  bebas_neue: { family: "Bebas Neue", weight: 400 },
  archivo_black: { family: "Archivo Black", weight: 400 },
  bangers: { family: "Bangers", weight: 400 },
};
export const PREVIEW_FONTS_URL = "https://fonts.googleapis.com/css2?family=Poppins:wght@600;700" +
  "&family=Anton&family=Bebas+Neue&family=Archivo+Black&family=Bangers&family=Noto+Sans+Devanagari:wght@700&display=swap";

export const DEFAULT_STYLE = Object.freeze({
  font: "poppins_semibold", size: 64, color: "#FFFFFF", outline: true, outline_color: "#000000",
  outline_width: 3, box: false, box_color: "#000000", box_opacity: 60, position: "bottom",
  uppercase: false, highlight: false, highlight_color: "#FFE600",
});

// Control characters and characters that could act as subtitle markup; the
// server removes them too.
const MARKUP = new Set(["{", "}", "\\", "<", ">"]);
const unsafe = (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || MARKUP.has(char);
// Hindi captions: the render uses a bundled Devanagari font for these lines.
export const hasDevanagari = (text) => /[ऀ-ॿ]/.test(String(text ?? ""));

export const cleanText = (text) => Array.from(String(text ?? ""), (char) => (unsafe(char) ? " " : char))
  .join("").replace(/\s+/g, " ").trim();

const round2 = (value) => Math.round(value * 100) / 100;
const round3 = (value) => Math.round(value * 1000) / 1000;
export const captionWords = (text) => cleanText(text).split(" ").filter(Boolean);

export function previewScale(width, height) {
  return Math.min(width, height) / SIZE_REFERENCE;
}

export function hexToRgba(hex, opacityPercent) {
  const value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000";
  const channel = (index) => parseInt(value.slice(index, index + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${Math.min(100, Math.max(0, opacityPercent)) / 100})`;
}

export function activeCaptionIndex(captions, time) {
  return captions.findIndex((caption) => time >= caption.start && time < caption.end);
}

// `word_starts` (when the server sent it) is the start of each word, on the same
// clock as start/end. It counts only while it matches the words of the text, so a
// line being retyped keeps it until settleCaption() decides.
export function validWordStarts(caption) {
  const starts = caption.word_starts;
  if (!Array.isArray(starts) || !starts.length || starts.length !== captionWords(caption.text).length) return null;
  const fits = starts.every((value, index) => Number.isFinite(value) && value >= caption.start - 0.05 &&
    value <= caption.end + 0.05 && (!index || value >= starts[index - 1]));
  return fits ? starts : null;
}

const withoutWordStarts = (caption) => {
  const next = { ...caption };
  delete next.word_starts;
  return next;
};
// Drops word times that no longer belong to the text.
export const settleCaption = (caption) => (caption.word_starts && !validWordStarts(caption) ? withoutWordStarts(caption) : caption);

// When each word starts: the real times if known, else a share of the line in
// proportion to the word's length, as in the renderer (\k tags).
function wordTimes(words, start, end, starts) {
  if (starts?.length === words.length) return starts;
  const total = words.reduce((sum, word) => sum + word.length + 1, 0) || 1;
  const duration = Math.max(0, end - start);
  let elapsed = 0;
  return words.map((word) => {
    const at = start + (elapsed / total) * duration;
    elapsed += word.length + 1;
    return at;
  });
}

// Words of a caption with the highlight sweeping across them.
export function karaokeWords(text, start, end, time, starts) {
  const words = captionWords(text);
  const times = wordTimes(words, start, end, starts);
  return words.map((word, index) => ({ word, lit: time >= times[index] }));
}

// New times for a line; its word times stretch with it.
export function retimeCaption(caption, start, end) {
  const next = { ...caption, start, end };
  if (!caption.word_starts) return next;
  const length = caption.end - caption.start;
  if (!(length > 0) || !(end > start)) return withoutWordStarts(next);
  next.word_starts = caption.word_starts.map((value) =>
    round3(Math.min(end, Math.max(start, start + ((value - caption.start) / length) * (end - start)))));
  return next;
}

// Spreads the lines across the clip in proportion to their length, with no gaps.
// keepBlank: a line being retyped must not vanish while it is empty.
export function autoSync(captions, duration, { keepBlank = false } = {}) {
  const lines = keepBlank ? captions : captions.filter((caption) => cleanText(caption.text));
  if (!lines.length) return [];
  const weights = lines.map((caption) => cleanText(caption.text).length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = 0;
  return lines.map((caption, index) => {
    const start = round2(cursor);
    cursor += (weights[index] / total) * duration;
    const end = index === lines.length - 1 ? round2(duration) : round2(cursor);
    return retimeCaption(caption, start, Math.max(end, round2(start + 0.1)));
  });
}

// Editing lines. Each returns { captions, index } (index: the line to focus) or
// { error } with a message for the user. Lines carry a client-side `id`, `auto`
// (still exactly as in the transcript) and `hindi` (the text before Hinglish).
let nextId = 1;
export const withId = (caption) => ({ ...caption, id: `line-${nextId++}` });
export const fromDraft = (captions) => (captions || []).map((caption) => withId({ ...caption, auto: true }));

const TOO_MANY = `A reel can have ${MAX_CAPTIONS} caption lines. Merge or delete a line first.`;
const MIN_LINE = 0.1;
const replaceLines = (captions, index, count, ...lines) => [...captions.slice(0, index), ...lines, ...captions.slice(index + count)];

export function setCaptionText(captions, index, text) {
  return captions.map((caption, i) => (i === index ? { ...caption, text, auto: false } : caption));
}

export function setCaptionTimes(captions, index, { start, end }) {
  return captions.map((caption, i) => (i === index
    ? { ...retimeCaption(caption, round2(start ?? caption.start), round2(end ?? caption.end)), auto: false } : caption));
}

// Splits at the text cursor, moved to the nearest gap between two words.
export function splitCaption(captions, index, cursor) {
  const caption = captions[index];
  if (captions.length >= MAX_CAPTIONS) return { error: TOO_MANY };
  // Same length as the text, so the cursor position still fits.
  const text = Array.from(caption.text.split(""), (char) => (unsafe(char) ? " " : char)).join("");
  const words = [...text.matchAll(/\S+/g)];
  if (words.length < 2) return { error: "This line has only one word, so it can't be split." };
  if (cursor == null || !text.slice(0, cursor).trim() || !text.slice(cursor).trim()) {
    return { error: "Click in the text where the line should split, then press Split." };
  }
  const before = words.filter((word) => word.index + word[0].length / 2 < cursor).length;
  const count = Math.min(words.length - 1, Math.max(1, before));
  if (caption.end - caption.start < 2 * MIN_LINE) return { error: "This line is too short to split. Give it more time first." };
  const parts = words.map((word) => word[0]);
  const starts = validWordStarts(caption);
  const at = round2(Math.min(caption.end - MIN_LINE, Math.max(caption.start + MIN_LINE,
    wordTimes(parts, caption.start, caption.end, starts)[count])));
  const piece = (from, to, start, end) => {
    const line = withId({ ...withoutWordStarts(caption), start, end, text: parts.slice(from, to).join(" "), auto: false });
    if (starts) line.word_starts = starts.slice(from, to).map((value) => Math.min(end, Math.max(start, value)));
    const hindi = caption.hindi?.split(" ");
    if (hindi?.length === parts.length) line.hindi = hindi.slice(from, to).join(" "); else delete line.hindi;
    return line;
  };
  const first = { ...piece(0, count, caption.start, at), id: caption.id };
  return { captions: replaceLines(captions, index, 1, first, piece(count, parts.length, at, caption.end)), index: index + 1 };
}

export function mergeWithNext(captions, index) {
  const [first, second] = [captions[index], captions[index + 1]];
  if (!second) return { error: "There is no line after this one to merge with." };
  const text = [cleanText(first.text), cleanText(second.text)].filter(Boolean).join(" ");
  if (text.length > MAX_CAPTION_CHARS) return { error: `Together these lines are longer than ${MAX_CAPTION_CHARS} characters.` };
  const merged = { ...withoutWordStarts(first), end: Math.max(first.end, second.end), text, auto: false };
  const [a, b] = [validWordStarts(first), validWordStarts(second)];
  if (a && b) merged.word_starts = [...a, ...b];
  if (first.hindi || second.hindi) merged.hindi = `${first.hindi || cleanText(first.text)} ${second.hindi || cleanText(second.text)}`;
  return { captions: replaceLines(captions, index, 2, settleCaption(merged)), index };
}

// A new line after line `index` (-1: before the first). It uses the free time
// there; when there is none, it takes some from the line before or after.
export function insertCaption(captions, index, duration) {
  if (captions.length >= MAX_CAPTIONS) return { error: TOO_MANY };
  const previous = captions[index];
  const next = captions[index + 1];
  let from = previous ? previous.end : 0;
  let to = next ? next.start : duration;
  const lines = [...captions];
  if (to - from >= 0.5) to = Math.min(to, from + 2);
  else {
    const room = (line) => (line ? Math.min(2, (line.end - line.start) / 2) : 0);
    if (Math.max(room(previous), room(next)) < 0.5) return { error: "There is no room for a new line here. Make a line next to it shorter first." };
    if (room(previous) >= room(next)) {
      from = previous.end - room(previous);
      lines[index] = { ...retimeCaption(previous, previous.start, round2(from)), auto: false };
    } else {
      to = next.start + room(next);
      lines[index + 1] = { ...retimeCaption(next, round2(to), next.end), auto: false };
    }
  }
  const line = withId({ start: round2(Math.max(0, from)), end: round2(Math.min(duration, to)), text: "New caption", auto: false });
  return { captions: replaceLines(lines, index + 1, 0, line), index: index + 1 };
}

// Hindi lines to Hinglish and back. `texts` answers hindiLines(), in order.
export const hindiLines = (captions) => captions.filter((caption) => hasDevanagari(caption.text));
export function applyHinglish(captions, lines, texts) {
  const converted = new Map(lines.map((line, index) => [line.id, { from: line.text, to: cleanText(texts?.[index]).slice(0, MAX_CAPTION_CHARS).trim() }]));
  return captions.map((caption) => {
    const change = converted.get(caption.id);
    // A line edited or removed while the request ran keeps what the user did.
    if (!change?.to || change.from !== caption.text) return caption;
    return settleCaption({ ...caption, text: change.to, hindi: cleanText(caption.text), auto: false });
  });
}
export const restoreHindi = (captions) => captions.map((caption) => {
  if (!caption.hindi) return caption;
  const { hindi, ...rest } = caption;
  return settleCaption({ ...rest, text: hindi });
});

// One message per problem; [] means the captions can be rendered.
export function captionErrors(captions, duration) {
  if (!captions.length) return ["Add at least one caption."];
  const errors = [];
  if (captions.length > MAX_CAPTIONS) errors.push(`Use at most ${MAX_CAPTIONS} caption lines.`);
  let total = 0;
  let previousEnd = 0;
  captions.forEach((caption, index) => {
    const label = `Line ${index + 1}`;
    const text = cleanText(caption.text);
    total += text.length;
    if (!text) errors.push(`${label} is empty.`);
    if (text.length > MAX_CAPTION_CHARS) errors.push(`${label} is longer than ${MAX_CAPTION_CHARS} characters.`);
    if (!(caption.start >= 0) || !(caption.end > caption.start)) errors.push(`${label} must end after it starts.`);
    else if (caption.end > duration + EPSILON) errors.push(`${label} ends after the clip does.`);
    if (caption.start < previousEnd - EPSILON) errors.push(`${label} overlaps the line before it.`);
    previousEnd = Math.max(previousEnd, caption.end);
  });
  if (total > MAX_TOTAL_CAPTION_CHARS) errors.push("The captions are too long in total.");
  return errors;
}

// The captions as the server expects them. Word times go back only when the server
// sent them for this line: an older server refuses fields it doesn't know.
export const captionsForRequest = (captions) => captions.map((caption) => {
  const line = { start: round2(caption.start), end: round2(caption.end), text: cleanText(caption.text) };
  const starts = validWordStarts(caption);
  if (starts) line.word_starts = starts.map((value) => Math.min(line.end, Math.max(line.start, round2(value))));
  return line;
});

// The same text for the same render: tells whether a reel of the current settings exists.
export const renderKey = (range, request) => JSON.stringify([range.start_time, range.end_time, request]);

export function frameSize(ratio, options) {
  const found = options?.ratios?.find((item) => item.key === ratio);
  return found ? { width: found.width, height: found.height } : { width: 720, height: 1280 };
}

export function ratioLabel(ratio) {
  return { "9:16": "9:16 · Reels, Shorts", "1:1": "1:1 · Square", "4:5": "4:5 · Portrait", "16:9": "16:9 · Landscape" }[ratio] || ratio;
}
