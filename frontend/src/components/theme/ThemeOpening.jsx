import Backdrop from "./layers/Backdrop";
import Countdown from "./layers/Countdown";
import Curtain from "./layers/Curtain";
import Fireworks from "./layers/Fireworks";
import Foreground from "./layers/Foreground";
import Title from "./layers/Title";
import OpeningShell from "./OpeningShell";
import { TIMELINES } from "./openingTimeline";

// The New Year and message openings: curtains part on a scene built from layers,
// back to front. Christmas has its own, in welcome/.
export default function ThemeOpening({ theme, onDone }) {
  const scene = theme.opening;
  return (
    <OpeningShell theme={theme} timeline={TIMELINES[scene]} onDone={onDone}>
      <div className="to-stage" aria-hidden="true">
        <div className="to-layer"><Backdrop scene={scene} /></div>
        <div className="to-layer">{scene === "new_year" && <Fireworks accentColor={theme.accentColor} />}</div>
        <div className="to-layer"><Foreground scene={scene} /></div>
      </div>
      <div className="to-layer to-layer--title"><Title text={theme.text} scene={scene} /></div>
      <div className="to-layer" aria-hidden="true"><Curtain scene={scene} /></div>
      {scene === "new_year" && <div className="to-layer" aria-hidden="true"><Countdown /></div>}
    </OpeningShell>
  );
}
