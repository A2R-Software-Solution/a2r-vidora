import "./Foreground.css";

// Fixed-seed random numbers: the same picture on every visit.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/* ---- New year ---- */

const WATER = 230;

// A row of buildings standing on the water line: one path for the walls, one for the
// lit windows and one for the edges that catch the ember light.
function skyline(seed, low, high, wide) {
  const next = seeded(seed);
  let walls = "";
  let windows = "";
  let cool = "";
  let x = -70;
  while (x < 1670) {
    const w = Math.round(wide * (0.65 + next() * 0.75));
    const h = Math.round(low + (high - low) * next() ** 1.6);
    const top = WATER - h;
    const kind = Math.floor(next() * 6);
    walls += `M${x} ${WATER}V${top}h${w}V${WATER}z`;
    const mid = x + w / 2;
    if (kind === 0) walls += `M${x + w * 0.2} ${top}v-10h${w * 0.6}v10zM${mid - 1} ${top - 10}v-22h2v22z`;
    if (kind === 1) walls += `M${x} ${top}L${x + w} ${top - w * 0.35}V${top}z`;
    if (kind === 2) walls += `M${x + w * 0.15} ${top}v-8h${w * 0.7}v8zM${x + w * 0.32} ${top - 8}v-8h${w * 0.36}v8zM${mid - 1.5} ${top - 16}L${mid} ${top - 42}L${mid + 1.5} ${top - 16}z`;
    if (kind === 3) walls += `M${x + w * 0.1} ${top}Q${mid} ${top - w * 0.55} ${x + w * 0.9} ${top}z`;
    if (kind === 4) walls += `M${x + w * 0.15} ${top}v-6h6v6zM${x + w * 0.6} ${top}v-9h9v9z`;
    for (let wy = top + 7; wy < WATER - 6; wy += 8) {
      for (let wx = x + 5; wx < x + w - 5; wx += 6.5) {
        const r = next();
        if (r < 0.3) windows += `M${wx.toFixed(1)} ${wy}h3v4h-3z`;
        else if (r < 0.37) cool += `M${wx.toFixed(1)} ${wy}h3v4h-3z`;
      }
    }
    x += w + Math.round(next() * wide * 0.12);
  }
  return { walls, windows, cool };
}

const CITY = [
  { name: "back", ...skyline(13, 62, 150, 46), top: "#3a1630", bottom: "#7d3630", lit: 0.3 },
  { name: "middle", ...skyline(41, 46, 132, 54), top: "#210d20", bottom: "#46192a", lit: 0.65 },
  { name: "front", ...skyline(77, 24, 84, 62), top: "#0f0814", bottom: "#1d0d1a", lit: 0.95 },
];
const RIPPLES = Array.from({ length: 16 }, (_, i) => `M${(i * 367) % 1500} ${WATER + 6 + ((i * 11) % 56)}h${50 + ((i * 53) % 110)}`).join("");

function NewYear() {
  return (
    <>
      {CITY.map(({ name, walls, windows, cool, top, bottom, lit }) => (
        <svg key={name} className={`fg-strip fg-city--${name}`} viewBox="0 0 1600 300" preserveAspectRatio="xMidYMax slice">
          <defs>
            <linearGradient id={`fg-city-${name}`} gradientUnits="userSpaceOnUse" x1="0" y1="100" x2="0" y2={WATER}><stop stopColor={top} /><stop offset="1" stopColor={bottom} /></linearGradient>
          </defs>
          {name === "front" && <path d={`M-90 ${WATER}h1780v200H-90z`} fill="#1a0b18" />}
          {/* The same buildings, upside down in the water. */}
          {[1, -0.62].map((flip) => (
            <g key={flip} transform={`translate(0 ${WATER * (1 - flip)}) scale(1 ${flip})`} opacity={flip < 0 ? 0.5 : 1}>
              <path d={walls} fill={`url(#fg-city-${name})`} />
              <path d={windows} fill="#ffc06a" opacity={lit} />
              <path d={cool} fill="#ffe9cf" opacity={lit} />
            </g>
          ))}
        </svg>
      ))}
      <svg className="fg-strip fg-water" viewBox="0 0 1600 300" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="fg-water" gradientUnits="userSpaceOnUse" x1="0" y1={WATER} x2="0" y2="310"><stop stopColor="#d06a38" stopOpacity=".5" /><stop offset=".25" stopColor="#5c2032" stopOpacity=".5" /><stop offset="1" stopColor="#0a0510" stopOpacity=".92" /></linearGradient>
        </defs>
        <path d={`M-90 ${WATER}h1780v200H-90z`} fill="url(#fg-water)" />
        <path className="fg-ripple" d={RIPPLES} stroke="#ffb878" strokeWidth="1.4" strokeLinecap="round" opacity=".5" />
        <path className="fg-ripple fg-ripple--b" d={RIPPLES} stroke="#ff8a5a" strokeWidth="1" strokeLinecap="round" opacity=".4" />
      </svg>
    </>
  );
}

/* ---- Message ---- */

function Message() {
  return (
    <div className="fg-floor">
      <div className="fg-shine" />
      <div className="fg-pool" />
      <div className="fg-edge" />
    </div>
  );
}

const SCENES = { new_year: NewYear, message: Message };

// The city or the stage floor, in front of the fireworks.
export default function Foreground({ scene }) {
  const Scene = SCENES[scene];
  return <div className="fg-root">{Scene && <Scene />}</div>;
}
