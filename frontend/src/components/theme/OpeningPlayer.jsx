import { lazy } from "react";

// Each is downloaded only when it is about to play.
const ThemeOpening = lazy(() => import("./ThemeOpening"));
const WelcomeOpening = lazy(() => import("./welcome/WelcomeOpening"));

export default function OpeningPlayer({ theme, onDone }) {
  return theme.opening === "christmas"
    ? <WelcomeOpening theme={theme} onDone={onDone} />
    : <ThemeOpening theme={theme} onDone={onDone} />;
}
