import { useCallback, useEffect, useRef } from "react";
import { TIMELINES } from "../openingTimeline";
import { canvasRatio, useOpeningClock } from "../useOpeningClock";
import "./Foreground.css";

// Fixed-seed random numbers: the same picture on every visit.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/* ---- Christmas ---- */

// A pine 100 wide and 200 tall, standing on (0, 0): tiers of drooping boughs with a
// ragged hem, and the snow lying on them, thicker on the right, where the light is.
function pine(seed, tiers) {
  const next = seeded(seed);
  const f = (n) => n.toFixed(1);
  let body = "M-4-24h8V6h-8z";
  let snow = "";
  let shade = "";
  for (let i = tiers - 1; i >= 0; i -= 1) {
    const top = -200 + (i * 158) / tiers;
    const low = -200 + ((i + 1.75) * 158) / tiers;
    const left = -(12 + (38 * (i + 1)) / tiers) * (0.9 + next() * 0.18);
    const right = (12 + (38 * (i + 1)) / tiers) * (0.9 + next() * 0.18);
    const drop = low - top;
    let hem = "";
    const teeth = 5 + i;
    for (let k = 1; k <= teeth; k += 1) {
      const x = right + ((left - right) * k) / teeth;
      const middle = 1 - Math.abs(x) / Math.max(-left, right);
      hem += `Q${f(x + (right - left) / teeth / 2)} ${f(low - 9 + middle * 5)} ${f(x)} ${f(k === teeth ? low : low + middle * 9 + next() * 4)}`;
    }
    body += `M0 ${f(top)}Q${f(right * 0.34)} ${f(low - drop * 0.36)} ${f(right)} ${f(low)}${hem}Q${f(left * 0.34)} ${f(low - drop * 0.36)} 0 ${f(top)}z`;
    // Snow follows the right edge of the tier and ends in soft lobes.
    snow += `M0 ${f(top)}Q${f(right * 0.34)} ${f(low - drop * 0.36)} ${f(right)} ${f(low)}Q${f(right * 0.8)} ${f(low - 1)} ${f(right * 0.66)} ${f(low - drop * 0.13)}Q${f(right * 0.56)} ${f(low - 1)} ${f(right * 0.42)} ${f(low - drop * 0.24)}Q${f(right * 0.3)} ${f(low - drop * 0.1)} ${f(right * 0.16)} ${f(low - drop * 0.4)}Q${f(right * 0.02)} ${f(low - drop * 0.4)} 0 ${f(top)}z`;
    shade += `M0 ${f(top)}Q${f(left * 0.34)} ${f(low - drop * 0.36)} ${f(left)} ${f(low)}Q${f(left * 0.6)} ${f(low - drop * 0.16)} ${f(left * 0.4)} ${f(low - drop * 0.3)}Q${f(left * 0.12)} ${f(low - drop * 0.5)} 0 ${f(top)}z`;
  }
  return { body, snow, shade };
}

const PINES = [pine(5, 6), pine(19, 7)];

function PineDefs() {
  return (
    <svg className="fg-defs">
      <defs>
        <linearGradient id="fg-pine-near" x2="1" y2=".25"><stop stopColor="#040a16" /><stop offset="1" stopColor="#12304a" /></linearGradient>
        <linearGradient id="fg-pine-mid" x2="1" y2=".25"><stop stopColor="#0f2440" /><stop offset="1" stopColor="#24507a" /></linearGradient>
        <linearGradient id="fg-snow-lit" gradientUnits="userSpaceOnUse" x1="-10" y1="0" x2="50" y2="0"><stop stopColor="#86a6d6" /><stop offset="1" stopColor="#f2f8ff" /></linearGradient>
        {["near", "mid"].flatMap((depth) => PINES.map((p, i) => (
          <g key={depth + i} id={`fg-${depth}-${i}`}>
            <path d={p.body} fill={`url(#fg-pine-${depth})`} />
            <path d={p.shade} fill="#5f86bf" opacity={depth === "near" ? 0.32 : 0.4} />
            <path d={p.snow} fill="url(#fg-snow-lit)" opacity={depth === "near" ? 0.95 : 0.8} />
          </g>
        )))}
      </defs>
    </svg>
  );
}

