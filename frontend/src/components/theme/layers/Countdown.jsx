import "./Countdown.css";

const COUNTS = [3, 2, 1];
const DEPTH = [9, 8, 7, 6, 5, 4, 3, 2, 1];
const part = (i, step) => (i * step) % 1;
const SPARKS = Array.from({ length: 34 }, (_, i) => ({
  "--turn": `${(i * 137.5 + part(i, 0.37) * 40) % 360}deg`,
  "--far": `${26 + part(i, 0.618) * 88}%`,
  "--long": 0.35 + part(i, 0.414) * 1.1,
  "--late": `${Math.round(part(i, 0.73) * 80)}ms`,
}));

// Pieces the 1 breaks into: outline, then how far each flies and turns.
const SHARDS = [
  ["0 0, 50% 0, 49% 37%, 0 43%", -37, -44, -38],
  ["50% 0, 100% 0, 100% 34%, 49% 37%", 47, -34, 64],
  ["0 43%, 49% 37%, 53% 49%, 0 54%", -66, -15, 46],
  ["49% 37%, 100% 34%, 100% 52%, 53% 49%", 52, -4, -34],
  ["0 54%, 53% 49%, 48% 63%, 0 67%", -43, 13, -82],
  ["53% 49%, 100% 52%, 100% 66%, 48% 63%", 68, 21, 58],
  ["0 67%, 48% 63%, 51% 100%, 0 100%", -55, 41, 34],
  ["48% 63%, 100% 66%, 100% 100%, 51% 100%", 29, 53, -42],
].map(([shape, x, y, spin]) => ({ clipPath: `polygon(${shape})`, "--x": `${x}%`, "--y": `${y}%`, "--spin": `${spin}deg` }));

// The solid side is stacked copies below the face, since the light is above.
function Numeral({ n }) {
  return (
    <svg className="cd-numeral" viewBox="0 0 200 200">
      {DEPTH.map((d) => <text key={d} x="100" y={157 + d} className="cd-side" fill={d > 6 ? "#1d0f06" : d > 3 ? "#3d220b" : "#6b4315"}>{n}</text>)}
      <text x="100" y="157" className="cd-face">{n}</text>
    </svg>
  );
}

const Arc = ({ d }) => (
  <svg className="cd-arc" viewBox="0 0 200 200"><path d={d} fill="none" stroke="#f0c878" strokeWidth="1.6" /></svg>
);

// A ring that draws itself using rotation only: each half is a window, and a
// half circle turns into view behind it.
function Ring() {
  return (
    <div className="cd-ring">
      <div className="cd-window cd-window--right"><Arc d="M100 6 A94 94 0 0 0 100 194" /></div>
      <div className="cd-window cd-window--left"><Arc d="M100 6 A94 94 0 0 1 100 194" /></div>
      <div className="cd-head"><i /></div>
    </div>
  );
}

export default function Countdown() {
  return (
    <div className="cd-root">
      <svg className="cd-defs" width="0" height="0">
        <defs>
          <linearGradient id="cd-gold" gradientUnits="userSpaceOnUse" x1="0" y1="43" x2="0" y2="159">
            <stop offset="0" stopColor="#fff6d8" />
            <stop offset=".24" stopColor="#f6d182" />
            <stop offset=".47" stopColor="#c98a2c" />
            <stop offset=".53" stopColor="#8a5a1c" />
            <stop offset=".6" stopColor="#e9b75a" />
            <stop offset=".8" stopColor="#fff1c4" />
            <stop offset="1" stopColor="#b67a28" />
          </linearGradient>
          <linearGradient id="cd-edge" gradientUnits="userSpaceOnUse" x1="0" y1="43" x2="0" y2="159">
            <stop offset="0" stopColor="#fffdf2" />
            <stop offset=".5" stopColor="#f1c873" />
            <stop offset="1" stopColor="#8a5a1c" />
          </linearGradient>
        </defs>
      </svg>
      <div className="cd-stage">
        <div className="cd-pool" />
        <div className="cd-track" />
        {COUNTS.map((n, i) => (
          <div key={n} className={`cd-count${n === 1 ? " cd-count--last" : ""}`} style={{ "--i": i }}>
            <Ring />
            <div className="cd-turn">
              <div className="cd-shadow">{n}</div>
              <Numeral n={n} />
            </div>
            {n === 1 && SHARDS.map((style) => <div key={style.clipPath} className="cd-shard" style={style}><Numeral n={n} /></div>)}
          </div>
        ))}
        <div className="cd-seam" />
        <div className="cd-wave" />
        {SPARKS.map((style, i) => <div key={i} className="cd-spark" style={style}><i /></div>)}
      </div>
    </div>
  );
}
