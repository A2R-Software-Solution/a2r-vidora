import { useEffect, useRef, useState } from "react";

// One page of an open PDF at a time, as wide as its box.
export default function PdfViewer({ pdf, page, onPage }) {
  const boxRef = useRef(null);
  const canvasRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [failedPage, setFailedPage] = useState(0);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Hidden pages measure 0; keep what is drawn.
      if (entry.contentRect.width) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(boxRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!width) return undefined;
    let task = null;
    let cancelled = false;
    (async () => {
      const source = await pdf.getPage(page);
      if (cancelled) return;
      const natural = source.getViewport({ scale: 1 });
      const viewport = source.getViewport({ scale: (width / natural.width) * Math.min(window.devicePixelRatio || 1, 2) });
      // Drawn aside, then shown at once: no blank page in between.
      const drawing = Object.assign(document.createElement("canvas"), {
        width: Math.floor(viewport.width), height: Math.floor(viewport.height),
      });
      task = source.render({ canvas: drawing, viewport });
      await task.promise;
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      canvas.width = drawing.width;
      canvas.height = drawing.height;
      canvas.getContext("2d").drawImage(drawing, 0, 0);
      setFailedPage(0);
    })().catch(() => { if (!cancelled) setFailedPage(page); });
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, page, width]);

  return (
    <div className="pdf-viewer">
      <div className="pdf-viewer-bar">
        <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">←</button>
        <span aria-live="polite">Page {page} of {pdf.numPages}</span>
        <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pdf.numPages} aria-label="Next page">→</button>
      </div>
      <div className="pdf-sheet" ref={boxRef}>
        {failedPage === page && <p className="dl-error" role="alert">This page could not be shown.</p>}
        <canvas ref={canvasRef} role="img" aria-label={`Page ${page} of the PDF`} />
      </div>
    </div>
  );
}