// trees: [x, y, height, shape]. Those right of the middle are mirrored, so their
// snowy side always faces the moon.
const Pines = ({ trees, depth }) => trees.map(([x, y, height, shape]) => (
  <use key={x} href={`#fg-${depth}-${shape}`} transform={`translate(${x} ${y}) scale(${x > 800 ? -height / 200 : height / 200} ${height / 200})`} />
));

const FAR_TREES = [[40, 172, 40, 0], [78, 168, 54, 1], [112, 166, 44, 0], [420, 150, 40, 1], [450, 150, 54, 0], [486, 153, 42, 1], [598, 168, 38, 0], [622, 170, 46, 1], [966, 156, 42, 1], [992, 152, 56, 0], [1022, 150, 44, 1], [1190, 158, 38, 0], [1220, 162, 50, 1], [1500, 176, 44, 0], [1532, 174, 56, 1], [1566, 172, 42, 0]];
const MID_TREES = [[150, 206, 96, 0], [205, 203, 72, 1], [330, 200, 64, 0], [596, 212, 76, 1], [634, 214, 54, 0], [1000, 212, 88, 0], [1046, 208, 62, 1], [1290, 200, 78, 1], [1345, 200, 104, 0], [1400, 204, 66, 1]];

const NEAR_TREES = [[300, 246, 92, 0], [372, 250, 60, 1], [1218, 250, 66, 1], [1292, 247, 100, 0]];

// Shadows on the snow: low soft pools at the foot, leaning away from the moon.
const shadows = (trees) => trees.map(([x, y, height]) => {
  const rx = height * 0.36;
  const ry = height * 0.075;
  return `M${x + (x - 800) * 0.02 - rx} ${y + ry * 0.7}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0z`;
}).join("");

// Houses [x, y, width, height, chimney]; drawn from the ground line up.
const HOUSES = [[676, 214, 40, 20, 1], [728, 219, 46, 23, 0], [836, 219, 44, 24, 1], [890, 215, 38, 19, 0], [944, 217, 42, 21, 1]];

function House({ x, y, w, h, chimney }) {
  const roof = w * 0.5;
  const pane = w * 0.15;
  const windows = [0.17, 0.42, 0.67].map((at) => `M${w * at} ${-h * 0.68}h${pane}v${h * 0.36}h${-pane}z`).join("");
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx={w / 2} cy="3" rx={w * 1.1} ry="9" fill="url(#fg-warm)" className="fg-glow" />
      {chimney > 0 && <path d={`M${w * 0.68} ${-h - roof * 0.9}h6v16h-6z`} fill="#241a2a" />}
      <path d={`M0 0V${-h}L${w / 2} ${-h - roof}L${w} ${-h}V0z`} fill="url(#fg-wall)" />
      <path d={windows} fill="#ffc765" />
      <path d={`M${w * 0.245} ${-h * 0.68}v${h * 0.36}M${w * 0.495} ${-h * 0.68}v${h * 0.36}M${w * 0.745} ${-h * 0.68}v${h * 0.36}`} stroke="#8a4a1c" strokeWidth=".8" />
      <path d={`M${w / 2} ${-h - roof * 0.45}m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0`} fill="#ffd98c" />
      {/* Snow on the roof, with a soft drooping edge. */}
      <path d={`M-5 ${-h + 3}Q-6 ${-h - 2} -1 ${-h - 4}L${w / 2} ${-h - roof - 5}L${w + 1} ${-h - 4}Q${w + 6} ${-h - 2} ${w + 5} ${-h + 3}Q${w} ${-h + 5} ${w - 4} ${-h - 1}L${w / 2} ${-h - roof + 5}L4 ${-h - 1}Q0 ${-h + 5} -5 ${-h + 3}z`} fill="url(#fg-roof)" />
      {chimney > 0 && [0, 1, 2].map((i) => <circle key={i} className="fg-smoke" style={{ animationDelay: `${-i * 1.4}s` }} cx={w * 0.68 + 3} cy={-h - roof - 1} r="6" fill="url(#fg-puff)" />)}
    </g>
  );
}

