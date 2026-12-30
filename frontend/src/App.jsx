import { lazy, Suspense, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "./firebase";
import Navbar from "./components/layout/Navbar";
import Footer from "./components/layout/Footer";
import LandingPage from "./pages/LandingPage";
import { reelsMeta, analyzeMeta, libraryMeta, pdfChatMeta, pdfEditorMeta } from "./content/toolMeta";
import ProductHome from "./pages/ProductHome";
import HowItWorksSection from "./components/landing/HowItWorksSection";
import PublicPage from "./pages/PublicPage";
import PricingPage from "./pages/PricingPage";
import SongMergerPage from "./pages/SongMergerPage";
import DownloaderPage from "./pages/DownloaderPage";
import PdfEditorPage from "./pages/PdfEditorPage";
import { pricingMeta } from "./utils/pricing";
import { songMergerMeta } from "./utils/audioMerge";
import { downloaderMeta } from "./utils/mediaDownload";
import { refreshCredits } from "./hooks/useCredits";
import { loadPdfLimits } from "./hooks/usePdfLimits";
import { setSignInOpener } from "./utils/authGate";
import { loadPlans } from "./hooks/usePlans";
import { publicPages } from "./content/publicPages";
import { homeMeta } from "./content/siteDetails";
import { getCurrentPath, getServerPath, navigateTo, subscribeToNavigation } from "./utils/siteNavigation";
import SpotlightGlow from "./components/common/SpotlightGlow";
import SiteThemeLayer from "./components/theme/SiteThemeLayer";
import BugReportButton from "./components/common/BugReportButton";
import LoadBoundary from "./components/common/LoadBoundary";
import BannedNotice from "./components/common/BannedNotice";
import { isReelsOnly } from "./utils/videoStorage";
import { rememberVideo } from "./utils/library";
import "./App.css";

// Loaded only when needed (admin route, the library, an analysed video, the sign-in dialog) so
// that code stays out of the main bundle.
const AdminPage = lazy(() => import("./pages/AdminPage"));
const WorkspacePage = lazy(() => import("./pages/WorkspacePage"));
const LibraryPage = lazy(() => import("./pages/LibraryPage"));
const PdfChatPage = lazy(() => import("./pages/PdfChatPage"));
const AuthModal = lazy(() => import("./components/auth/AuthModal"));

// Rendered beside the workspace, so it runs once that has loaded: brings a video
// opened from the library into view, where the workspace itself scrolls when ready.
function WorkspaceArrival({ turn }) {
  useEffect(() => {
    // After the frame in which App scrolls the new page to its top.
    const frame = window.requestAnimationFrame(() => {
      const result = document.querySelector(".home-content .workspace-result");
      if (!result) return;
      result.setAttribute("tabindex", "-1");
      result.style.outline = "none"; // a reading position, not a control
      result.focus({ preventScroll: true });
      result.scrollIntoView({ block: "start", behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [turn]);
  return null;
}

function App() {
  const path = useSyncExternalStore(subscribeToNavigation, getCurrentPath, getServerPath);
  const isHome = path === "/";
  const isPricing = path === "/pricing";
  const isAdmin = path === "/admin";
  const isMerger = path === "/song-merger";
  const isDownloader = path === "/downloader";
  const isLibrary = path === "/library";
  const isPdf = path === "/pdf-chat";
  const isEditor = path === "/pdf-editor";
  const isTool = path === "/reels" || path === "/analyze";
  const mode = path === "/reels" ? "reels" : "analyze";
  // `turn` changes when a video is opened from the library or the account changes.
  // An analysis submitted before that must not replace what is open now; it is in the library.
  const [{ video, turn, opened }, setWorkspace] = useState({ video: null, turn: 0, opened: 0 });
  const showAnalyzed = (next) => setWorkspace((now) => (now.turn === turn ? { ...now, video: next, opened: 0 } : now));
  const openFromLibrary = (next, page) => {
    rememberVideo(next, page);
    setWorkspace((now) => ({ video: next, turn: now.turn + 1, opened: now.turn + 1 }));
    navigateTo(`/${page}`);
  };
  // A file uploaded on the Reels page is analysed for reels but not shown in Analyze.
  const hideWorkspace = mode === "analyze" && isReelsOnly(video);
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [hasVisitedHome, setHasVisitedHome] = useState(isTool);
  // Mount on first home visit, then retain drafts and the workspace while reading.
  if (isTool && !hasVisitedHome) setHasVisitedHome(true);
  // Kept mounted too, so Back returns to the same place in the list.
  const [hasVisitedLibrary, setHasVisitedLibrary] = useState(isLibrary);
  if (isLibrary && !hasVisitedLibrary) setHasVisitedLibrary(true);
  // Kept mounted, so the open PDF and its chat survive a look at another page.
  const [hasVisitedPdf, setHasVisitedPdf] = useState(isPdf);
  if (isPdf && !hasVisitedPdf) setHasVisitedPdf(true);
  const [hasVisitedEditor, setHasVisitedEditor] = useState(isEditor);
  if (isEditor && !hasVisitedEditor) setHasVisitedEditor(true);
  const publicPage = isTool ? (mode === "reels" ? reelsMeta : analyzeMeta) : isPricing ? pricingMeta : isMerger ? songMergerMeta : isDownloader ? downloaderMeta : isLibrary ? libraryMeta : isPdf ? pdfChatMeta : isEditor ? pdfEditorMeta
    : Object.hasOwn(publicPages, path) ? publicPages[path] : null;

  useEffect(() => {
    let uid = null;
    return onAuthStateChanged(auth, (next) => {
      // Another account, or signed out: the open video belonged to the previous one.
      if (uid && next?.uid !== uid) setWorkspace((now) => ({ video: null, turn: now.turn + 1, opened: 0 }));
      uid = next?.uid ?? null;
      setUser(next);
      setAuthReady(true);
    });
  }, []);
  // Guests are sent to sign in before any feature runs.
  useEffect(() => { setSignInOpener(() => setAuthOpen(true)); return () => setSignInOpener(null); }, []);
  useEffect(loadPlans, []);

  // The wallet appears on sign-in and goes away on sign-out.
  useEffect(() => { void refreshCredits(); }, [user]);
  // Asked again per account: while PDF chat is closed, only admins have it.
  useEffect(() => { if (authReady) void loadPdfLimits(); }, [user, authReady]);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => { window.history.scrollRestoration = previous; };
  }, []);

  // Search engines get the home page's HTML for this address, so a personal page
  // says it is one and stops pointing at the home page as its canonical address.
  const noindex = !!publicPage?.noindex;
  useEffect(() => {
    if (!noindex) return undefined;
    const robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex" });
    const canonical = document.querySelector('link[rel="canonical"]');
    canonical?.remove();
    document.head.append(robots);
    return () => { robots.remove(); if (canonical) document.head.append(canonical); };
  }, [noindex]);

  useLayoutEffect(() => {
    document.title = isHome ? homeMeta.title : publicPage?.seoTitle || `${isAdmin ? "Admin" : publicPage?.label || "Page not found"} | Vidora AI`;
    document.querySelector('meta[name="description"]')?.setAttribute("content",
      publicPage?.description || homeMeta.description);
    const frame = window.requestAnimationFrame(() => {
      const heading = document.querySelector(isHome ? ".product-home h1" : isTool ? ".home-content h1" : isLibrary ? ".library-page h1" : isPdf ? ".pdf-page h1" : isEditor ? ".pdf-edit-page h1" : ".public-page h1");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
      const anchor = window.location.hash && document.getElementById(window.location.hash.slice(1));
      if (anchor) anchor.scrollIntoView();
      else window.scrollTo({ top: window.history.state?.vidoraScroll || 0, behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [path, isHome, isAdmin, isTool, isLibrary, isPdf, isEditor, mode, publicPage]);

  return (
    <div className={`page${isHome ? "" : " page--reading"}${isAdmin ? " page--admin" : ""}`}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      {!isAdmin && <div className="floating-bubbles" aria-hidden="true">
        <span className="bubble b1"></span>
        <span className="bubble b2"></span>
        <span className="bubble b3"></span>
        <span className="bubble b4"></span>
      </div>}
      {!isAdmin && <SpotlightGlow />}
      <SiteThemeLayer path={path} workspaceOpen={!!video && !hideWorkspace} dialogOpen={authOpen} />
      {!isAdmin && <Navbar currentPath={path} user={user} onAuth={() => setAuthOpen(true)} />}
      <main id="main-content" className="site-main" tabIndex={-1}>
        {isHome && <ProductHome />}
        {hasVisitedHome && <div className="home-content" hidden={!isTool} inert={!isTool}>
          <LandingPage onAnalyzed={showAnalyzed} compact={!!video && !hideWorkspace} active={isTool} mode={mode} />
          {/* Hidden, not unmounted, so the Reels page keeps its state across tabs. */}
          {video && <div hidden={hideWorkspace} inert={hideWorkspace}><LoadBoundary resetKey={video.id}><Suspense fallback={null}><WorkspacePage key={video.id} video={video} active={isTool && !hideWorkspace} mode={mode} onSignIn={() => setAuthOpen(true)} signedIn={!!user} />{opened > 0 && <WorkspaceArrival turn={opened} />}</Suspense></LoadBoundary></div>}
          {mode === "analyze" && <HowItWorksSection />}
        </div>}
        {isPricing && <PricingPage signedIn={!!user} onSignIn={() => setAuthOpen(true)} />}
        {isMerger && <SongMergerPage signedIn={!!user} />}
        {isDownloader && <DownloaderPage signedIn={!!user} />}
        {isAdmin && <LoadBoundary><Suspense fallback={null}><AdminPage user={user} onSignIn={() => setAuthOpen(true)} /></Suspense></LoadBoundary>}
        {!isHome && !isTool && !isPricing && !isMerger && !isDownloader && !isAdmin && !isLibrary && !isPdf && !isEditor && <PublicPage page={publicPage} />}
        {/* A new key per account drops the previous one's list and its requests at once. */}
        {hasVisitedLibrary && <div hidden={!isLibrary} inert={!isLibrary}>
          <LoadBoundary><Suspense fallback={<article className="public-page public-not-found library-page" aria-busy="true"><h1>My Library</h1></article>}>
            <LibraryPage key={user?.uid ?? "guest"} signedIn={!!user} ready={authReady} active={isLibrary}
              onSignIn={() => setAuthOpen(true)} onOpen={openFromLibrary} />
          </Suspense></LoadBoundary>
        </div>}
        {hasVisitedEditor && <div hidden={!isEditor} inert={!isEditor}><PdfEditorPage active={isEditor} /></div>}
        {hasVisitedPdf && <div hidden={!isPdf} inert={!isPdf}>
          <LoadBoundary><Suspense fallback={<article className="public-page public-not-found pdf-page" aria-busy="true"><h1>Chat with a PDF</h1></article>}>
            <PdfChatPage key={user?.uid ?? "guest"} signedIn={!!user} active={isPdf} />
          </Suspense></LoadBoundary>
        </div>}
      </main>
      {!isAdmin && <Footer currentPath={path} />}
      {!isAdmin && <BugReportButton />}
      <BannedNotice />
      {authOpen && <LoadBoundary overlay><Suspense fallback={null}><AuthModal onClose={() => setAuthOpen(false)} /></Suspense></LoadBoundary>}
    </div>
  );
}

export default App;
