import { Component, lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { useSiteTheme } from "../../hooks/useSiteTheme";
import { markOpeningSeen, openingSeen, themeForPage } from "../../utils/siteTheme";

// Downloaded only while a theme is live.
const ThemeEffect = lazy(() => import("./ThemeEffect"));
const ThemeOpening = lazy(() => import("./ThemeOpening"));

// A failed download or a bug in an animation removes that animation, not the site.
class Optional extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? null : <Suspense fallback={null}>{this.props.children}</Suspense>;
  }
}

function Opening({ theme }) {
  const [playing, setPlaying] = useState(true);
  const done = useCallback(() => setPlaying(false), []);
  useEffect(() => markOpeningSeen(theme.id), [theme.id]);
  return playing && <ThemeOpening theme={theme} onDone={done} />;
}

// Decided once, when the theme arrives: later navigation never starts an opening.
function OpeningGate({ theme, allowed }) {
  const [play] = useState(() => allowed && !openingSeen(theme.id));
  return play && <Opening theme={theme} />;
}

export default function SiteThemeLayer({ path, workspaceOpen, dialogOpen }) {
  const { theme, early } = useSiteTheme();
  const reducedMotion = useReducedMotion();
  if (!theme || reducedMotion) return null;
  const page = themeForPage(path, { workspaceOpen });
  return (
    <>
      {theme.effect && page.effect && <Optional>
        <ThemeEffect effect={theme.effect} intensity={page.light ? "low" : theme.intensity} accentColor={theme.accentColor} />
      </Optional>}
      {theme.opening && <Optional>
        <OpeningGate theme={theme} allowed={early && page.opening && !dialogOpen && !navigator.connection?.saveData} />
      </Optional>}
    </>
  );
}
