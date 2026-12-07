import { useEffect, useRef, useState } from "react";
import { analyzeVideo, getVideos } from "../api/videoApi";
import { isYouTubeVideoUrl, YOUTUBE_LINK_MESSAGE, creditProblem, friendlyApiError, isYouTubeSessionUnavailable } from "../utils/videoInput";
import { refreshCredits } from "./useCredits";
import { previousVideoKey, REELS_VIDEO_ID_STORAGE_KEY, VIDEO_ID_STORAGE_KEY } from "../utils/videoStorage";

const PENDING_KEY = "vidora_pending_analysis";

// mode: the page ("analyze" or "reels"); it picks which previous video to offer.
export function useVideoAnalyze(mode = "analyze") {
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // Read after mount: the page is prerendered, where localStorage does not exist.
  const [hasPreviousVideo, setHasPreviousVideo] = useState(false);
  const refreshPrevious = () => setHasPreviousVideo(Boolean(previousVideoKey(mode)));
  // eslint-disable-next-line react-hooks/set-state-in-effect -- browser storage is read once hydration is done, and again per page
  useEffect(() => { setHasPreviousVideo(Boolean(previousVideoKey(mode))); }, [mode]);
  const [youtubeUnavailable, setYoutubeUnavailable] = useState(false);
  const [error, setError] = useState(null);
  const [video, setVideo] = useState(null);
  const submitting = useRef(false);

  const submitVideo = async (youtubeUrl) => {
    if (!isYouTubeVideoUrl(youtubeUrl)) {
      setError(YOUTUBE_LINK_MESSAGE);
      throw new Error(YOUTUBE_LINK_MESSAGE);
    }
    youtubeUrl = youtubeUrl.trim();
    if (submitting.current) throw new Error("Analysis is already running.");
    submitting.current = true;
    setLoading(true);
    setError(null);
    try {
      let pending;
      try { pending = JSON.parse(localStorage.getItem(PENDING_KEY)); } catch { /* discard corrupt metadata */ }
      if (!pending || pending.url !== youtubeUrl || !pending.id) {
        pending = { id: crypto.randomUUID(), url: youtubeUrl };
        localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
      }
      localStorage.setItem(VIDEO_ID_STORAGE_KEY, pending.id);
      // A link is now the Reels page's latest video too, not an earlier upload.
      if (mode === "reels") localStorage.removeItem(REELS_VIDEO_ID_STORAGE_KEY);
      const { data } = await analyzeVideo({ youtube_url: youtubeUrl }, pending.id);
      setVideo(data);
      // A reused analysis is charged immediately.
      void refreshCredits();
      return data;
    } catch (err) {
      if (creditProblem(err)) void refreshCredits();
      const detail = err?.response?.data?.detail;
      if (isYouTubeSessionUnavailable(err)) {
        setYoutubeUnavailable(true);
        localStorage.removeItem(PENDING_KEY);
        localStorage.removeItem(VIDEO_ID_STORAGE_KEY);
      }
      // A failed idempotent job cannot be resumed. Remove only its local key so
      // the user's next explicit click creates a new job. Do not auto-retry:
      // retrying could create unexpected paid AI work.
      if (err?.response?.status === 409 && detail === "This submission previously failed. You can submit it again.") {
        localStorage.removeItem(PENDING_KEY);
        localStorage.removeItem(VIDEO_ID_STORAGE_KEY);
        setError("Previous analysis failed. Please click Analyze Video again to start a new attempt.");
      } else {
        setError(friendlyApiError(err));
      }
      throw err;
    } finally {
      submitting.current = false;
      refreshPrevious();
      setLoading(false);
    }
  };

  // Restore is one read on demand, never a recurring status poll.
  const restoreVideo = async () => {
    const key = previousVideoKey(mode);
    const id = key && localStorage.getItem(key);
    if (!id) return null;
    setRestoring(true);
    setLoading(true);
    setError(null);
    try {
      const { data } = await getVideos(id);
      const restored = data?.[0];
      if (restored?.status === "processing") {
        setError("Analysis is still running. You can check again later.");
        return null;
      }
      if (restored?.status !== "completed") {
        setError("Previous analysis failed or expired. You can submit it again.");
        localStorage.removeItem(PENDING_KEY);
        localStorage.removeItem(key);
        return null;
      }
      setVideo(restored);
      localStorage.removeItem(PENDING_KEY);
      return restored;
    } catch (err) {
      if ([404, 410].includes(err?.response?.status)) {
        localStorage.removeItem(key);
      }
      setError(friendlyApiError(err, "restore"));
      return null;
    } finally {
      refreshPrevious();
      setRestoring(false);
      setLoading(false);
    }
  };

  return { youtubeUnavailable, dismissUnavailable: () => { setYoutubeUnavailable(false); setError(null); }, submitVideo, restoreVideo, refreshPrevious, video, loading, restoring, hasPreviousVideo, error, clearError: () => setError(null) };
}
