import { lazy, Suspense, useEffect, useState } from "react";
import LoadBoundary from "../components/common/LoadBoundary";
import FilePicker from "../components/pdf/FilePicker";
import { usePdfLimits } from "../hooks/usePdfLimits";
import PdfTabs from "../components/pdf/PdfTabs";
import "./DownloaderPage.css";
import "./PdfChatPage.css";
import "./PdfEditorPage.css";
import "../components/workspace/ChatPanel.css";

const PdfEditor = lazy(() => import("../components/pdf/PdfEditor"));

export default function PdfEditorPage({ active }) {
  const [file, setFile] = useState(null); // {name, file, pdf, pageCount, close}
  const agent = usePdfLimits()?.agent_enabled;
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => file?.close(), [file]);

  const choose = async (chosen) => {
    setOpening(true);
    setError("");
    try {
      const { openPdf } = await import("../utils/pdfReader");
      setFile({ ...await openPdf(chosen), file: chosen, name: chosen.name });
    } catch (err) {
      setError(err?.message || "We couldn’t open this PDF. Please try again.");
    } finally {
      setOpening(false);
    }
  };

  return <article className={`public-page pdf-edit-page${file ? " pdf-edit-page--open" : ""}`}>
    {file ? <header className="pdf-head"><h1>{file.name}</h1></header> : <>
      <PdfTabs current="editor" />
      <header className="public-header">
        <p className="public-eyebrow">PDF Editor</p>
        <h1>Edit a PDF</h1>
        <p className="public-intro">Change the text in a PDF, add new text in any language, draw or sign, highlight, and add pictures. Rotate, delete, reorder or merge pages. Free, no sign-in needed.</p>
      </header>
      <FilePicker label={opening ? "Opening…" : "Choose a PDF"} disabled={opening} onFile={(chosen) => void choose(chosen)} />
      <p className="dl-hint">Your file is not uploaded. Editing happens on your device{agent ? "; only Let Vidu Edit sends the PDF’s text to our AI, when you ask it to." : "."}</p>
      {error && <p className="dl-error" role="alert">{error}</p>}
    </>}
    {file && <LoadBoundary><Suspense fallback={<p className="dl-hint" role="status">Opening the editor…</p>}>
      <PdfEditor key={file.name} first={file} active={active} onClose={() => setFile(null)} />
    </Suspense></LoadBoundary>}
  </article>;
}
