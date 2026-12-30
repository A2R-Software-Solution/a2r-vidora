import { useEffect, useId, useRef, useState } from "react";
import { createDocument, deleteDocument, getDocument, listDocuments } from "../api/documentApi";
import SiteLink from "../components/common/SiteLink";
import FilePicker from "../components/pdf/FilePicker";
import PdfChat from "../components/pdf/PdfChat";
import PdfTabs from "../components/pdf/PdfTabs";
import PdfViewer from "../components/pdf/PdfViewer";
import { refreshCredits, useCredits } from "../hooks/useCredits";
import { usePdfLimits } from "../hooks/usePdfLimits";
import { requireSignIn } from "../utils/authGate";
import { documentCost, documentError, documentFailure, isDocumentActive, pdfProblem, plural } from "../utils/pdfChat";
import { openPdf, readPdfText } from "../utils/pdfReader";
import "./DownloaderPage.css";
import "./PdfChatPage.css";
import "./PdfEditorPage.css";

const POLL_MS = 2500;
const STATUS = { queued: "Preparing…", processing: "Preparing…", completed: "Ready", failed: "Failed" };

export default function PdfChatPage({ signedIn, active }) {
  const limits = usePdfLimits();
  const credits = useCredits();
  const uid = useId();
  // The PDF open on this device: {id, name, pdf, pageCount, pages, characters, close}.
  // `id` is also the document's id on the server once it has been started.
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(null); // {name, done, total}
  const [error, setError] = useState("");
  const [document, setDocument] = useState(null);
  const [starting, setStarting] = useState(false);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const readRef = useRef(null);
  const enabled = limits?.enabled === true;

  useEffect(() => () => file?.close(), [file]);
  useEffect(() => () => readRef.current?.abort(), []);

  useEffect(() => {
    if (!enabled || !signedIn || !active) return undefined;
    const controller = new AbortController();
    listDocuments(controller.signal).then(({ data }) => setItems(data.items))
      .catch((err) => { if (err?.code !== "ERR_CANCELED") setItems((old) => old ?? []); });
    return () => controller.abort();
  }, [enabled, signedIn, active, refresh]);

  // Follow a document until it is ready. A failed look is repeated.
  const activeId = isDocumentActive(document) ? document.id : null;
  useEffect(() => {
    if (!activeId) return undefined;
    let timer = 0;
    let gone = false;
    const look = async () => {
      let next = null;
      try { next = (await getDocument(activeId)).data; } catch (err) {
        if (!gone && [404, 410].includes(err?.response?.status)) { setDocument(null); setError(documentError(err)); return; }
      }
      if (gone) return;
      if (next) setDocument(next);
      if (!next || isDocumentActive(next)) timer = setTimeout(look, POLL_MS);
      else { void refreshCredits(); setRefresh((value) => value + 1); }
    };
    timer = setTimeout(look, POLL_MS);
    return () => { gone = true; clearTimeout(timer); };
  }, [activeId]);

  // attachTo: a document opened from the list, whose pages should be shown again.
  const choose = async (chosen, attachTo = null) => {
    readRef.current?.abort();
    const controller = new AbortController();
    readRef.current = controller;
    const { signal } = controller;
    setError("");
    setReading({ name: chosen.name, done: 0, total: 0 });
    let opened = null;
    try {
      opened = await openPdf(chosen);
      signal.throwIfAborted();
      if (attachTo) {
        if (opened.pageCount !== attachTo.page_count) throw new Error("This is not the same PDF: it has a different number of pages.");
        setFile({ ...opened, id: attachTo.id, name: chosen.name, pages: [], characters: 0 });
      } else {
        const tooLong = opened.pageCount > limits.max_pages;
        const text = tooLong ? { pages: [], characters: 0 } : await readPdfText(opened.pdf, {
          signal, onPage: (done) => { if (!signal.aborted) setReading({ name: chosen.name, done, total: opened.pageCount }); },
        });
        signal.throwIfAborted();
        setDocument(null);
        setPage(1);
        setFile({ ...opened, ...text, id: crypto.randomUUID(), name: chosen.name });
      }
    } catch (err) {
      opened?.close();
      if (!signal.aborted) setError(err.message);
    } finally {
      if (readRef.current === controller) setReading(null);
    }
  };

  const start = async () => {
    if (starting || !requireSignIn()) return;
    setStarting(true);
    setError("");
    try {
      const { data } = await createDocument({ id: file.id, filename: file.name, page_count: file.pageCount, pages: file.pages });
      setDocument(data);
    } catch (err) {
      setError(documentError(err));
      // Refused: the next try is a new document. No reply: it may exist, so the
      // same id is sent again and is not charged twice.
      if (err?.response) setFile((now) => now && { ...now, id: crypto.randomUUID() });
    } finally {
      setStarting(false);
      setRefresh((value) => value + 1);
      void refreshCredits();
    }
  };

  const close = () => { setDocument(null); setFile(null); setError(""); setPage(1); setRefresh((value) => value + 1); };
  const open = (item) => {
    setError("");
    setPage(1);
    if (file?.id !== item.id) setFile(null);
    setDocument(item);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const remove = async (item) => {
    if (!window.confirm(`Delete “${item.title}” with its summary and questions? This cannot be undone.`)) return;
    try {
      await deleteDocument(item.id);
      if (document?.id === item.id) close();
      setItems((old) => old?.filter((other) => other.id !== item.id));
    } catch (err) { setError(documentError(err)); }
    void refreshCredits();
  };

  const problem = file && !document && limits ? pdfProblem(file, limits) : "";
  const cost = file && !problem && limits ? documentCost(file.pages.length, file.characters, limits) : 0;
  const withoutText = file ? file.pageCount - file.pages.length : 0;
  const shown = document && file?.id === document.id ? file : null;

  if (document) return (
    <article className="public-page pdf-page pdf-page--open">
      <header className="pdf-head">
        <div>
          <h1>{document.title}</h1>
          <p className="dl-hint">{plural(document.page_count, "page")} · {plural(document.credit_cost, "credit")} · kept until {new Date(document.expires_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</p>
        </div>
        <div className="pdf-head-actions">
          <button type="button" className="pdf-secondary" onClick={close}>Open another PDF</button>
          <button type="button" className="pdf-secondary pdf-danger" onClick={() => void remove(document)}>Delete</button>
        </div>
      </header>
      {error && <p className="dl-error" role="alert">{error}</p>}
      <div className="pdf-workspace">
        <div className="pdf-side">
          {shown ? <PdfViewer key={shown.id} pdf={shown.pdf} page={page} onPage={setPage} /> : <>
            <p className="dl-hint">Your file stays on your device. Choose the same PDF to see its pages beside the chat.</p>
            <FilePicker label={reading ? "Opening…" : "Show the pages"} disabled={!!reading} onFile={(chosen) => void choose(chosen, document)} />
          </>}
        </div>
        <div className="pdf-main">
          {isDocumentActive(document) && <div className="pdf-card" role="status">
            <h2>Preparing your PDF</h2>
            <p>{document.embedded_chunk_count < document.chunk_count ? "Reading the text" : "Writing the summary"}…</p>
            <progress max={document.chunk_count + 1} value={document.embedded_chunk_count} aria-label="Progress" />
          </div>}
          {document.status === "failed" && <div className="pdf-card" role="alert"><p>{documentFailure(document)}</p></div>}
          {document.status === "completed" && <>
            <div className="pdf-card"><h2>Summary</h2><p>{document.summary}</p></div>
            <PdfChat key={document.id} documentId={document.id} pageCount={document.page_count}
              onPage={shown ? setPage : undefined} />
          </>}
        </div>
      </div>
    </article>
  );

  return (
    <article className="public-page pdf-page">
      <PdfTabs current="chat" />
      <header className="public-header">
        <p className="public-eyebrow">PDF Chat</p>
        <h1>Chat with a PDF</h1>
        <p className="public-intro">Get a summary, then ask questions in English, Hindi or Hinglish. Answers link to the page they come from.</p>
        {enabled && credits && <p className="dl-balance" role="status">Credits left: <strong>{credits.available}</strong></p>}
      </header>
      {limits && !enabled ? <p className="dl-note" role="status">PDF Chat is launching soon. Please check back shortly.</p> : <>
        <FilePicker label={reading ? `Reading ${reading.name}${reading.total ? ` (${reading.done} of ${reading.total})` : ""}…` : "Choose a PDF"}
          disabled={!limits || !!reading || starting} onFile={(chosen) => void choose(chosen)} />
        <p className="dl-hint">The file stays on your device. When you press Start, its text is sent to our server and our AI provider.
          {limits && <> Up to {limits.max_pages} pages; 1 credit for every {limits.pages_per_credit} pages with text.</>}</p>
        {error && <p className="dl-error" role="alert">{error}</p>}
        {file && !reading && <section className="dl-preview" aria-labelledby={`${uid}-file`}>
          <h2 id={`${uid}-file`}>{file.name}</h2>
          {problem ? <p className="dl-error" role="alert">{problem}</p> : <>
            <p className="dl-hint">{plural(file.pageCount, "page")}, {file.pages.length} with text</p>
            {withoutText > 0 && <p className="dl-note">{plural(withoutText, "page")} without text (scans or pictures) will be skipped and not charged.</p>}
            {credits && cost > credits.available && <p className="dl-note" role="status">This needs {plural(cost, "credit")} and you have {credits.available}. <SiteLink href="/pricing">See pricing</SiteLink></p>}
            <button type="button" className="dl-primary dl-submit" onClick={() => void start()}
              disabled={starting || (credits != null && cost > credits.available)}>
              {starting ? "Starting…" : `Start for ${plural(cost, "credit")}`}</button>
          </>}
        </section>}
      </>}
      {enabled && signedIn && items?.length > 0 && <section className="dl-history" aria-labelledby={`${uid}-list`}>
        <h2 id={`${uid}-list`}>Your PDFs</h2>
        <ul className="dl-jobs">{items.map((item) => <li className="dl-job" key={item.id}>
          <div className="dl-job-head"><h3>{item.title}</h3><span className={`dl-status dl-status--${item.status}`}>{STATUS[item.status]}</span></div>
          <p className="dl-hint">{plural(item.page_count, "page")} · {plural(item.credit_cost, "credit")}</p>
          <div className="pdf-head-actions">
            {item.status !== "failed" && <button type="button" className="dl-primary" onClick={() => open(item)}>Open</button>}
            <button type="button" className="pdf-secondary pdf-danger" onClick={() => void remove(item)} aria-label={`Delete ${item.title}`}>Delete</button>
          </div>
        </li>)}</ul>
      </section>}
    </article>
  );
}
