import { useEffect, useRef, useState } from "react";
import VideoPlayer from "../components/workspace/VideoPlayer";
import ChatPanel from "../components/workspace/ChatPanel";
import ShortSuggestions from "../components/workspace/ShortSuggestions";
import TitleHashtags from "../components/workspace/TitleHashtags";
import SiteLink from "../components/common/SiteLink";
import { getVideos } from "../api/videoApi";
import { refreshCredits } from "../hooks/useCredits";
import { revealWhenIdle } from "../utils/reveal";
import { analysisFailure } from "../utils/videoInput";
import { isReelsOnly, uploadKeptForReels } from "../utils/videoStorage";

// Why the Reels page cannot cut reels from this uploaded file, or null.
function uploadReelBlock(video) {
  if (video?.source_type !== "upload") return null;
  if (!isReelsOnly(video)) return {
    title: "Upload the video here to make reels",
    text: "Files uploaded in Analyze are deleted once the analysis finishes, so reels can't be cut from them. Upload the video again above to make reels.",
  };
  if (video.status === "completed" && video.has_video === false) return {
    title: "This file has no picture",
    text: "Reels need a video with a picture. Upload a video file to make reels.",
  };
  return null;
}

export default function WorkspacePage({ video, active = true, onSignIn, signedIn = false, mode = "analyze" }) {
  const reels = mode === "reels";
  const [hasOpenedReels, setHasOpenedReels] = useState(reels);
  const [hasOpenedAnalysis, setHasOpenedAnalysis] = useState(!reels);
  if (reels && !hasOpenedReels) setHasOpenedReels(true);
  if (!reels && !hasOpenedAnalysis) setHasOpenedAnalysis(true);
  const playerRef = useRef(null);
  const resultRef = useRef(null);
  const workspaceRef = useRef(null);
  const revealed = useRef(false);
  const [previousVideo, setPreviousVideo] = useState(video);
  const [currentVideo, setCurrentVideo] = useState(video);

  // Reset only for a newly supplied analysis, not when the reading page changes.
  if (video !== previousVideo) {
    setPreviousVideo(video);
    setCurrentVideo(video);
  }

  useEffect(() => {
    if (!active || currentVideo?.status !== "processing") return undefined;
    const timer = setInterval(async () => {
      try {
        const { data } = await getVideos(currentVideo.id);
        if (data?.[0]) setCurrentVideo(data[0]);
        // Finishing settles or refunds the video's credits.
        if (data?.[0] && data[0].status !== "processing") void refreshCredits();
      } catch { /* The next poll can recover a transient network error. */ }
    }, 3000);
    return () => clearInterval(timer);
  }, [active, currentVideo?.id, currentVideo?.status]);

  useEffect(() => {
    if (!active) playerRef.current?.pause();
  }, [active]);

  useEffect(() => { playerRef.current?.pause(); }, [mode]);

  // Take the visitor to the result once, when the analysis is ready.
  const status = currentVideo?.status;
  useEffect(() => {
    if (!active || status !== "completed" || revealed.current) return undefined;
    return revealWhenIdle(() => { revealed.current = true; return resultRef.current; }, { block: "start" });
  }, [active, status]);

  const failure = currentVideo?.status === "failed" ? analysisFailure(currentVideo.processing_stage, signedIn) : null;
  const reelBlock = uploadReelBlock(currentVideo);

  const handleSeek = (seconds) => {
    playerRef.current?.seekTo(seconds);
  };
  // On a phone the player is above the chat: a time tapped in an answer brings it
  // back into view. Reel previews and trimming never move the page.
  const handleChatSeek = (seconds) => {
    handleSeek(seconds);
    const box = workspaceRef.current?.querySelector(".video-box");
    if (!box) return;
    const { top, bottom } = box.getBoundingClientRect();
    const navbar = document.querySelector(".site-navbar")?.getBoundingClientRect().bottom || 0;
    if (top >= navbar && bottom <= window.innerHeight) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
  };

  return (
    <section className="preview">
      <div className="workspace-tagline workspace-tagline-left" aria-hidden="true" hidden={reels}>
        Video, transcript<br />and AI — all in<br />one place.
      </div>
      <div className="workspace-tagline workspace-tagline-top-right" aria-hidden="true" hidden={reels}>
        ...to answers<br />in seconds.
        <svg className="tagline-arrow" viewBox="0 0 60 50" fill="none">
          <path d="M5 5 Q 30 10, 40 40" stroke="#ff6b35" strokeWidth="2" strokeLinecap="round"/>
          <path d="M32 34 L40 40 L34 28" stroke="#ff6b35" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </div>
      <div className="workspace-tagline workspace-tagline-bottom-right" aria-hidden="true" hidden={reels}>
        Actual answers.<br />Not just summaries.
        <svg className="tagline-arrow" viewBox="0 0 60 50" fill="none">
          <path d="M5 5 Q 30 10, 40 40" stroke="#ff6b35" strokeWidth="2" strokeLinecap="round"/>
          <path d="M32 34 L40 40 L34 28" stroke="#ff6b35" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </div>
      <div className="preview-card">
        <div className="window-dots">
          <span className="dot red"></span>
          <span className="dot yellow"></span>
          <span className="dot green"></span>
        </div>
        <div className="workspace" ref={workspaceRef}>
          <VideoPlayer
            ref={playerRef}
            title={currentVideo?.title}
            duration={currentVideo?.duration}
            status={currentVideo?.status}
            youtubeUrl={currentVideo?.youtube_url}
            videoId={currentVideo?.id}
            sourceType={currentVideo?.source_type}
          />
          <div className="workspace-side workspace-result" ref={resultRef}>
            {hasOpenedAnalysis && <div hidden={reels} inert={reels}>
              {currentVideo?.status === "completed" && <section className="workspace-summary" aria-labelledby="summary-heading">
                <h2 id="summary-heading">Video summary</h2>
                <p>{currentVideo.summary || "No summary is available for this video. You can still ask questions below."}</p>
                <TitleHashtags videoId={currentVideo.id} subject="this video" />
              </section>}
              <ChatPanel videoId={currentVideo?.id} videoTitle={currentVideo?.title} youtubeUrl={currentVideo?.youtube_url} onSeek={handleChatSeek} ready={currentVideo?.status === "completed"} progress={currentVideo} active={active && !reels} onSignIn={onSignIn} signedIn={signedIn} />
            </div>}
            {hasOpenedReels && <div hidden={!reels} inert={!reels}>
              {reelBlock ? <div className="reel-preparation" role="status">
                  <h2>{reelBlock.title}</h2>
                  <p>{reelBlock.text}</p>
                </div> :
                currentVideo?.status === "completed" ? <>
                  {currentVideo.source_type === "upload" && !uploadKeptForReels(currentVideo) && <p className="reel-upload-expired" role="status">
                    Your uploaded video was kept for 24 hours and has been removed. Reels you already made can still be downloaded; upload the video again to make new ones.</p>}
                  <ShortSuggestions key={currentVideo.id} videoId={currentVideo.id} youtubeUrl={currentVideo.youtube_url} onSeek={handleSeek} active={active && reels}
                    videoDuration={currentVideo.duration} getPlayerTime={() => playerRef.current?.getCurrentTime()} onPausePlayer={() => playerRef.current?.pause()} />
                </> :
                <div className="reel-preparation" role="status">
                  <h2>{currentVideo?.status === "failed" ? "Couldn't prepare this video" : "Preparing your video"}</h2>
                  <p>{failure ? failure.text : "We're processing the video's audio to find moments for your reel. Clip suggestions will unlock here when it's ready."}</p>
                  {failure?.pricing && <SiteLink className="duration-sign-in" href="/pricing">See pricing</SiteLink>}
                  {failure && !signedIn && <button type="button" className="duration-sign-in" onClick={onSignIn}>Sign in</button>}
                </div>}
            </div>}
          </div>
        </div>
      </div>
    </section>
  );
}
