import { useEffect, useMemo, useRef, useState } from "react";
import {
  copyLine, editedName, hitItem, hitLine, measureText, movePage, normalizeBox, onHandle, resizeTo, strokeItem,
  toPagePoint, turnedSize, uprightTurn,
} from "../../utils/pdfEdit";
import { loadPdfLimits, usePdfLimits } from "../../hooks/usePdfLimits";
import { applyStep, describePages, expandAction, nearestPages, pageOfStep, pagesOfStep } from "../../utils/pdfAgent";
import { drawSheet, openPdf, readLines } from "../../utils/pdfReader";
import PageCanvas from "./PageCanvas";
import PdfAgent from "./PdfAgent";

const TOOLS = [["edit", "Edit text"], ["select", "Select"], ["text", "Add text"], ["draw", "Draw / sign"], ["highlight", "Highlight"], ["cover", "Erase"]];
const HINTS = {
  edit: "Click a line in the PDF to change it, or drag it to move it. Clear it to remove it. The old words stay hidden inside the file, so don’t use this for secrets.",
  select: "Click any text or anything you added, then drag it to move it.",
  text: "Click the page where the text should go.",
  draw: "Draw on the page with the mouse or a finger.",
  highlight: "Drag over the part to highlight.",
  cover: "Choose a color, or pick it from the page, then drag over the part to erase. Erased text can still be copied from the file, so don’t use this for secrets.",
};
const HISTORY = 100;
const DRAG = 4; // screen pixels; less is a click
const MAX_IMAGE_SIDE = 2000;
const newId = () => crypto.randomUUID();
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const measure = (() => { let context; return (item) => measureText(context ??= document.createElement("canvas").getContext("2d"), item); })();

async function pagesOf(source) {
  const pages = [];
  for (let index = 0; index < source.pageCount; index += 1) {
    const { width, height } = (await source.pdf.getPage(index + 1)).getViewport({ scale: 1 });
    pages.push({ key: newId(), source, index, turn: 0, width, height, items: [] });
  }
  return pages;
}

async function loadImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement("canvas"), {
    width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)),
  });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

