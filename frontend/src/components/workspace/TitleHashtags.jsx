import { useEffect, useId, useRef, useState } from "react";
import { getVideoMetadata } from "../../api/videoApi";
import { requireSignIn } from "../../utils/authGate";
import {
  METADATA_LANGUAGES, allMetadataText, metadataError, metadataKey, metadataRequest, readMetadata,
} from "../../utils/metadata";
import "./TitleHashtags.css";

// Results stay for the visit, per range and language, with the title picked and the
// hashtags removed: the same reel is shown in its card and in the editor.
const results = new Map();
const running = new Map();
const languages = new Map();

function load(key, videoId, range, language) {
  if (!running.has(key)) {
    running.set(key, getVideoMetadata(videoId, metadataRequest(range, language)).then(({ data }) => {
      const found = readMetadata(data);
      if (!found) throw new Error("empty");
      results.set(key, { ...found, picked: 0, removed: [] });
    }).finally(() => running.delete(key)));
  }
  return running.get(key);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* no permission, or not a secure page: try the old way */ }
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { /* reported to the user */ }
  area.remove();
  focused?.focus?.({ preventScroll: true });
  return copied;
}

// range: {start_time, end_time} of a reel, or nothing for the whole video.
export default function TitleHashtags({ videoId, range = null, subject = "this reel" }) {
  const place = metadataKey(videoId, range, "");
  const [language, setLanguage] = useState(() => languages.get(place) || "auto");
  // The cache lives outside React; this redraws after it changes.
  const [, redraw] = useState(0);
  const [failure, setFailure] = useState(null);
  const [copied, setCopied] = useState("");
  const mounted = useRef(true);
  const name = useId();
  const key = metadataKey(videoId, range, language);
  // Its request may still be running from before: a card is redrawn when its reel changes state.
  const [joined] = useState(() => (running.has(key) ? key : ""));
  const [loadingKey, setLoadingKey] = useState(joined);
  const result = results.get(key);
  const loading = loadingKey === key;
  const error = failure?.key === key ? failure.message : "";
  const opened = !!result || loading || !!error || languages.has(place);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(""), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!joined) return;
    Promise.resolve(running.get(joined))
      .catch((err) => { if (mounted.current) setFailure({ key: joined, message: metadataError(err) }); })
      .finally(() => { if (mounted.current) setLoadingKey((current) => (current === joined ? "" : current)); });
  }, [joined]);

  const fetchFor = async (wanted) => {
    if (!requireSignIn()) return;
    const wantedKey = metadataKey(videoId, range, wanted);
    languages.set(place, wanted);
    setLanguage(wanted);
    setFailure(null);
    setLoadingKey(wantedKey);
    try {
      await load(wantedKey, videoId, range, wanted);
    } catch (err) {
      if (mounted.current) setFailure({ key: wantedKey, message: metadataError(err) });
    } finally {
      // A slower answer for another language must not stop this one's progress note.
      if (mounted.current) setLoadingKey((current) => (current === wantedKey ? "" : current));
    }
  };
  const pickLanguage = (wanted) => {
    if (wanted === language) return;
    if (results.has(metadataKey(videoId, range, wanted))) {
      languages.set(place, wanted);
      setLanguage(wanted);
      setFailure(null);
    } else void fetchFor(wanted);
  };
  const change = (patch) => { results.set(key, { ...result, ...patch }); redraw((count) => count + 1); };
  const copy = async (what, text) => setCopied((await copyText(text)) ? what : "failed");

  if (!opened) return <div className="th th--closed">
    <button type="button" className="th-open" onClick={() => fetchFor(language)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16" /></svg>
      Get title &amp; hashtags <span className="th-free">Free</span></button>
  </div>;

  const title = result?.titles[result.picked] || "";
  const hashtags = result ? result.hashtags.filter((tag) => !result.removed.includes(tag)) : [];
  const copyLabel = (what, label) => (copied === what ? "Copied" : label);
  return <section className="th" aria-label={`Title and hashtags for ${subject}`} aria-busy={loading}>
    <div className="th-head">
      <h4>Title &amp; hashtags <span className="th-free">Free</span></h4>
      <div className="th-langs" role="group" aria-label="Language">
        {METADATA_LANGUAGES.map(([value, label]) => <button type="button" key={value} aria-pressed={language === value} disabled={loading}
          onClick={() => pickLanguage(value)}>{label}</button>)}
      </div>
    </div>
    <p className="th-status" role="status">{loading ? `Writing a title and hashtags for ${subject}…` : ""}</p>
    {error && <p className="th-error" role="alert">{error}</p>}
    {!loading && !result && <button type="button" className="th-btn" onClick={() => fetchFor(language)}>Try again</button>}
    {result && <div className={loading ? "is-loading" : undefined}>
      {result.titles.length > 0 && <fieldset className="th-titles">
        <legend>Pick a title</legend>
        {result.titles.map((option, index) => <label key={option}>
          <input type="radio" name={name} checked={result.picked === index} onChange={() => change({ picked: index })} />
          <span>{option}</span></label>)}
      </fieldset>}
      {result.description && <><h5>Description</h5><p className="th-description">{result.description}</p></>}
      {result.hashtags.length > 0 && <><h5>Hashtags</h5>
        <ul className="th-tags">
          {hashtags.map((tag) => <li key={tag}><button type="button" onClick={() => change({ removed: [...result.removed, tag] })} aria-label={`Remove ${tag}`} title="Remove">
            {tag} <span aria-hidden="true">×</span></button></li>)}
          {result.removed.length > 0 && <li><button type="button" className="th-restore" onClick={() => change({ removed: [] })}>Restore all</button></li>}
        </ul></>}
      <div className="th-actions">
        <button type="button" className="th-btn th-btn--main" onClick={() => copy("all", allMetadataText(title, result.description, hashtags))}>{copyLabel("all", "Copy all")}</button>
        {title && <button type="button" className="th-btn" onClick={() => copy("title", title)}>{copyLabel("title", "Copy title")}</button>}
        {hashtags.length > 0 && <button type="button" className="th-btn" onClick={() => copy("tags", hashtags.join(" "))}>{copyLabel("tags", "Copy hashtags")}</button>}
        <button type="button" className="th-btn" onClick={() => fetchFor(language)} disabled={loading}>Regenerate</button>
      </div>
      <p className="th-status" role="status">{copied === "failed" ? "Your browser blocked copying. Select the text and copy it yourself." : copied ? "Copied to the clipboard." : ""}</p>
    </div>}
  </section>;
}
