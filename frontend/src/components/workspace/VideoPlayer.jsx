import { forwardRef, useEffect, useRef, useState } from "react";
import { extractYouTubeId } from "../../utils/youtube";
import { formatTime } from "../../utils/formatTime";
import { config } from "../../config";
import { getLocalMedia, setLocalMedia, subscribeLocalMedia } from "../../utils/localMedia";

// An uploaded file plays from the user's device: the server keeps no copy.
function useLocalMedia(videoId) {
  const [local, setLocal] = useState(() => getLocalMedia(videoId));
  // The workspace is keyed by video, so videoId never changes for one player.
  useEffect(() => {
    return subscribeLocalMedia((changed) => { if (changed === videoId) setLocal(getLocalMedia(videoId)); });
  }, [videoId]);
  return local;
}

const VideoPlayer = forwardRef(function VideoPlayer(
  { title, duration, status, youtubeUrl, videoId: analysisId, sourceType = "youtube" },
  ref
) {
  const playerRef = useRef(null);
  const mediaRef = useRef(null);
  const upload = sourceType === "upload";
  const videoId = upload ? null : extractYouTubeId(youtubeUrl);
  const local = useLocalMedia(upload ? analysisId : null);

  useEffect(() => {
    if (!videoId) return;

    function createPlayer() {
      playerRef.current = new window.YT.Player(`yt-player-${videoId}`, {
        videoId,
        playerVars: { rel: 0 },
      });
    }

    if (window.YT && window.YT.Player) {
      createPlayer();
    } else {
      const tag = document.createElement("script");
      tag.src = config.youtubePlayerScriptUrl;
      document.body.appendChild(tag);
      window.onYouTubeIframeAPIReady = createPlayer;
    }
  }, [videoId]);

  useEffect(() => {
    if (ref) {
      ref.current = {
        pause: () => {
          mediaRef.current?.pause();
          playerRef.current?.pauseVideo?.();
        },
        // Seconds; null while there is no player to ask.
        getCurrentTime: () => mediaRef.current?.currentTime ?? playerRef.current?.getCurrentTime?.() ?? null,
        seekTo: (seconds) => {
          if (mediaRef.current) {
            mediaRef.current.currentTime = seconds;
            void mediaRef.current.play().catch(() => {});
            return;
          }
          playerRef.current?.seekTo(seconds, true);
          playerRef.current?.playVideo();
        },
      };
    }
  }, [ref]);

  let box;
  if (upload && local) {
    box = local.kind === "audio" ? (
      <div className="local-audio">
        <span className="play" aria-hidden="true">♫</span>
        <audio ref={mediaRef} src={local.url} controls preload="metadata" aria-label={title || "Uploaded audio"} />
      </div>
    ) : (
      <video ref={mediaRef} className="local-video" src={local.url} controls preload="metadata"
        aria-label={title || "Uploaded video"} />
    );
  } else if (upload) {
    box = (
      <div className="local-pick">
        <span className="play" aria-hidden="true">▶</span>
        <p>Your file stays on your device. Choose it again to play it here.</p>
        <label className="upload-secondary">
          <input type="file" hidden accept="video/*,audio/*"
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) setLocalMedia(analysisId, file); }} />
          Choose the file to play
        </label>
      </div>
    );
  } else if (videoId) {
    box = <div id={`yt-player-${videoId}`} style={{ width: "100%", height: "100%" }} />;
  } else {
    box = <div className="play">▶</div>;
  }

  return (
    <div className="video">
      <div className="video-box">{box}</div>
      <div className="video-title">{title || "Untitled video"}</div>
      <div className="video-meta">
        {upload ? "Uploaded file · " : ""}{duration ? `${Number(duration) ? formatTime(duration) : duration} · ` : ""}{status || "Analyzed"}
      </div>
    </div>
  );
});

export default VideoPlayer;
