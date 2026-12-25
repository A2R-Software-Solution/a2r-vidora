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

function Moon() {
  return (
    <>
      <div className="bd-halo" />
      <svg className="bd-moon" viewBox="-100 -100 200 200">
        <defs>
          <radialGradient id="bd-moon-body" cx=".46" cy=".4" r=".62">
            <stop offset="0" stopColor="#fffef8" /><stop offset=".55" stopColor="#fff6dc" />
            <stop offset=".86" stopColor="#f0dfb4" /><stop offset="1" stopColor="#d3bd8e" />
          </radialGradient>
          <filter id="bd-moon-soft" x="-30%" y="-30%" width="160%" height="160%"><feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="3" seed="4" result="n" /><feDisplacementMap in="SourceGraphic" in2="n" scale="46" xChannelSelector="R" yChannelSelector="G" /><feGaussianBlur stdDeviation="4" /></filter>
          <clipPath id="bd-moon-clip"><circle r="98" /></clipPath>
        </defs>
        <circle r="98" fill="url(#bd-moon-body)" />
        <g clipPath="url(#bd-moon-clip)">
          <path filter="url(#bd-moon-soft)" fill="#a5946f" opacity=".3"
            d="M-66-34c8-26 34-38 58-30 14 4 18 14 30 10 20-6 44 2 48 20 4 16-14 24-30 18-12-4-18-2-22 8-6 16-2 30-18 36-10 4-12 14-26 14-18 0-34-14-30-30 2-10-14-28-10-46zM26 30c12-8 34-6 36 6 2 10-16 12-26 10-10 0-16-10-10-16z" />
          <g fill="none" strokeWidth="1.2">
            <path d="M-8 60a11 8 0 1 0 22 0a11 8 0 1 0-22 0M44 48a7 5 0 1 0 14 0a7 5 0 1 0-14 0M-80 4a6 7 0 1 0 12 0a6 7 0 1 0-12 0M-2-76a8 5 0 1 0 16 0a8 5 0 1 0-16 0" stroke="#b9a67f" opacity=".32" />
            <path d="M-7 62a11 8 0 0 0 21 0M45 49.500a7 5 0 0 0 13 0M-1-74.500a8 5 0 0 0 15 0" stroke="#fffdf4" opacity=".5" />
          </g>
        </g>
      </svg>
    </>
  );
}

// peaks: [x, y] summits, left to right, on a 1600 x 300 strip. Returns the range
// and the faces turned to the moon (the centre), split off by a crooked ridge.
function mountains(peaks, seed) {
  const next = seeded(seed);
  const text = (points) => points.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join("L");
  const slope = (a, b) => [0.14, 0.3, 0.44, 0.6, 0.78].map((t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + (next() - 0.5) * 11]);
  const valleys = peaks.slice(1).map((p, i) => [(p[0] + peaks[i][0]) / 2 + (next() - 0.5) * 30, Math.max(p[1], peaks[i][1]) + 44 + next() * 26]);
  const all = [[-60, 260], ...peaks.flatMap((p, i) => (i < valleys.length ? [p, valleys[i]] : [p])), [1660, 260]];
  const line = [all[0]];
  let faces = "";
  for (let i = 1; i < all.length; i += 1) {
    const between = slope(all[i - 1], all[i]);
    line.push(...between, all[i]);
    const rising = i % 2 === 1;
    const summit = rising ? all[i] : all[i - 1];
    if (summit[0] < 800 ? rising : !rising) continue;
    const side = rising ? -1 : 1;
    const down = rising ? [...between].reverse() : between;
    const foot = rising ? all[i - 1] : all[i];
    const ridge = [[4, 150], [15, 118], [3, 92], [13, 66], [0, 44], [8, 26], [-2, 12]].map(([dx, dy]) => [summit[0] - side * (dx - 4 + next() * 7), summit[1] + dy]);
    faces += `M${text([summit, ...down, foot, ...ridge])}z`;
  }
  return { range: `M${text(line)}V360H-60z`, faces };
}

const FAR = mountains([[60, 96], [230, 62], [400, 104], [560, 58], [700, 92], [850, 74], [1000, 48], [1160, 96], [1320, 60], [1500, 88]], 7);
const NEAR = mountains([[-10, 120], [150, 150], [330, 112], [500, 156], [655, 122], [930, 142], [1090, 108], [1250, 152], [1410, 116], [1590, 140]], 31);

function Range({ depth, shape, top, bottom, light }) {
  return (
    <svg className={`bd-range bd-range--${depth}`} viewBox="0 0 1600 300" preserveAspectRatio="xMidYMax slice">
      <defs>
        <linearGradient id={`bd-${depth}`} gradientUnits="userSpaceOnUse" x1="0" y1="50" x2="0" y2="260"><stop stopColor={top} /><stop offset="1" stopColor={bottom} /></linearGradient>
        <linearGradient id={`bd-${depth}-snow`} gradientUnits="userSpaceOnUse" x1="0" y1="52" x2="0" y2="158"><stop stopColor={light} stopOpacity=".9" /><stop offset=".4" stopColor={light} stopOpacity=".34" /><stop offset="1" stopColor={light} stopOpacity="0" /></linearGradient>
      </defs>
      <path d={shape.range} fill={`url(#bd-${depth})`} />
      <path d={shape.faces} fill={`url(#bd-${depth}-snow)`} />
    </svg>
  );
}

function Christmas() {
  return (
    <>
      <Stars />
      <div className="bd-aurora bd-aurora--a" />
      <div className="bd-aurora bd-aurora--b" />
      <Moon />
      <div className="bd-cloud bd-cloud--a" />
      <div className="bd-cloud bd-cloud--b" />
      <Range depth="far" shape={FAR} top="#1f3d68" bottom="#336385" light="#a9c8ec" />
      <div className="bd-mist" />
      <Range depth="near" shape={NEAR} top="#132a50" bottom="#264c74" light="#8fb2e0" />
      <div className="bd-mist bd-mist--low" />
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

const SCENES = { christmas: Christmas, new_year: NewYear, message: Message };

// The far sky (or the back of the stage), behind Santa and the fireworks.
export default function Backdrop({ scene }) {
  const Scene = SCENES[scene];
  return <div className={`bd-root bd-root--${scene}`}>{Scene && <Scene />}</div>;
}
