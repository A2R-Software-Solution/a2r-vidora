import { useEffect, useState, useRef } from "react";
import { CREDITS_MESSAGE, isYouTubeVideoUrl, YOUTUBE_LINK_MESSAGE } from "../../utils/videoInput";
import SiteLink from "../common/SiteLink";
import SnowLedge from "../theme/snow/SnowLedge";
import { useCredits } from "../../hooks/useCredits";
import { usePlans } from "../../hooks/usePlans";
import { requireSignIn } from "../../utils/authGate";
import { acceptList, allowsAudio, fileKind, formatBytes } from "../../utils/videoUpload";

function AnalysisStatus({ restoring }) {
  const [takingLonger, setTakingLonger] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTakingLonger(true), 60_000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="analysis-status" role="status" aria-live="polite" aria-atomic="true">
      {restoring ? (
        <strong>Retrieving your previous analysis…</strong>
      ) : takingLonger ? (
        <strong>Still working on your video. Thanks for your patience!</strong>
      ) : (
        <>
          <strong>Hang tight! We’re getting your video ready.</strong>
          <span>Our system may need a moment to warm up. This can take about a minute.</span>
        </>
      )}
    </div>
  );
}

const PHASE_TEXT = { checking: "Checking file…", uploading: "Uploading", starting: "Starting analysis…" };

// A picked file, shown in place of the link field; its background fills as it uploads.
function FileChip({ upload }) {
  const { file, busy, phase, progress, limits, onRemove, onCancel } = upload;
  const percent = progress.total ? Math.floor((progress.loaded / progress.total) * 100) : 0;
  const filled = phase === "starting" ? 100 : phase === "uploading" ? percent : 0;
  return (
    <div className="upload-chip" style={{ "--filled": `${filled}%` }} aria-busy={busy}>
      <span className="upload-chip-icon" aria-hidden="true">{fileKind(file.name, limits) === "audio" ? "♫" : "▶"}</span>
      <span className="upload-chip-name" title={file.name}>{file.name}</span>
      <span className="upload-chip-meta" role={busy ? "status" : undefined} aria-live="polite">
        {busy ? `${PHASE_TEXT[phase]}${phase === "uploading" ? ` ${percent}%` : ""}` : formatBytes(file.size)}
      </span>
      {phase !== "starting" && (
        <button type="button" className="upload-chip-remove" onClick={busy ? onCancel : onRemove}
          aria-label={busy ? "Cancel upload" : "Remove file"} title={busy ? "Cancel upload" : "Remove file"}>✕</button>
      )}
    </div>
  );
}

// upload: the upload option (null hides it): a small button in the bar, and
// the picked file as a chip in place of the link field.
// children: the line under the bar while a file is picked.
export default function InputBox({ onAnalyze, loading, restoring = false, error, onClearError, mode = "analyze", upload = null, children }) {
  const [url, setUrl] = useState("");
  const [validationError, setValidationError] = useState(null);
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const plans = usePlans();
  const credits = useCredits();
  const visibleError = validationError || error;
  const fileMode = Boolean(upload?.file);
  const busy = loading || Boolean(upload?.busy);

  const handleAnalyze = () => {
    const trimmed = url.trim();
    if (!isYouTubeVideoUrl(trimmed)) {
      setValidationError(YOUTUBE_LINK_MESSAGE);
      onClearError?.();
      inputRef.current?.focus();
      return;
    }
    setValidationError(null);
    if (!requireSignIn()) return;
    onAnalyze(trimmed);
  };

  return (
    <>
      <div className="input-wrap reveal-up delay-3">
        <span className="input-icon" aria-hidden="true">{fileMode ? "📎" : "🔍"}</span>
        {fileMode ? <FileChip upload={upload} /> : <input
          ref={inputRef}
          aria-label="YouTube video link"
          aria-invalid={Boolean(validationError)}
          aria-describedby={visibleError ? "analysis-input-error" : undefined}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setValidationError(null);
            onClearError?.();
          }}
          placeholder="https://www.youtube.com/watch?v=..."
          onKeyDown={(event) => { if (event.key === "Enter" && !busy) handleAnalyze(); }}
          disabled={busy}
        />}
        {upload && !fileMode && <>
          <input ref={fileRef} type="file" hidden accept={acceptList(upload.limits)}
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) upload.onPick(file); }} />
          <button type="button" className="upload-icon-button" disabled={busy}
            onClick={() => fileRef.current?.click()}
            aria-label={allowsAudio(upload.limits) ? "Upload a video or audio file" : "Upload a video file"}
            title={allowsAudio(upload.limits)
              ? `Upload a video (up to ${formatBytes(upload.limits.max_video_bytes)}) or audio file (up to ${formatBytes(upload.limits.max_audio_bytes)})`
              : `Upload a video (up to ${formatBytes(upload.limits.max_video_bytes)})`}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            <span className="upload-icon-text" aria-hidden="true">Upload file</span>
          </button>
        </>}
        <button
          className="analyze"
          onClick={fileMode ? upload.onStart : handleAnalyze}
          disabled={busy || (fileMode && upload.invalid)}
          aria-label={loading ? (restoring ? "Retrieving previous analysis" : "Analyzing video") : upload?.busy ? "Uploading file" : undefined}
        >
          {busy ? (
            <span className="btn-loading" aria-hidden="true">
              <span className="dot"></span>
              <span className="dot"></span>
              <span className="dot"></span>
            </span>
          ) : fileMode ? "Upload & Analyze →" : (
            mode === "reels" ? "Prepare Video →" : "Analyze Video →"
          )}
        </button>
        <SnowLedge />
      </div>
      {loading && <AnalysisStatus restoring={restoring} />}
      {visibleError && <div id="analysis-input-error" className="analysis-status analysis-error" role="alert">
        {visibleError}
        {visibleError === CREDITS_MESSAGE && <> <SiteLink href="/pricing">See pricing</SiteLink></>}
      </div>}
      {!loading && children}
      <div className="providers reveal-up delay-4">
        <span><span className="provider-icon yt">▶</span> YouTube</span>
      </div>
      <div className="hint reveal-up delay-4">
        {credits ? `You have ${credits.available} credits.` : `Sign in to get ${plans.user_monthly_credits} free credits when you sign up.`}{" "}
        <SiteLink href="/pricing">Pricing</SiteLink>
      </div>
    </>
  );
}