// The color shown at a point of a page: what was added, over the PDF itself.
function colorAt(paper, event) {
  const box = paper.getBoundingClientRect();
  let color = [255, 255, 255];
  for (const canvas of paper.querySelectorAll("canvas")) {
    const x = Math.floor(((event.clientX - box.left) / box.width) * canvas.width);
    const y = Math.floor(((event.clientY - box.top) / box.height) * canvas.height);
    const [r, g, b, alpha] = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
    color = [r, g, b].map((value, index) => Math.round((value * alpha + color[index] * (255 - alpha)) / 255));
  }
  return `#${color.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

// first: the PDF the user opened, {pdf, pageCount, file, name}; the page above closes it.
export default function PdfEditor({ first, active, onClose }) {
  const [history, setHistory] = useState({ past: [], pages: null, future: [] });
  const [pageKey, setPageKey] = useState(null);
  const [tool, setTool] = useState("edit");
  const [selected, setSelected] = useState(null);
  const [draft, setDraft] = useState(null); // the item being drawn, moved or resized
  const [color, setColor] = useState("#1a1a1a");
  const [marker, setMarker] = useState("#ffd400");
  const [eraser, setEraser] = useState("#ffffff");
  const [picking, setPicking] = useState(false); // the next click on the page picks a color
  const [size, setSize] = useState(14);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null); // the pages that were last downloaded
  const [width, setWidth] = useState(0);
  const [read, setRead] = useState({ of: null, lines: [], sheet: null }); // the PDF's own text on one page, and how it looks
  const [marks, setMarks] = useState(null); // {id, key, boxes, done}: what Vidu is working on
  const stageRef = useRef(null);
  const textRef = useRef(null);
  const gesture = useRef(null);
  const added = useRef([]);
  const { pages } = history;
  const limits = usePdfLimits();
  // Asked again for each opened PDF: Let Vidu Edit must not stay hidden after a lost connection.
  useEffect(() => { void loadPdfLimits(); }, []);
  const latest = useRef(null); // the pages now, for work that waited for the AI
  useEffect(() => { latest.current = pages; }, [pages]);

  useEffect(() => {
    let gone = false;
    pagesOf(first).then((next) => {
      if (gone) return;
      setHistory({ past: [], pages: next, future: [] });
      setSaved(next);
      setPageKey(next[0].key);
    }).catch(() => { if (!gone) setError("We couldn’t read the pages of this PDF."); });
    return () => { gone = true; };
  }, [first]);
  useEffect(() => { const sources = added.current; return () => sources.forEach((source) => source.close()); }, []);

  const position = pages ? Math.max(0, pages.findIndex((page) => page.key === pageKey)) : 0;
  const page = pages?.[position];
  const item = page?.items.find((other) => other.id === selected) ?? null;
  const changed = !!pages && pages !== saved;

  useEffect(() => {
    if (!changed) return undefined;
    const warn = (event) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const source = page?.source;
  const index = page?.index;
  const of = page?.key ?? null;
  const onText = tool === "edit" || tool === "select"; // the PDF's own lines can be clicked
  useEffect(() => {
    if (!source || !onText) return undefined;
    let gone = false;
    Promise.all([readLines(source.pdf, index), drawSheet(source.pdf, index)]).catch(() => [[], null])
      .then(([lines, sheet]) => { if (!gone) setRead({ of, lines, sheet }); });
    return () => { gone = true; };
  }, [source, index, of, onText]);
  const editable = useMemo(() => {
    if (!page || !onText || read.of !== of) return null;
    const replaced = new Set(page.items.map((other) => other.line));
    return read.lines.filter((line) => !replaced.has(line.key));
  }, [onText, read, of, page]);

  const ready = !!page;
  useEffect(() => {
    if (!ready) return undefined;
    window.scrollTo({ top: 0, behavior: "instant" });
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) setWidth(Math.floor(entry.contentRect.width)); });
    observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, [ready]);

  // Typing or sliding in one field is one step back, not one per change: same `group`.
  const commit = (change, group = null) => setHistory((now) => {
    const next = change(now.pages);
    if (next === now.pages) return now;
    const joined = group && group === now.group;
    return { past: joined ? now.past : [...now.past.slice(-HISTORY), now.pages], pages: next, future: [], group };
  });
  const undo = () => { setSelected(null); setHistory((now) => (now.past.length ? { past: now.past.slice(0, -1), pages: now.past.at(-1), future: [now.pages, ...now.future] } : now)); };
  const redo = () => { setSelected(null); setHistory((now) => (now.future.length ? { past: [...now.past, now.pages], pages: now.future[0], future: now.future.slice(1) } : now)); };
  const changePage = (key, change, group) => commit((all) => all.map((other) => (other.key === key ? change(other) : other)), group);
  const setItems = (change, group) => changePage(page.key, (now) => ({ ...now, items: change(now.items) }), group);
  const putItem = (next, group) => setItems((items) => (items.some((other) => other.id === next.id)
    ? items.map((other) => (other.id === next.id ? next : other)) : [...items, next]), group);
  const removeItem = () => { setItems((items) => items.filter((other) => other.id !== selected)); setSelected(null); };

  const keys = useRef(null);
  useEffect(() => {
    keys.current = (event) => {
      if (event.target.closest?.("input, textarea, select, [role=dialog]")) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
      else if (command && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
      else if (item && ["Delete", "Backspace"].includes(event.key)) { event.preventDefault(); removeItem(); }
      else if (event.key === "Escape") setSelected(null);
    };
  });
  useEffect(() => {
    if (!active) return undefined;
    const listen = (event) => keys.current?.(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [active]);

  const focusText = () => requestAnimationFrame(() => { textRef.current?.focus({ preventScroll: true }); textRef.current?.select(); });

  const shownWidth = page ? turnedSize(page)[0] : 1;
  const scale = width / shownWidth; // screen pixels for one point
  const pointOf = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    return toPagePoint(page, [(event.clientX - box.left) / scale, (event.clientY - box.top) / scale]);
  };

  // A finger scrolls the page, except when it drags what is already selected.
  useEffect(() => {
    if (!ready) return undefined;
    const stage = stageRef.current;
    const hold = (event) => { if (gesture.current?.held && event.cancelable) event.preventDefault(); };
    stage.addEventListener("touchstart", hold, { passive: false });
    return () => stage.removeEventListener("touchstart", hold);
  }, [ready]);

  const down = (event) => {
    if (event.button !== 0 || gesture.current) return;
    if (picking) {
      changeColor(colorAt(event.currentTarget, event));
      setPicking(false);
      return;
    }
    const point = pointOf(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === "text") {
      const next = measure({ id: newId(), type: "text", x: point[0], y: point[1], turn: uprightTurn(page), text: "Text", size, color });
      putItem(next);
      setSelected(next.id);
      setTool("select");
      focusText();
      return;
    }
    if (tool === "draw") gesture.current = { kind: "draw", id: newId(), points: [point] };
    else if (tool === "select" || tool === "edit") {
      const handled = item && onHandle(item, point, 14 / scale);
      const hit = handled ? item : hitItem(page.items, point);
      const line = !hit && editable && hitLine(editable, point);
      const target = line ? copyLine(newId(), line, read.sheet, measure) : hit;
      setSelected(target?.id ?? null);
      if (target) gesture.current = { kind: handled ? "resize" : "move", from: point, item: target, isNew: !!line, held: !!hit && hit.id === selected };
      return;
    } else {
      gesture.current = { kind: "box", item: { id: newId(), type: tool, x: point[0], y: point[1], turn: uprightTurn(page), w: 0, h: 0, color: tool === "cover" ? eraser : marker } };
    }
    setSelected(null);
  };
  const move = (event) => {
    const now = gesture.current;
    if (!now) return;
    const point = pointOf(event);
    if (now.kind === "draw") {
      const last = now.points.at(-1);
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * scale < 1.5) return;
      now.points.push(point);
      now.result = strokeItem(now.id, now.points, { width: Math.max(1, size / 7), color });
    } else if (now.kind === "move") {
      if (!now.result && Math.hypot(point[0] - now.from[0], point[1] - now.from[1]) * scale < DRAG) return;
      now.result = { ...now.item, x: now.item.x + point[0] - now.from[0], y: now.item.y + point[1] - now.from[1] };
    } else now.result = resizeTo(now.item, point);
    setDraft(now.result);
  };
  const up = (event) => {
    move(event); // the last stretch, when the pointer was fast
    const now = gesture.current;
    gesture.current = null;
    setDraft(null);
    if (!now) return;
    let { result } = now;
    if (now.kind === "move" && !result) { // a click
      if (now.isNew) putItem(now.item);
      if (tool === "edit" && now.item.type === "text") focusText();
      return;
    }
    if (now.kind === "draw") result ??= strokeItem(now.id, now.points, { width: Math.max(1, size / 7), color });
    if (!result) return;
    if (["box", "resize"].includes(now.kind)) {
      result = normalizeBox(result);
      if (result.w < 3 || result.h < 3) return; // a click, not a box
    }
    putItem(result);
  };
  const cancel = () => { gesture.current = null; setDraft(null); };

  const work = async (label, action) => {
    if (busy) return;
    setBusy(label);
    setError("");
    try { await action(); } catch (err) { setError(err?.message || "Something went wrong. Please try again."); } finally { setBusy(""); }
  };
  const addImage = (file) => work("Adding the picture…", async () => {
    const image = await loadImage(file).catch(() => { throw new Error("We couldn’t open this picture. Please use a JPG or PNG file."); });
    const [viewWidth, viewHeight] = turnedSize(page);
    const fit = Math.min((viewWidth * 0.4) / image.width, (viewHeight * 0.4) / image.height);
    const [w, h] = [image.width * fit, image.height * fit];
    const [x, y] = toPagePoint(page, [(viewWidth - w) / 2, (viewHeight - h) / 2]);
    const next = { id: newId(), type: "image", x, y, turn: uprightTurn(page), w, h, image };
    putItem(next);
    setTool("select");
    setSelected(next.id);
  });
  const addPdf = (file) => work("Adding the PDF…", async () => {
    const source = { ...await openPdf(file), file };
    added.current.push(source);
    const more = await pagesOf(source);
    commit((all) => [...all, ...more]);
    setPageKey(more[0].key);
  });
  const download = () => work("Saving…", async () => {
    const { writePdf } = await import("../../utils/pdfWriter");
    const url = URL.createObjectURL(await writePdf(pages));
    const link = Object.assign(document.createElement("a"), { href: url, download: editedName(first.name) });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setSaved(pages);
  });
  // Let Vidu Edit: what the PDF says now, and what its edits need later.
  const describe = async () => {
    const places = nearestPages(pages.length, position);
    const lines = new Map();
    for (const place of places) lines.set(pages[place].key, await readLines(pages[place].source.pdf, pages[place].index).catch(() => []));
    const sent = describePages(pages, places, (other) => lines.get(other.key), selected);
    const drawn = new Map(); // page key -> sheet, only of the last step: they are large
    setSelected(null);
    return {
      body: { page_count: pages.length, current_page: position + 1, selected: sent.selected, pages: sent.pages },
      context: {
        refs: sent.refs, order: pages.map((other) => other.key), group: `vidu ${newId()}`, steps: 0, measure, newId,
        linesOf: (key) => lines.get(key) ?? [],
        copyOf: (line, key) => copyLine(newId(), line, drawn.get(key), measure),
        ready: async (needed) => {
          for (const key of drawn.keys()) if (!needed.some((other) => other.key === key)) drawn.delete(key);
          for (const other of needed) if (!drawn.has(other.key)) drawn.set(other.key, await drawSheet(other.source.pdf, other.index));
        },
      },
    };
  };
  // Makes one of its edits, for the user to watch: first where, then the change.
  // onChange gets each change in words, with the pages after it.
  const applyEdit = async (action, context, { signal, onChange }) => {
    for (const step of expandAction(action, context.refs)) {
      const key = pageOfStep(step, context);
      const target = latest.current.find((other) => other.key === key);
      if (!target || signal.aborted) continue;
      await context.ready(latest.current.filter((other) => pagesOfStep(step, context).includes(other.key)));
      const plan = applyStep(latest.current, step, context);
      if (!plan || signal.aborted) continue;
      const pause = (context.steps += 1) > 12 ? 60 : 420; // many changes: do not make the user wait
      setPageKey(key);
      setMarks({ id: newId(), key, boxes: plan.before });
      await sleep(pause);
      if (signal.aborted) break;
      // Once more, on the pages as they are now: the user may have gone on editing.
      const place = latest.current.findIndex((other) => other.key === key);
      const result = applyStep(latest.current, step, context);
      if (!result) continue;
      latest.current = result.pages;
      commit(() => result.pages, context.group); // one request is one step back
      if (step.type === "delete_page") setPageKey(result.pages[Math.min(place, result.pages.length - 1)].key);
      setMarks({ id: newId(), key, boxes: result.after, done: true });
      onChange(result.change, result.pages);
      await sleep(pause);
    }
    if (!signal.aborted) setMarks(null);
  };
  useEffect(() => {
    const mark = marks && stageRef.current?.querySelector(".pdf-mark");
    if (!mark) return;
    const { top, bottom } = mark.getBoundingClientRect();
    if (top < 170 || bottom > window.innerHeight - 40) mark.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [marks]);
  const close = () => { if (!changed || window.confirm("Close this PDF? Changes you have not downloaded will be lost.")) onClose(); };

  const show = (key) => { setPageKey(key); setSelected(null); };
  const deletePage = (index) => {
    if (pages.length === 1) return;
    show(pages[index === position ? (index ? index - 1 : 1) : position].key);
    commit((all) => all.filter((_, other) => other !== index));
  };

  if (!page) return error ? <p className="dl-error" role="alert">{error}</p> : <p className="dl-hint" role="status">Opening the PDF…</p>;

  const colored = item ? item.type !== "image" : !["select", "edit"].includes(tool);
  const highlighting = item ? item.type === "highlight" : tool === "highlight";
  const erasing = item ? item.type === "cover" : tool === "cover";
  const sized = item ? ["text", "draw"].includes(item.type) : ["text", "draw"].includes(tool);
  const itemSize = item?.type === "draw" ? Math.round(item.width * 7) : item?.size;
  const hint = picking ? "Click the page where the color should come from." : item?.garbled ? "This PDF doesn’t store these letters correctly. Please type the line again."
    : item && onText ? "Drag it on the page to move it."
      : tool === "edit" && read.of === of && !read.lines.length ? "No text found on this page; it may be a scan. Use Erase, then Add text."
        : HINTS[tool];
  const changeColor = (value) => {
    if (item) putItem({ ...item, color: value }, `color ${item.id}`);
    if (highlighting) setMarker(value); else if (erasing) setEraser(value); else setColor(value);
  };
  const changeSize = (value) => {
    setSize(value);
    if (item?.type === "text") putItem(measure({ ...item, size: value }), `size ${item.id}`);
    if (item?.type === "draw") {
      const points = item.points.map(([x, y]) => [x + item.x, y + item.y]);
      putItem(strokeItem(item.id, points, { width: Math.max(1, value / 7), color: item.color }), `size ${item.id}`);
    }
  };

  return <div className="pdf-editor">
    <div className="pdf-tools" role="toolbar" aria-label="Editing tools">
      {TOOLS.map(([code, label]) => <button type="button" key={code} className="pdf-tool" aria-pressed={tool === code}
        onClick={() => { setTool(code); setPicking(false); if (code !== "select") setSelected(null); }}>{label}</button>)}
      <label className="pdf-tool">Image<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={!!busy}
        onChange={(event) => { const [file] = event.target.files; event.target.value = ""; if (file) void addImage(file); }} /></label>
      <span className="pdf-tools-gap" />
      <button type="button" className="pdf-tool" onClick={undo} disabled={!history.past.length}>Undo</button>
      <button type="button" className="pdf-tool" onClick={redo} disabled={!history.future.length}>Redo</button>
      <button type="button" className="pdf-tool" onClick={close}>Close</button>
      <button type="button" className="dl-primary" onClick={() => void download()} disabled={!!busy}>{busy || "Download PDF"}</button>
    </div>
    <div className="pdf-options">
      {item?.type === "text" && <textarea ref={textRef} rows={Math.min(5, item.text.split("\n").length)} value={item.text} aria-label="Text on the page"
        onChange={(event) => putItem(measure({ ...item, text: event.target.value }), `text ${item.id}`)} />}
      {colored && <label>Color <input type="color" value={item?.color ?? (highlighting ? marker : erasing ? eraser : color)} onChange={(event) => changeColor(event.target.value)} /></label>}
      {colored && <button type="button" className="pdf-tool" aria-pressed={picking} onClick={() => setPicking((on) => !on)}>Pick from page</button>}
      {sized && <label>Size <input type="range" min="6" max="96" value={itemSize ?? size} onChange={(event) => changeSize(Number(event.target.value))} /> <output>{itemSize ?? size}</output></label>}
      {item && <button type="button" className="pdf-secondary pdf-danger" onClick={removeItem}>Remove</button>}
      <p className="dl-hint">{hint}</p>
    </div>
    {error && <p className="dl-error" role="alert">{error}</p>}
    <div className={`pdf-edit-area${limits?.agent_enabled ? " pdf-edit-area--agent" : ""}`}>
      <div className="pdf-pages">
        <ol aria-label="Pages">{pages.map((other, index) => <li key={other.key} className={index === position ? "is-current" : undefined}>
          <button type="button" className="pdf-thumb" onClick={() => show(other.key)} aria-label={`Page ${index + 1}`} aria-current={index === position ? "true" : undefined}>
            <LazyThumb page={other} /><span>{index + 1}</span>
          </button>
          {index === position && <div className="pdf-page-actions">
            <button type="button" title="Move earlier" aria-label="Move page earlier" disabled={index === 0} onClick={() => commit((all) => movePage(all, index, index - 1))}>↑</button>
            <button type="button" title="Move later" aria-label="Move page later" disabled={index === pages.length - 1} onClick={() => commit((all) => movePage(all, index, index + 1))}>↓</button>
            <button type="button" title="Rotate" aria-label="Rotate page" onClick={() => changePage(other.key, (now) => ({ ...now, turn: (now.turn + 90) % 360 }))}>⟳</button>
            <button type="button" title="Delete page" aria-label="Delete page" disabled={pages.length === 1} onClick={() => deletePage(index)}>✕</button>
          </div>}
        </li>)}</ol>
        <label className="pdf-tool pdf-add">+ Add PDF<input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={!!busy}
          onChange={(event) => { const [file] = event.target.files; event.target.value = ""; if (file) void addPdf(file); }} /></label>
      </div>
      <div className={`pdf-stage pdf-stage--${picking ? "pick" : tool}`} ref={stageRef}>
        {width > 0 && <PageCanvas key={page.key} page={page} width={width} draft={draft} selected={selected} handle={12 / scale} lines={editable} marks={marks?.key === page.key ? marks : null}
          label={`Page ${position + 1} of ${pages.length}`}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} />}
      </div>
      {limits?.agent_enabled && <PdfAgent cost={limits.agent_credit_cost} pages={pages} describe={describe} apply={applyEdit} onEnd={() => setMarks(null)} onUndo={undo} />}
    </div>
  </div>;
}

// Drawn only once it scrolls into view: a long PDF has hundreds of pages.
function LazyThumb({ page }) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return undefined;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setSeen(true); }, { rootMargin: "200px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [seen]);
  const [width, height] = turnedSize(page);
  const shown = Math.min(96, (130 * width) / height);
  return <span ref={ref} className="pdf-thumb-paper" style={{ width: shown, height: (shown * height) / width }}>
    {seen && <PageCanvas page={page} width={shown} draft={null} selected={null} handle={0} />}
  </span>;
}
