import { lazy, Suspense, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "./firebase";
import Navbar from "./components/layout/Navbar";
import Footer from "./components/layout/Footer";
import LandingPage from "./pages/LandingPage";
import { reelsMeta, analyzeMeta } from "./content/toolMeta";
import ProductHome from "./pages/ProductHome";
import HowItWorksSection from "./components/landing/HowItWorksSection";
import PublicPage from "./pages/PublicPage";
import PricingPage from "./pages/PricingPage";
import SongMergerPage from "./pages/SongMergerPage";
import DownloaderPage from "./pages/DownloaderPage";
import { pricingMeta } from "./utils/pricing";
import { songMergerMeta } from "./utils/audioMerge";
import { downloaderMeta } from "./utils/mediaDownload";
import { refreshCredits } from "./hooks/useCredits";
import { setSignInOpener } from "./utils/authGate";
import { loadPlans } from "./hooks/usePlans";
import { publicPages } from "./content/publicPages";
import { homeMeta } from "./content/siteDetails";
import { getCurrentPath, getServerPath, subscribeToNavigation } from "./utils/siteNavigation";
import SpotlightGlow from "./components/common/SpotlightGlow";
import SiteThemeLayer from "./components/theme/SiteThemeLayer";
import BugReportButton from "./components/common/BugReportButton";
import LoadBoundary from "./components/common/LoadBoundary";
import BannedNotice from "./components/common/BannedNotice";
import { isReelsOnly } from "./utils/videoStorage";
import "./App.css";

// Loaded only when needed (admin route, an analysed video, the sign-in dialog) so
// that code stays out of the main bundle.
const AdminPage = lazy(() => import("./pages/AdminPage"));
const WorkspacePage = lazy(() => import("./pages/WorkspacePage"));
const AuthModal = lazy(() => import("./components/auth/AuthModal"));

function App() {
  const path = useSyncExternalStore(subscribeToNavigation, getCurrentPath, getServerPath);
  const isHome = path === "/";
  const isPricing = path === "/pricing";
  const isAdmin = path === "/admin";
  const isMerger = path === "/song-merger";
  const isDownloader = path === "/downloader";
  const isTool = path === "/reels" || path === "/analyze";
  const mode = path === "/reels" ? "reels" : "analyze";
  const [video, setVideo] = useState(null);
  // A file uploaded on the Reels page is analysed for reels but not shown in Analyze.
  const hideWorkspace = mode === "analyze" && isReelsOnly(video);
  const [user, setUser] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [hasVisitedHome, setHasVisitedHome] = useState(isTool);
  // Mount on first home visit, then retain drafts and the workspace while reading.
  if (isTool && !hasVisitedHome) setHasVisitedHome(true);
  const publicPage = isTool ? (mode === "reels" ? reelsMeta : analyzeMeta) : isPricing ? pricingMeta : isMerger ? songMergerMeta : isDownloader ? downloaderMeta
    : Object.hasOwn(publicPages, path) ? publicPages[path] : null;

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  // Guests are sent to sign in before any feature runs.
  useEffect(() => { setSignInOpener(() => setAuthOpen(true)); return () => setSignInOpener(null); }, []);
  useEffect(loadPlans, []);

  // The wallet appears on sign-in and goes away on sign-out.
  useEffect(() => { void refreshCredits(); }, [user]);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => { window.history.scrollRestoration = previous; };
  }, []);

  useLayoutEffect(() => {
    document.title = isHome ? homeMeta.title : publicPage?.seoTitle || `${isAdmin ? "Admin" : publicPage?.label || "Page not found"} | Vidora AI`;
    document.querySelector('meta[name="description"]')?.setAttribute("content",
      publicPage?.description || homeMeta.description);
    const frame = window.requestAnimationFrame(() => {
      const heading = document.querySelector(isHome ? ".product-home h1" : isTool ? ".home-content h1" : ".public-page h1");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
      const anchor = window.location.hash && document.getElementById(window.location.hash.slice(1));
      if (anchor) anchor.scrollIntoView();
      else window.scrollTo({ top: window.history.state?.vidoraScroll || 0, behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [path, isHome, isAdmin, isTool, mode, publicPage]);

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
          <LandingPage onAnalyzed={setVideo} compact={!!video && !hideWorkspace} active={isTool} mode={mode} />
          {/* Hidden, not unmounted, so the Reels page keeps its state across tabs. */}
          {video && <div hidden={hideWorkspace} inert={hideWorkspace}><LoadBoundary resetKey={video.id}><Suspense fallback={null}><WorkspacePage key={video.id} video={video} active={isTool && !hideWorkspace} mode={mode} onSignIn={() => setAuthOpen(true)} signedIn={!!user} /></Suspense></LoadBoundary></div>}
          {mode === "analyze" && <HowItWorksSection />}
        </div>}
        {isPricing && <PricingPage signedIn={!!user} onSignIn={() => setAuthOpen(true)} />}
        {isMerger && <SongMergerPage signedIn={!!user} />}
        {isDownloader && <DownloaderPage signedIn={!!user} />}
        {isAdmin && <LoadBoundary><Suspense fallback={null}><AdminPage user={user} onSignIn={() => setAuthOpen(true)} /></Suspense></LoadBoundary>}
        {!isHome && !isTool && !isPricing && !isMerger && !isDownloader && !isAdmin && <PublicPage page={publicPage} />}
      </main>
      {!isAdmin && <Footer currentPath={path} />}
      {!isAdmin && <BugReportButton />}
      <BannedNotice />
      {authOpen && <LoadBoundary overlay><Suspense fallback={null}><AuthModal onClose={() => setAuthOpen(false)} /></Suspense></LoadBoundary>}
    </div>
  );
}

export default App;
