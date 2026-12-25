import OpeningShell from "../OpeningShell";
import { TIMELINES } from "../openingTimeline";
import { art } from "./art";
import Ride from "./Ride";
import { WORD } from "./word";
import "./WelcomeOpening.css";

// "Welcome" on a dark wall, with a paper star lantern for its "o". Numbers are
// in units of the 1600 x 900 stage, whose size on screen is set in the CSS.

const Picture = ({ name, className }) => <img className={className} src={art(name)} alt="" draggable="false" />;

// The word's shadow falls away from the lantern: bigger, softer, fainter copies.
// [scale, blur, opacity]
const SHADOWS = [
  [1.21, 17, 0.09], [1.175, 14, 0.11], [1.14, 11.5, 0.14], [1.11, 9, 0.17],
  [1.085, 7, 0.2], [1.06, 5, 0.24], [1.04, 3.5, 0.28], [1.02, 2, 0.34],
];

// Centre x and y, size, then the same for tall screens, where Santa needs the
// room above the word.
const STARS = [
  { tone: "amber", at: [136, 150, 92], tall: [270, -210, 150] },
  { tone: "cream", at: [424, 236, 120], tall: [560, -420, 190] },
  { tone: "cream", at: [1240, 190, 104], tall: [1090, -330, 170] },
  { tone: "amber", at: [1480, 292, 132], tall: [1350, -190, 200] },
];

// The angle each point of the lantern unfolds to. Two of them carry a tassel.
const POINTS = [[0], [-72], [-144, 3], [72], [144, 5]];

function Lantern() {
  return (
    <div className="wl-lantern">
      <div className="wl-sway">
        <i className="wl-string" />
        {POINTS.map(([angle, tassel]) => (
          <div key={angle} className="wl-point" style={{ "--wl-angle": `${angle}deg` }}>
            <Picture name="point-open" />
            <Picture name="point-lit" className="wl-lit" />
            {tassel && <div className="wl-tassel">
              <Picture name={`tassel-${tassel}-open`} />
              <Picture name={`tassel-${tassel}-lit`} className="wl-lit" />
            </div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function SmallStar({ tone, at, tall, order }) {
  const [x, y, size] = at;
  return (
    <div className="wl-star" style={{ "--x": x, "--y": y, "--s": size, "--tall-x": tall[0], "--tall-y": tall[1], "--tall-s": tall[2], "--i": order }}>
      <div className="wl-sway">
        <i className="wl-string" />
        <Picture name={`star-${tone}-unlit`} />
        <Picture name={`star-${tone}-lit`} className="wl-star-lit" />
      </div>
    </div>
  );
}

export default function WelcomeOpening({ theme, onDone }) {
  const { text, accentColor } = theme;
  return (
    <OpeningShell theme={theme} timeline={TIMELINES.christmas} onDone={onDone}>
      <div className={`wl-stage${accentColor ? " wl-stage--accent" : ""}`} aria-hidden="true">
        <div className="wl-wall-light" />
        <svg className="wl-shadows" viewBox="0 0 1600 900">
          <defs><path id="wl-word" d={WORD} /></defs>
          {SHADOWS.map(([scale, blur, opacity]) => (
            <use key={scale} href="#wl-word" opacity={opacity} style={{ filter: `blur(${blur}px)` }}
              transform={`translate(910 486) scale(${scale}) translate(-910 -486)`} />
          ))}
        </svg>
        <Picture name="spots" className="wl-spots" />
        {STARS.map((star, i) => <SmallStar key={star.at[0]} {...star} order={i} />)}
        <div className="wl-halo" />
        <svg className="wl-word" viewBox="0 0 1600 900"><path d={WORD} /></svg>
        <svg className="wl-word wl-word--lit" viewBox="0 0 1600 900"><path d={WORD} /></svg>
        <Lantern />
        <p className={`wl-greeting${text.length > 26 ? " wl-greeting--long" : ""}`} dir="auto">{text}</p>
      </div>
      <Ride />
    </OpeningShell>
  );
}