function Church({ x, y }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx="16" cy="3" rx="44" ry="11" fill="url(#fg-warm)" className="fg-glow" />
      <path d="M8 0v-46L20-84L32-46V0z" fill="url(#fg-wall)" />
      <path d="M4-44L20-90L36-44Q30-41 27-49L20-70L13-49Q10-41 4-44z" fill="url(#fg-roof)" />
      <path d="M20-90v-13M15.5-98h9" stroke="#e9b75a" strokeWidth="1.8" />
      <path d="M16.5-30a3.5 4.5 0 0 1 7 0v9h-7zM15 0v-10a5 5.5 0 0 1 10 0V0z" fill="#ffc765" />
    </g>
  );
}

const HILLS = {
  far: "M-60 190C60 150 170 150 290 170S470 128 620 162S800 178 900 162S1080 130 1210 158S1420 188 1660 150",
  mid: "M-60 206C80 190 220 212 360 196S600 206 760 218S1010 214 1140 200S1360 188 1660 214",
  near: "M-60 246C120 218 330 238 520 252S830 262 1010 246S1360 222 1660 250",
};

function Hill({ depth, top, middle, bottom, children }) {
  const id = `fg-hill-${depth}`;
  return (
    <svg className={`fg-strip fg-strip--${depth}`} viewBox="0 0 1600 300" preserveAspectRatio="xMidYMax slice">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1={{ far: 135, mid: 192, near: 226 }[depth]} x2="0" y2="312">
          <stop stopColor={top} /><stop offset=".3" stopColor={middle} /><stop offset="1" stopColor={bottom} />
        </linearGradient>
        <linearGradient id={`${id}-rim`}><stop stopColor="#eaf3ff" stopOpacity=".15" /><stop offset=".5" stopColor="#fff9ea" stopOpacity=".7" /><stop offset="1" stopColor="#eaf3ff" stopOpacity=".15" /></linearGradient>
      </defs>
      <path d={`${HILLS[depth]}V420H-60z`} fill={`url(#${id})`} />
      <path d={HILLS[depth]} fill="none" stroke={`url(#${id}-rim)`} strokeWidth="2" />
      {children}
    </svg>
  );
}

// Snow: far flakes are many, small and slow; the few near ones are large and blurred.
// Speeds are in screen heights per second, sizes and sway in hundredths of the short side.
const DEPTHS = [
  { count: 110, size: [0.22, 0.42], speed: [0.05, 0.08], sway: 1.2, alpha: 0.6, soft: false },
  { count: 48, size: [0.5, 0.95], speed: [0.1, 0.15], sway: 2.6, alpha: 0.85, soft: false },
  { count: 11, size: [2.4, 4.6], speed: [0.2, 0.3], sway: 6, alpha: 0.24, soft: true },
];
const nextFlake = seeded(97);
const FLAKES = DEPTHS.flatMap((depth) => Array.from({ length: depth.count }, () => ({
  ...depth, x: nextFlake(), y: nextFlake(), phase: nextFlake() * 6.28, rate: 0.7 + nextFlake() * 0.8,
  size: depth.size[0] + nextFlake() * (depth.size[1] - depth.size[0]), speed: depth.speed[0] + nextFlake() * (depth.speed[1] - depth.speed[0]),
})));

// A flake is a small picture made once: drawing it is far cheaper than a blur.
function flakePicture(core) {
  const picture = document.createElement("canvas");
  picture.width = 64;
  picture.height = 64;
  const ctx = picture.getContext("2d");
  const fill = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  fill.addColorStop(0, "rgba(248,251,255,1)");
  fill.addColorStop(core, "rgba(234,243,255,.8)");
  fill.addColorStop(1, "rgba(234,243,255,0)");
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 64, 64);
  return picture;
}

function drawSnow(canvas, pictures, ms) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const unit = Math.min(width, height) / 100;
  const t = ms / 1000;
  ctx.clearRect(0, 0, width, height);
  for (const f of FLAKES) {
    const y = ((f.y + f.speed * t) % 1) * 1.16 - 0.08;
    // Two waves of different length, so no flake repeats a plain zigzag.
    const sway = Math.sin(t * f.rate + f.phase) + 0.45 * Math.sin(t * f.rate * 2.3 + f.phase * 1.7);
    const x = ((f.x + f.speed * 0.22 * t) % 1) * 1.16 - 0.08;
    const size = f.size * unit * 2;
    ctx.globalAlpha = f.alpha;
    ctx.drawImage(f.soft ? pictures.soft : pictures.crisp, x * width + sway * f.sway * unit - size / 2, y * height - size / 2, size, size);
  }
}

