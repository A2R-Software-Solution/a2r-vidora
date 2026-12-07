import { useEffect, useRef, useState } from "react";
import { cancelUpload, getUploadLimits, startUpload, submitUpload } from "../api/uploadApi";
import { creditProblem, friendlyApiError } from "../utils/videoInput";
import { checkFile, fileKind, readMediaDuration, uploadMessage, uploadResumable } from "../utils/videoUpload";
import { setLocalMedia } from "../utils/localMedia";
import { refreshCredits } from "./useCredits";
import { REELS_VIDEO_ID_STORAGE_KEY, VIDEO_ID_STORAGE_KEY } from "../utils/videoStorage";

let limitsRequest;
function loadLimits() {
  // One request per page load; a failure hides the upload option.
  limitsRequest ??= getUploadLimits().then(({ data }) => data).catch(() => {
    limitsRequest = undefined;
    return null;
  });
  return limitsRequest;
}

export function useUploadLimits() {
  const [limits, setLimits] = useState(null);
  useEffect(() => {
    let live = true;
    loadLimits().then((data) => { if (live) setLimits(data?.enabled ? data : null); });
    return () => { live = false; };
  }, []);
  return limits;
}

// phase: idle | checking | uploading | starting
// purpose: "reels" on the Reels page (video only; the server keeps the file
// for a while to cut reels), otherwise "analyze".
export function useVideoUpload(limits, purpose = "analyze") {
  const [phase, setPhase] = useState("idle");
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState(null);
  const controller = useRef(null);
  const uploadId = useRef(null);

  // Leaving the page stops an upload in flight.
  useEffect(() => () => controller.current?.abort(), []);

  const upload = async (file) => {
    if (controller.current) return null;
    const problem = checkFile(file, limits);
    if (problem) { setError(problem); return null; }
    const abort = new AbortController();
    controller.current = abort;
    setError(null);
    setPhase("checking");
    setProgress({ loaded: 0, total: file.size });
    try {
      const kind = fileKind(file.name, limits);
      const duration = await readMediaDuration(file, kind);
      if (abort.signal.aborted) return null;
      const { data: started } = await startUpload({
        filename: file.name, size_bytes: file.size, rights_confirmed: true, purpose,
        ...(duration ? { duration_seconds: duration } : {}),
      });
      uploadId.current = started.upload_id;
      setPhase("uploading");
      await uploadResumable(started.upload_url, file, {
        signal: abort.signal,
        onProgress: (loaded, total) => setProgress({ loaded, total }),
      });
      setPhase("starting");
      const { data: video } = await submitUpload(started.upload_id);
      uploadId.current = null;
      setLocalMedia(video.id, file, kind);
      // Same keys as useVideoAnalyze: a Reels upload is offered on the Reels page only.
      localStorage.setItem(purpose === "reels" ? REELS_VIDEO_ID_STORAGE_KEY : VIDEO_ID_STORAGE_KEY, video.id);
      void refreshCredits();
      return video;
    } catch (err) {
      if (err?.name === "AbortError" || abort.signal.aborted) return null;
      if (creditProblem(err)) void refreshCredits();
      setError(uploadMessage(err, (e) => friendlyApiError(e, "upload")));
      return null;
    } finally {
      // An upload that never reached submit frees its slot and its file.
      if (uploadId.current) void cancelUpload(uploadId.current).catch(() => {});
      uploadId.current = null;
      controller.current = null;
      setPhase("idle");
    }
  };

  const cancel = () => controller.current?.abort();

  return { upload, cancel, phase, progress, error, setError, busy: phase !== "idle" };
}
