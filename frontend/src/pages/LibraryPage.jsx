import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import SiteLink from "../components/common/SiteLink";
import { getLibraryPage } from "../api/libraryApi";
import { getShortDownload } from "../api/videoApi";
import { refreshCredits } from "../hooks/useCredits";
import { usePdfLimits } from "../hooks/usePdfLimits";
import { usePlans } from "../hooks/usePlans";
import { formatTime } from "../utils/formatTime";
import { isShortPending } from "../utils/shorts";
import { analysisFailure } from "../utils/videoInput";
import {
  allReels, expiryWarning, filterItems, formatWhen, isItemPending, isProfileMissing, libraryError, liveItems, mergePage,
  refreshOffsets, reelDownloadError, retentionText, videoActions, videoTitle,
} from "../utils/library";
import "./LibraryPage.css";

const POLL_MS = 15000;
const CLOCK_MS = 30000;
// A new account's profile is saved just after sign-in; until then the API knows no such user.
const PROFILE_RETRY_MS = 2000;
const PROFILE_TRIES = 4;
const REELS_SHOWN = 3;

const ICONS = {
  film: "M4 5h16v14H4zM8 5v14M16 5v14M4 9.5h4M4 14.5h4M16 9.5h4M16 14.5h4",
  audio: "M9 18V5l11-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zM20 16a3 3 0 11-6 0 3 3 0 016 0z",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4",
  download: "M12 4v11m0 0l-4-4m4 4l4-4M5 20h14",
};
const Icon = ({ name, size = 18 }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>;

const subscribeVisibility = (listener) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const useTabVisible = () => useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => true);

