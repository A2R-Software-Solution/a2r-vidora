import { lazy, useCallback, useEffect, useState } from "react";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { useSiteTheme } from "../../hooks/useSiteTheme";
import { markOpeningSeen, openingSeen, themeForPage } from "../../utils/siteTheme";
import OpeningPlayer from "./OpeningPlayer";
import Optional from "./Optional";

// Downloaded only while a theme is live.
const ThemeEffect = lazy(() => import("./ThemeEffect"));

function Opening({ theme, onDone }) {
  useEffect(() => markOpeningSeen(theme.id), [theme.id]);
  return <OpeningPlayer theme={theme} onDone={onDone} />;
}

// Decided once, when the theme arrives: later navigation never starts an
// opening. The effect waits until it is over: the opening covers the page, and
// people should see the snow settle.
function OpeningGate({ theme, allowed, effect }) {
  const [playing, setPlaying] = useState(() => allowed && !openingSeen(theme.id));
  const done = useCallback(() => setPlaying(false), []);
  return playing ? <Optional instead={effect}><Opening theme={theme} onDone={done} /></Optional> : effect;
}

export default function SiteThemeLayer({ path, workspaceOpen, dialogOpen }) {
  const { theme, early } = useSiteTheme();
  const reducedMotion = useReducedMotion();
  if (!theme || reducedMotion) return null;
  const page = themeForPage(path, { workspaceOpen });
  const effect = theme.effect && page.effect && <Optional>
    <ThemeEffect effect={theme.effect} intensity={theme.intensity} accentColor={theme.accentColor} />
  </Optional>;
  return theme.opening ? <OpeningGate theme={theme} effect={effect}
    allowed={early && page.opening && !dialogOpen && !navigator.connection?.saveData} /> : effect;
}