function Snow() {
  const canvasRef = useRef(null);
  const picturesRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const fit = () => {
      picturesRef.current = { crisp: flakePicture(0.55), soft: flakePicture(0.3) };
      const ratio = canvasRatio();
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
    };
    fit();
    window.addEventListener("resize", fit);
    // A canvas that lost its graphics memory comes back empty.
    canvas.addEventListener("contextrestored", fit);
    return () => {
      window.removeEventListener("resize", fit);
      canvas.removeEventListener("contextrestored", fit);
    };
  }, []);
  const draw = useCallback((ms) => drawSnow(canvasRef.current, picturesRef.current, ms), []);
  useOpeningClock(canvasRef, draw, TIMELINES.christmas.total);
  return <canvas ref={canvasRef} className="fg-snow" />;
}

function Christmas() {
  return (
    <>
      <PineDefs />
      <Hill depth="far" top="#5f84bc" middle="#36598f" bottom="#1d3661"><Pines trees={FAR_TREES} depth="mid" /></Hill>
      <div className="fg-mist" />
      <Hill depth="mid" top="#93b2e0" middle="#4b6fab" bottom="#182f59">
        <defs>
          <radialGradient id="fg-warm"><stop stopColor="#ffb14e" stopOpacity=".75" /><stop offset="1" stopColor="#ff9a3c" stopOpacity="0" /></radialGradient>
          <radialGradient id="fg-puff"><stop stopColor="#dbe6f7" stopOpacity=".85" /><stop offset="1" stopColor="#c6d6ee" stopOpacity="0" /></radialGradient>
          <linearGradient id="fg-wall" x2="0" y2="1"><stop stopColor="#2b2136" /><stop offset="1" stopColor="#5a3a35" /></linearGradient>
          <linearGradient id="fg-roof" x2="0" y2="1"><stop stopColor="#f6faff" /><stop offset="1" stopColor="#9db8e2" /></linearGradient>
        </defs>
        <path d={shadows([...MID_TREES, ...HOUSES.map(([x, y, w]) => [x + w / 2, y, w * 1.7]), [802, 217, 62]])} fill="#16305f" opacity=".42" />
        <Pines trees={MID_TREES} depth="mid" />
        <Church x={786} y={217} />
        {HOUSES.map(([x, y, w, h, chimney]) => <House key={x} x={x} y={y} w={w} h={h} chimney={chimney} />)}
      </Hill>
      <div className="fg-mist fg-mist--low" />
      <Hill depth="near" top="#d3e2f8" middle="#6488c2" bottom="#122448">
        {/* Hollows in the snow, in blue shadow. */}
        <path d="M-60 268C120 240 300 262 470 276S300 296 120 300S-60 290-60 268zM1660 270C1450 246 1300 256 1120 274S1330 292 1480 298S1660 292 1660 270zM640 282C740 268 860 276 960 284S780 300 640 282z" fill="#3c5e9c" opacity=".38" />
        <path d={shadows(NEAR_TREES)} fill="#122a56" opacity=".5" />
        <Pines trees={NEAR_TREES} depth="near" />
      </Hill>
      {["left", "right"].map((side) => (
        <svg key={side} className={`fg-corner fg-corner--${side}`} viewBox="0 0 200 200">
          <defs><linearGradient id={`fg-bank-${side}`} x2=".5" y2="1"><stop stopColor="#6f92c8" /><stop offset=".6" stopColor="#223f70" /><stop offset="1" stopColor="#0d1b38" /></linearGradient></defs>
          <g transform={side === "right" ? "translate(200 0) scale(-1 1)" : undefined}>
            <use href="#fg-near-1" transform="translate(96 194) scale(.56)" />
            <use href="#fg-near-0" transform="translate(38 200) scale(.96)" />
            <path d="M-60 184C0 172 60 178 110 188S180 206 220 226V260H-60z" fill={`url(#fg-bank-${side})`} />
          </g>
        </svg>
      ))}
      <div className="fg-shade" />
      <Snow />
    </>
  );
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

const SCENES = { christmas: Christmas, new_year: NewYear, message: Message };

// The land, the city or the stage floor, in front of Santa and the fireworks.
export default function Foreground({ scene }) {
  const Scene = SCENES[scene];
  return <div className="fg-root">{Scene && <Scene />}</div>;
}