// The loaded part of the library. App remounts the page for each account, so
// nothing here outlives a sign-out; an unmounted page's requests are aborted.
function useLibrary(live) {
  const [items, setItems] = useState(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState({ loading: false, error: "" });
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef([]);
  const moreRequest = useRef(null);

  const add = (page) => {
    const wasPending = latest.current.some(isItemPending);
    latest.current = mergePage(latest.current, page);
    setItems(latest.current);
    // An empty page means the end, whatever the count said.
    setTotal(page.items.length ? page.total : latest.current.length);
    setNow(Date.now());
    // Finished work settles its credits, or returns them.
    if (wasPending && !latest.current.some(isItemPending)) void refreshCredits();
  };

  // Reads the list on every return to the page, then again while something is being prepared.
  useEffect(() => {
    if (!live) return undefined;
    const controller = new AbortController();
    let timer;
    let tries = 0;
    const read = async () => {
      let delay = POLL_MS;
      try {
        for (const offset of refreshOffsets(liveItems(latest.current))) {
          const page = await getLibraryPage(offset, controller.signal);
          if (controller.signal.aborted) return;
          add(page);
        }
        setError("");
      } catch (err) {
        if (controller.signal.aborted) return;
        if (isProfileMissing(err) && ++tries < PROFILE_TRIES) delay = PROFILE_RETRY_MS;
        else { setError(libraryError(err)); tries = PROFILE_TRIES; }
      }
      const retry = delay === PROFILE_RETRY_MS;
      if (retry || latest.current.some(isItemPending)) timer = window.setTimeout(read, delay);
    };
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [live, attempt]);

  useEffect(() => () => moreRequest.current?.abort(), []);

  // Expiry warnings count down, and expired items go, without a request.
  useEffect(() => {
    if (!live) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [live]);

  const loadMore = async () => {
    if (moreRequest.current) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    setMore({ loading: true, error: "" });
    let message = "";
    try {
      // The server leaves expired items out too, so the live count is its offset.
      const page = await getLibraryPage(liveItems(latest.current).length, controller.signal);
      if (controller.signal.aborted) return;
      add(page);
      // The end is reached but some are missing: they were added at the top since the first page was read.
      const missed = page.offset + page.items.length >= page.total && latest.current.length < page.total;
      if (missed || page.items.some(isItemPending)) setAttempt((value) => value + 1);
    } catch (err) {
      if (controller.signal.aborted) return;
      message = libraryError(err);
    }
    moreRequest.current = null;
    setMore({ loading: false, error: message });
  };

  return {
    items: items && liveItems(items, now), hasMore: !!items && items.length < total, now, error, more, loadMore,
    retry: () => { setError(""); setAttempt((value) => value + 1); },
  };
}

function Thumb({ video }) {
  const [broken, setBroken] = useState(false);
  const source = /^[\w-]{11}$/.test(video.youtube_id || "") ? `https://i.ytimg.com/vi/${video.youtube_id}/mqdefault.jpg` : "";
  return (
    <span className="lib-thumb">
      {source && !broken ? <img src={source} alt="" width="320" height="180" loading="lazy" onError={() => setBroken(true)} />
        : <Icon name={video.source_type === "upload" && video.has_video === false ? "audio" : "film"} size={30} />}
      {video.duration > 0 && <span className="lib-length"><span className="sr-only">Length </span>{formatTime(video.duration)}</span>}
    </span>
  );
}

function Expiry({ iso, now }) {
  const warning = expiryWarning(iso, now);
  return <p className="lib-hint lib-expiry"><span>Available until {formatWhen(iso)}</span>{warning && <span className="lib-soon">{warning}</span>}</p>;
}

const REEL_STATUS = {
  queued: ["busy", "Waiting to start"], rendering: ["busy", "Creating"], completed: ["done", "Ready"], failed: ["failed", "Failed"],
};

function ReelRow({ reel, now, title }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const range = `${formatTime(reel.start_time)} – ${formatTime(reel.end_time)}`;
  const [tone, label] = REEL_STATUS[reel.status] || ["failed", "Unavailable"];

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      // Signed links last minutes, so each click asks for a new one.
      const { data } = await getShortDownload(reel.video_id, reel.id, true);
      // Signed out (or the reel expired) while waiting: don't hand out the file.
      if (!alive.current) return;
      const link = document.createElement("a");
      link.href = data.url;
      link.rel = "noopener";
      link.download = "vidora-short.mp4";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      if (alive.current) setError(reelDownloadError(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <li className="lib-reel">
      <div className="lib-reel-body">
        {title && <p className="lib-reel-title">{title}</p>}
        <p className="lib-reel-range">{range} <span>· {reel.end_time - reel.start_time}s</span>
          <span className={`lib-status lib-status--${tone}`}>{label}</span></p>
        {reel.status === "failed" ? <p className="lib-hint">This reel couldn&apos;t be made. Its credits are returned to you.</p>
          : <Expiry iso={reel.expires_at} now={now} />}
        {error && <p className="lib-error" role="alert">{error}</p>}
      </div>
      {reel.status === "completed" && (
        <button type="button" className="lib-btn" onClick={download} disabled={busy}
          aria-label={busy ? undefined : `Download reel ${range}${title ? ` from ${title}` : ""}`}>
          <Icon name="download" size={16} />{busy ? "Preparing…" : "Download"}
        </button>
      )}
    </li>
  );
}

const VIDEO_STATUS = { processing: ["busy", "Processing"], completed: ["done", "Ready"], failed: ["failed", "Failed"] };

function VideoCard({ item: { video, reels }, now, showReels, onOpen }) {
  const uid = useId();
  const [allShown, setAllShown] = useState(false);
  const title = videoTitle(video);
  const [tone, label] = VIDEO_STATUS[video.status] || VIDEO_STATUS.processing;
  const failure = video.status === "failed" ? analysisFailure(video.processing_stage, true) : null;
  const actions = videoActions(video, now);
  const summary = video.status === "completed" ? video.summary?.replace(/\s+/g, " ").trim().slice(0, 400) : "";
  const made = reels?.filter((reel) => reel.status !== "failed").length;
  const shown = allShown ? reels : reels?.slice(0, REELS_SHOWN);
  return (
    <li className="lib-card">
      <article aria-labelledby={`${uid}-title`}>
        <Thumb key={video.youtube_id} video={video} />
        <div className="lib-head">
          <h2 id={`${uid}-title`}>{title}</h2>
          <p className="lib-meta">
            <span className={`lib-status lib-status--${tone}`}>{label}</span>
            <span>Added {formatWhen(video.created_at)}</span>
            {made > 0 && <span>{made} reel{made === 1 ? "" : "s"}</span>}
          </p>
        </div>
        <div className="lib-body">
          {failure && <p className="lib-failure">{failure.text}{failure.pricing && <> <SiteLink href="/pricing">See pricing</SiteLink></>}</p>}
          {summary && <p className="lib-summary">{summary}</p>}
          <Expiry iso={video.expires_at} now={now} />
          {(actions.analyze || actions.reels) && <div className="lib-actions">
            {actions.analyze && <button type="button" className="lib-btn lib-btn--solid" onClick={() => onOpen(video, "analyze")}
              aria-describedby={`${uid}-title`}>Open in Analyze</button>}
            {actions.reels && <button type="button" className={`lib-btn${actions.analyze ? "" : " lib-btn--solid"}`}
              onClick={() => onOpen(video, "reels")} aria-describedby={`${uid}-title`}>Make reels</button>}
          </div>}
          {actions.note && <p className="lib-hint">{actions.note}</p>}
          {showReels && shown?.length > 0 && <>
            <h3>Reels</h3>
            <ul className="lib-reels">{shown.map((reel) => <ReelRow key={reel.id} reel={reel} now={now} />)}</ul>
            {reels.length > REELS_SHOWN && <button type="button" className="lib-link" aria-expanded={allShown}
              onClick={() => setAllShown((value) => !value)}>{allShown ? "Show fewer reels" : "Show all reels"}</button>}
          </>}
        </div>
      </article>
    </li>
  );
}

const Skeleton = () => (
  <div role="status">
    <span className="sr-only">Loading your library…</span>
    <ul className="lib-list" aria-hidden="true">
      {[0, 1, 2].map((key) => <li key={key} className="lib-card lib-card--loading">
        <div><span className="lib-thumb" /><span className="lib-head"><i /><i /></span><span className="lib-body"><i /><i /></span></div>
      </li>)}
    </ul>
  </div>
);

const VIEWS = [["all", "All"], ["videos", "Videos"], ["reels", "Reels"]];

function Library({ library, onOpen }) {
  const uid = useId();
  const [view, setView] = useState("all");
  const [query, setQuery] = useState("");
  const { items, hasMore, now, more, loadMore } = library;
  // An older backend doesn't say which reels exist, so there is nothing to filter by.
  const knowsReels = items.some((item) => item.reels);
  const current = knowsReels ? view : "all";
  const found = filterItems(items, query);
  const reels = current === "reels" ? allReels(found) : [];
  const count = current === "reels" ? reels.length : found.length;
  const searching = !!query.trim();

  if (!items.length && !hasMore) return (
    <div className="lib-panel">
      <h2>Nothing here yet</h2>
      <p>Videos you analyze and reels you make show up here until they are removed.</p>
      <div className="lib-actions">
        <SiteLink className="public-action" href="/analyze">Analyze a video</SiteLink>
        <SiteLink className="lib-btn" href="/reels">Create a reel</SiteLink>
      </div>
    </div>
  );

  return <>
    <div className="lib-tools">
      {knowsReels && <div className="lib-views" role="group" aria-label="Show">
        {VIEWS.map(([value, label]) => <button key={value} type="button" aria-pressed={current === value}
          onClick={() => setView(value)}>{label}</button>)}
      </div>}
      <div className="lib-search">
        <Icon name="search" />
        <label className="sr-only" htmlFor={`${uid}-search`}>Search by title</label>
        <input id={`${uid}-search`} type="search" autoComplete="off" placeholder="Search by title" value={query}
          onChange={(event) => setQuery(event.target.value)} />
      </div>
    </div>
    <p className="sr-only" role="status">{searching ? `${count} found` : ""}</p>
    {count === 0 ? <p className="lib-none">{searching ? "No titles match your search" : current === "reels" ? "No reels" : "Nothing"}
      {hasMore ? " in the videos loaded so far." : searching ? "." : " yet."}
      {!searching && !hasMore && current === "reels" && " Pick a video and choose Make reels."}</p>
      : current === "reels" ? <ul className="lib-reels lib-reels--all">{reels.map(({ reel, video }) =>
        <ReelRow key={reel.id} reel={reel} now={now} title={videoTitle(video)} />)}</ul>
      : <ul className="lib-list">{found.map((item) => <VideoCard key={item.video.id} item={item} now={now}
        showReels={current === "all"} onOpen={onOpen} />)}</ul>}
    {more.error && <p className="lib-error" role="alert">{more.error}</p>}
    {hasMore && <button type="button" className="lib-btn lib-more" onClick={loadMore} disabled={more.loading}>
      {more.loading ? "Loading…" : "Load more"}</button>}
  </>;
}

// Focus is lost when this page replaces its loading placeholder, or the Log out button goes.
const takeLostFocus = (heading) => {
  if (document.activeElement === document.body && heading?.getClientRects().length) heading.focus({ preventScroll: true });
};

// `ready`: Firebase has said whether someone is signed in. `active`: the page is open, not kept hidden.
export default function LibraryPage({ signedIn = false, ready = false, active = true, onSignIn, onOpen }) {
  const plans = usePlans();
  const pdfChat = usePdfLimits()?.enabled;
  const visible = useTabVisible();
  const library = useLibrary(signedIn && active && visible);
  const anyPending = library.items?.some(({ video, reels }) => video.status === "processing" || reels?.some(isShortPending));

  return (
    <article className="public-page library-page">
      <header className="public-header">
        <p className="public-eyebrow">Your account</p>
        <h1 tabIndex={-1} ref={takeLostFocus}>My Library</h1>
        <p className="public-intro">Your analyzed videos and the reels you made from them.</p>
        <p className="lib-retention">{retentionText(plans)} Download the reels you want to keep.</p>
      </header>
      <section className="lib-pdf" aria-labelledby="lib-pdf-title">
        <div>
          <h2 id="lib-pdf-title">PDF tools</h2>
          <p>{pdfChat ? "Edit a PDF in your browser, or ask questions about it." : "Change text, sign, highlight or merge a PDF in your browser."}</p>
        </div>
        <div className="lib-actions">
          <SiteLink className="lib-btn lib-btn--solid" href="/pdf-editor">Edit PDF</SiteLink>
          {pdfChat && <SiteLink className="lib-btn" href="/pdf-chat">Chat with PDF</SiteLink>}
        </div>
      </section>
      {ready && !signedIn ? (
        <div className="lib-panel">
          <h2>Sign in to see your library</h2>
          <p>Your videos and reels are saved to your account.</p>
          <button type="button" className="public-action" onClick={onSignIn}>Sign in</button>
        </div>
      ) : library.items ? <>
        {anyPending && <p className="lib-hint lib-updating" role="status">Still being prepared: this page updates by itself.</p>}
        <Library library={library} onOpen={onOpen} />
      </> : library.error ? (
        <div className="lib-panel">
          <p className="lib-error" role="alert">{library.error}</p>
          <button type="button" className="public-action" onClick={library.retry}>Retry</button>
        </div>
      ) : <Skeleton />}
    </article>
  );
}
