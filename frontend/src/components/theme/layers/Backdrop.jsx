import "./Backdrop.css";

// Fixed-seed random numbers: the sky is the same on every visit.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

// One path of zero-length round strokes draws a whole field of stars as dots.
// Stars thin out towards the horizon.
function starField(seed, count) {
  const next = seeded(seed);
  let d = "";
  for (let i = 0; i < count; i += 1) d += `M${(next() * 1600).toFixed(1)} ${(next() ** 1.35 * 640).toFixed(1)}h0`;
  return d;
}

const STARS = [
  { d: starField(11, 210), size: 1.3, opacity: 0.5 },
  { d: starField(23, 80), size: 2.1, opacity: 0.75 },
  { d: starField(47, 24), size: 3.1, opacity: 0.95 },
];
// x, y, size, delay (s). Kept near the middle columns too, so phones see some.
const TWINKLES = [
  [250, 120, 11, 0], [470, 250, 8, 0.9], [610, 90, 9, 1.7], [655, 330, 7, 0.4],
  [960, 60, 8, 1.2], [985, 300, 9, 2.1], [1180, 170, 11, 0.6], [1420, 90, 8, 1.5],
];

function Stars() {
  return (
    <>
      {STARS.map((s, i) => (
        <svg key={s.size} className={`bd-stars bd-stars--${i}`} viewBox="0 0 1600 900" preserveAspectRatio="xMidYMin slice">
          <path d={s.d} stroke="#dfe9ff" strokeWidth={s.size} strokeLinecap="round" opacity={s.opacity} />
          {i === 2 && TWINKLES.map(([x, y, r, delay]) => (
            <path key={x} className="bd-twinkle" style={{ animationDelay: `${-delay}s` }} fill="#fff"
              d={`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}z`} />
          ))}
        </svg>
      ))}
    </>
  );
}

function NewYear() {
  return (
    <>
      <Stars />
      <div className="bd-ember" />
      <div className="bd-cloud bd-cloud--smoke" />
      <div className="bd-cloud bd-cloud--smoke2" />
    </>
  );
}

// left (%), top (%), size (vmin), delay (s), warm or pale
const BOKEH = [
  [5, 24, 13, 0, 1], [15, 60, 7, 2, 0], [24, 9, 6, 4, 1], [31, 30, 5, 1, 1], [43, 7, 8, 3, 0],
  [62, 12, 10, 2.5, 1], [71, 34, 6, 0.8, 0], [80, 20, 7, 3.6, 1], [89, 52, 12, 1.6, 1], [94, 9, 8, 4.4, 0],
];

function Message() {
  return (
    <>
      <div className="bd-wash" />
      {["a", "b", "c", "d"].map((name) => <div key={name} className={`bd-beam bd-beam--${name}`} />)}
      {BOKEH.map(([left, top, size, delay, warm]) => (
        <i key={left} className={`bd-bokeh${warm ? "" : " bd-bokeh--pale"}`}
          style={{ left: `${left}%`, top: `${top}%`, width: `${size}vmin`, height: `${size}vmin`, animationDelay: `${-delay}s` }} />
      ))}
    </>
  );
}

const SCENES = { new_year: NewYear, message: Message };

// The far sky (or the back of the stage), behind the fireworks.
export default function Backdrop({ scene }) {
  const Scene = SCENES[scene];
  return <div className={`bd-root bd-root--${scene}`}>{Scene && <Scene />}</div>;
}
