// Splits an answer into blocks and inline parts for MessageBubble to render as
// React elements. Handles only the light Markdown the model writes: **bold**,
// headings, bullets, numbered lists and line breaks. Anything else stays text.

const DASH = "[-\\u2010-\\u2015\\u2212~]"; // the model likes non-breaking hyphens
const TIME = "(?:\\d{1,2}:[0-5]\\d|\\d{1,3}):[0-5]\\d";
const TIMES = new RegExp(`(${TIME})(?:\\s*${DASH}\\s*(${TIME}))?`, "g");
// "at 10:30 pm" and "a 9:16 ratio" are not moments in the video.
const NOT_A_MOMENT_AFTER = /^\s*(?:[ap]\.?m\b|o['’]clock|baje\b|बजे|hrs?\b|hours\b|IST\b|GMT\b|UTC\b|aspect\b|ratio\b|vertical\b|portrait\b|अनुपात)/i;
const NOT_A_MOMENT_BEFORE = /(?:ratio|score|अनुपात)(?:\s+(?:of|is|was))?[\s:(]*$/i;
const BRACKETS = { "[": "]", "【": "】" };

const toSeconds = (time) => time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
// Hindi answers may use Devanagari digits. Same length, so positions still match.
const asciiDigits = (text) => text.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));

// Text with the timestamps in it: [{type: "text", text} | {type: "time", text, start}].
// Times after the end of the video (when known) stay text. While streaming, a
// time at the very end waits: "1:02" may still become "1:02:03" or a range.
export function splitTimestamps(text, { duration = null, streaming = false } = {}) {
  const parts = [];
  const source = asciiDigits(text);
  let from = 0;
  const addText = (value) => {
    if (!value) return;
    const last = parts.at(-1);
    if (last?.type === "text") last.text += value;
    else parts.push({ type: "text", text: value });
  };
  for (const match of source.matchAll(TIMES)) {
    let start = match.index;
    let end = start + match[0].length;
    const before = source.slice(0, start);
    const after = source.slice(end);
    const seconds = toSeconds(match[1]);
    const unfinished = streaming && new RegExp(`^(?:|:\\d?|\\s*${DASH}\\s*[\\d:]*)$`).test(after);
    if (unfinished || /\d[:./]?$/.test(before) || /^(?:\d|[:./]\d)/.test(after)
      || NOT_A_MOMENT_BEFORE.test(before) || NOT_A_MOMENT_AFTER.test(after)
      || (duration > 0 && seconds > duration)) continue;
    const label = text.slice(start, end);
    if (BRACKETS[source[start - 1]] === source[end] && source[end]) { start -= 1; end += 1; }
    addText(text.slice(from, start));
    parts.push({ type: "time", text: label, start: seconds });
    from = end;
  }
  addText(text.slice(from));
  return parts;
}

// Page numbers a PDF answer cites, as {type: "page", text, page}: "(p. 12)", also
// "(p. 12, p. 15)" and "(pp. 3-5)". Pages the document does not have stay text.
const PAGE_GROUP = /\((?:pages?|pp?\.?)\s*\d{1,4}(?:\s*(?:,|;|&|and|[-\u2010-\u2015])\s*(?:(?:pages?|pp?\.?)\s*)?\d{1,4})*\)/gi;

export function splitPages(text, pages) {
  const parts = [];
  let from = 0;
  const addText = (value) => { if (value) parts.push({ type: "text", text: value }); };
  for (const group of asciiDigits(text).matchAll(PAGE_GROUP)) {
    for (const number of group[0].matchAll(/(?:p[a-z]*\.?\s*)?(\d+)/gi)) {
      const page = Number(number[1]);
      if (page < 1 || page > pages) continue;
      const start = group.index + number.index;
      addText(text.slice(from, start));
      parts.push({ type: "page", text: text.slice(start, start + number[0].length), page });
      from = start + number[0].length;
    }
  }
  addText(text.slice(from));
  return parts;
}

function parseInline(text, options) {
  const parts = [];
  // Odd pieces are inside ** **. A last one that is not closed yet is bold
  // while streaming, and plain text with its asterisks in a finished answer.
  const pieces = text.split("**");
  const unclosed = pieces.length % 2 === 0;
  pieces.forEach((piece, index) => {
    const last = index === pieces.length - 1;
    const bold = index % 2 === 1 && !(last && unclosed && !options.streaming);
    const value = index % 2 === 1 && !bold ? `**${piece}` : piece;
    const children = options.pages ? splitPages(value, options.pages)
      : splitTimestamps(value, { ...options, streaming: options.streaming && last });
    if (!children.length) return;
    if (bold) parts.push({ type: "bold", children });
    else parts.push(...children);
  });
  return parts;
}

// Blocks: {type: "p" | "heading", lines: [inline[]]} or
// {type: "ul" | "ol", start, items: [{lines: [inline[]]}]}.
// pages: page count of the PDF asked about; its answers cite pages, not times.
export function parseAnswer(text, { duration = null, pages = null, streaming = false } = {}) {
  let source = String(text ?? "").replace(/\r\n?/g, "\n");
  // Hide a marker that has only half arrived: "- ", "1.", "##", or one "*" of "**".
  if (streaming) source = source.replace(/(^|\n)[ \t]*(?:[-*•]|\d{1,3}[.)]?|#{1,6})[ \t]*$/, "$1").replace(/([^*]|^)\*$/, "$1");
  const lines = source.split("\n");
  const blocks = [];
  let gap = true; // a blank line came before
  lines.forEach((line, index) => {
    if (!line.trim()) { gap = true; return; }
    const inline = (value) => parseInline(value.trim(), { duration, pages, streaming: streaming && index === lines.length - 1 });
    const last = blocks.at(-1);
    const isList = last?.type === "ul" || last?.type === "ol";
    const bullet = line.match(/^\s*[-*•]\s+(.+)$/);
    const number = line.match(/^\s*(\d{1,3})[.)]\s+(.+)$/);
    const heading = line.match(/^\s*#{1,6}\s+(.+)$/);
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { gap = true; return; } // a divider
    if (bullet || number) {
      const type = bullet ? "ul" : "ol";
      const item = { lines: [inline(bullet ? bullet[1] : number[2])] };
      if (last?.type === type) last.items.push(item);
      else blocks.push({ type, start: number ? Number(number[1]) : undefined, items: [item] });
    } else if (heading) blocks.push({ type: "heading", lines: [inline(heading[1].replace(/\*\*/g, ""))] });
    else if (isList && (/^\s{2,}/.test(line) || !gap)) last.items.at(-1).lines.push(inline(line));
    else if (!gap && last?.type === "p") last.lines.push(inline(line));
    else blocks.push({ type: "p", lines: [inline(line)] });
    gap = false;
  });
  return blocks;
}

// For copying, downloading and screen readers: the answer without its asterisks.
export const plainAnswer = (text) => String(text ?? "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/^\s*#{1,6}\s+/gm, "");
