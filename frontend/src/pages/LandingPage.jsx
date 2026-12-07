import { useEffect, useRef, useState } from "react";
import InputBox from "../components/landing/InputBox";
import UploadNotice from "../components/landing/UploadBox";
import { useUploadLimits, useVideoUpload } from "../hooks/useVideoUpload";
import { requireSignIn } from "../utils/authGate";
import { checkFile, UPLOAD_MESSAGES, videoOnly } from "../utils/videoUpload";
import YouTubeUnavailable from "../components/landing/YouTubeUnavailable";
import { useVideoAnalyze } from "../hooks/useVideoAnalyze";
import { warmUpVideoAnalysis } from "../api/videoApi";

export default function LandingPage({ onAnalyzed, compact, active = true, mode = "analyze" }) {
  const reels = mode === "reels";
  const { submitVideo, restoreVideo, refreshPrevious, loading, restoring, hasPreviousVideo, error, clearError, youtubeUnavailable, dismissUnavailable } = useVideoAnalyze(mode);
  const warmupStarted = useRef(false);
  const allLimits = useUploadLimits();
  const canUpload = Boolean(allLimits);
  // Reels need a picture: the Reels page takes video files only, and the
  // server keeps them for a while so reels can be cut.
  const uploadLimits = reels ? videoOnly(allLimits) : allLimits;
  const uploader = useVideoUpload(uploadLimits, reels ? "reels" : "analyze");
  // The one picked file, from the bar's upload button or the outage screen.
  const [file, setFile] = useState(null);
  const [rights, setRights] = useState(false);
  // A file picked on the other page is dropped (unless it is already uploading).
  const [fileFor, setFileFor] = useState(mode);
  if (fileFor !== mode && !uploader.busy) {
    setFileFor(mode);
    setFile(null);
    setRights(false);
    uploader.setError(null);
  }

  const pickFile = (next) => {
    setFile(next);
    setRights(false);
    uploader.setError(checkFile(next, uploadLimits));
  };
  const removeFile = () => { setFile(null); uploader.setError(null); };

  const startUpload = async () => {
    if (!file || checkFile(file, uploadLimits)) return;
    if (!rights) { uploader.setError(UPLOAD_MESSAGES.rights); return; }
    if (!requireSignIn()) return;
    const video = await uploader.upload(file);
    if (video) {
      // Analysis has started: the bar goes back to the link field.
      setFile(null);
      setRights(false);
      refreshPrevious();
      onAnalyzed(video);
    }
  };

  useEffect(() => {
    if (warmupStarted.current) return;
    warmupStarted.current = true;

    // Fire-and-forget: a failed warm-up must never affect rendering or the
    // user's later analysis request.
    void warmUpVideoAnalysis().catch(() => {});
  }, []);

  const handleAnalyze = async (url) => {
    try {
      const video = await submitVideo(url);
      onAnalyzed(video);
    } catch {
      // error already set in hook, UI dikha dega
    }
  };

  return (
    <section className={`hero tool-hero${compact ? " tool-hero--compact" : ""}`}>
      <span className="badge">{reels ? "YOUR REEL STUDIO" : "YOUR VIDEO, EXPLAINED"}</span>
      <h1>{reels ? "Long video. Reel-worthy moments." : "Get to the heart of your video."}</h1>
      <p className="sub">{reels ? (canUpload ? "Paste a YouTube link or upload your own video, prepare it, then choose a suggested moment to create a captioned vertical reel."
        : "Paste a YouTube link, prepare your video, then choose a suggested moment to create a captioned vertical reel.") : canUpload ? "Paste a YouTube link or upload your own video or audio file for a summary and answers with timestamps. Explore the key points and ask your follow-up questions." : "Paste a YouTube link for a summary and answers with timestamps. Explore the key points and ask your follow-up questions."}</p>
      {youtubeUnavailable ? <YouTubeUnavailable onDismiss={dismissUnavailable} active={active}
        uploadLimits={canUpload ? uploadLimits : null}
        onFilePicked={(picked) => { pickFile(picked); dismissUnavailable(); }} /> :
        <InputBox mode={mode} onAnalyze={handleAnalyze} loading={loading} restoring={restoring} error={error} onClearError={clearError}
          upload={canUpload ? {
            limits: uploadLimits, file, busy: uploader.busy, phase: uploader.phase, progress: uploader.progress,
            invalid: Boolean(file && checkFile(file, uploadLimits)),
            onPick: pickFile, onRemove: removeFile, onCancel: uploader.cancel, onStart: startUpload,
          } : null}>
          {canUpload && <UploadNotice file={file} rights={rights} busy={uploader.busy} error={uploader.error}
            onRights={(checked) => { setRights(checked); uploader.setError(null); }} />}
        </InputBox>}
      {hasPreviousVideo && !loading && !uploader.busy && !youtubeUnavailable && (
        <button className="resume-analysis" type="button" onClick={async () => {
          const recovered = await restoreVideo();
          if (recovered) onAnalyzed(recovered);
        }}>{reels ? "Use previous video for reels" : "Resume previous analysis"}</button>
      )}
      <p className="hint">AI answers may be inaccurate. Verify important details against the video.
        Only submit content you have permission to process.</p>
    </section>
  );
}
