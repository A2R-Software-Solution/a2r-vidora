import { useEffect, useRef, useState } from "react";
import { drawItems, lineBox, turnedSize, viewMatrix } from "../../utils/pdfEdit";

// One edited page: the PDF's own content below, the added items above.
// The page is redrawn by pdf.js only when it, its size or its turn changes.
export default function PageCanvas({ page, width, draft, selected, handle, label, lines = null, marks = null, ...events }) {
  const baseRef = useRef(null);
  const topRef = useRef(null);
  const [failed, setFailed] = useState(false);
  const { source, index, turn } = page;
  const [pageWidth, pageHeight] = turnedSize(page);
  const height = (width * pageHeight) / pageWidth;
  const ratio = typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2);

  useEffect(() => {
    let task = null;
    let cancelled = false;
    (async () => {
      const original = await source.pdf.getPage(index + 1);
      if (cancelled) return;
      const viewport = original.getViewport({ scale: (width / pageWidth) * ratio, rotation: (original.rotate + turn) % 360 });
      const drawing = Object.assign(document.createElement("canvas"), {
        width: Math.max(1, Math.round(viewport.width)), height: Math.max(1, Math.round(viewport.height)),
      });
      task = original.render({ canvas: drawing, viewport });
      await task.promise;
      const canvas = baseRef.current;
      if (cancelled || !canvas) return;
      canvas.width = drawing.width;
      canvas.height = drawing.height;
      canvas.getContext("2d").drawImage(drawing, 0, 0);
      setFailed(false);
    })().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; task?.cancel(); };
  }, [source, index, turn, width, pageWidth, ratio]);

  useEffect(() => {
    const canvas = topRef.current;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    const scale = canvas.width / pageWidth;
    context.scale(scale, scale);
    context.transform(...viewMatrix(page));
    drawItems(context, [...page.items.filter((item) => item.id !== draft?.id), ...(draft ? [draft] : [])]);
    // The PDF's own lines that a click would edit.
    context.strokeStyle = "rgba(183, 77, 35, 0.45)";
    context.lineWidth = pageWidth / width;
    lines?.forEach((line) => {
      if (line.key === draft?.line) return;
      const box = lineBox(line);
      context.save();
      context.translate(box.x, box.y);
      context.rotate((box.turn * Math.PI) / 180);
      context.strokeRect(0, 0, box.w, box.h);
      context.restore();
    });
    const chosen = draft?.id === selected ? draft : page.items.find((item) => item.id === selected);
    if (!chosen) return;
    context.translate(chosen.x, chosen.y);
    context.rotate((chosen.turn * Math.PI) / 180);
    context.strokeStyle = context.fillStyle = "#b74d23";
    context.lineWidth = 1.5 * (pageWidth / width);
    context.strokeRect(-3, -3, chosen.w + 6, chosen.h + 6);
    if (["cover", "highlight", "image"].includes(chosen.type)) context.fillRect(chosen.w - handle / 2, chosen.h - handle / 2, handle, handle);
  }, [page, draft, selected, handle, lines, width, height, pageWidth, ratio]);

  return <div className="pdf-paper" style={{ width, height }} {...events}>
    <canvas ref={baseRef} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
    <canvas ref={topRef} aria-hidden="true" />
    {/* The texts Vidu is working on. */}
    {marks?.boxes.map((box, place) => <span key={`${marks.id} ${place}`} className={`pdf-mark${marks.done ? " pdf-mark--done" : ""}`} aria-hidden="true" style={{
      left: `${((box.left - 4) / pageWidth) * 100}%`, top: `${((box.top - 3) / pageHeight) * 100}%`,
      width: `${((box.right - box.left + 8) / pageWidth) * 100}%`, height: `${((box.bottom - box.top + 6) / pageHeight) * 100}%`,
    }}>{place === 0 && !marks.done && <b>Vidu</b>}</span>)}
    {failed && <p className="dl-error" role="alert">This page could not be shown.</p>}
  </div>;
}
