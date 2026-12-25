import { useCallback, useEffect, useRef } from "react";
import { TIMELINES } from "../openingTimeline";
import { canvasRatio, useOpeningClock } from "../useOpeningClock";
import "./Fireworks.css";

const T = TIMELINES.new_year;

const COLORS = {
  gold: [255, 188, 84],
  white: [255, 236, 200],
  rose: [255, 92, 128],
  violet: [168, 112, 255],
  teal: [64, 214, 204],
};
const HOT = [255, 246, 224];

// at: burst time, 0 = curtains start to part, 1 = exit. x, y: share of the screen.
// r: burst radius. accent: takes the owner's accent colour when there is one.
// Ordered in time, and kept clear of the valance and the side drapes; the far ones (small r) are dimmed so they read as distance.
const SHOW = [
  { at: 0.11, x: 0.5, y: 0.27, r: 0.27, kind: "peony", color: "gold", core: "white" },
  { at: 0.18, x: 0.23, y: 0.29, r: 0.31, kind: "willow", color: "gold" },
  { at: 0.21, x: 0.66, y: 0.17, r: 0.11, kind: "peony", color: "teal" },
  { at: 0.28, x: 0.77, y: 0.29, r: 0.27, kind: "peony", color: "rose", core: "gold", accent: true },
  { at: 0.34, x: 0.38, y: 0.16, r: 0.1, kind: "ring", color: "white" },
  { at: 0.4, x: 0.2, y: 0.36, r: 0.19, kind: "crackle", color: "violet", accent: true },
  { at: 0.45, x: 0.83, y: 0.37, r: 0.16, kind: "ring", color: "gold", core: "teal" },
  { at: 0.48, x: 0.56, y: 0.17, r: 0.1, kind: "peony", color: "rose", accent: true },
  { at: 0.53, x: 0.66, y: 0.25, r: 0.23, kind: "crackle", color: "gold" },
  { at: 0.59, x: 0.33, y: 0.24, r: 0.21, kind: "peony", color: "teal", core: "white", accent: true },
  // Finale
  { at: 0.67, x: 0.21, y: 0.27, r: 0.34, kind: "willow", color: "gold" },
  { at: 0.7, x: 0.78, y: 0.26, r: 0.3, kind: "peony", color: "violet", core: "gold", accent: true },
  { at: 0.72, x: 0.41, y: 0.15, r: 0.11, kind: "crackle", color: "white" },
  { at: 0.75, x: 0.85, y: 0.37, r: 0.16, kind: "ring", color: "rose", accent: true },
  { at: 0.77, x: 0.15, y: 0.37, r: 0.17, kind: "peony", color: "rose", core: "white" },
  { at: 0.8, x: 0.51, y: 0.23, r: 0.36, kind: "willow", color: "gold", core: "white" },
  { at: 0.83, x: 0.69, y: 0.18, r: 0.18, kind: "crackle", color: "white" },
];

// drag per second, gravity in burst units per second squared, life in seconds,
// tail: seconds of path drawn behind a star, cuts: pieces the tail fades over.
const KINDS = {
  peony: { stars: 112, drag: 3.3, gravity: 0.34, life: 1.5, tail: 0.26, cuts: 4, width: 2 },
  willow: { stars: 84, drag: 2.1, gravity: 0.46, life: 2.5, tail: 1.25, cuts: 9, width: 1.8, sparks: 2 },
  ring: { stars: 44, drag: 3.1, gravity: 0.3, life: 1.3, tail: 0.2, cuts: 3, width: 2.1 },
  crackle: { stars: 42, drag: 2.9, gravity: 0.32, life: 1.15, tail: 0.42, cuts: 5, width: 1.7, pops: 3 },
};
const LIVES = [0.78, 0.9, 1.04];

function seeded(seed) {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const clamp = (n) => Math.min(1, Math.max(0, n));

// Additive light cannot show a dark colour, so the accent is lifted to full brightness.
function accentRgb(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? "")) return null;
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const top = Math.max(...c);
  if (top < 24) return COLORS.white;
  return c.map((v) => Math.round((v / top) * 255 * 0.84 + 255 * 0.16));
}

function glowSprite(color, hard) {
  const size = hard ? 24 : 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  const fill = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const c = color.join(",");
  if (hard) {
    fill.addColorStop(0, "rgba(255,252,242,1)");
    fill.addColorStop(0.14, `rgba(${c},.95)`);
    fill.addColorStop(0.32, `rgba(${c},.3)`);
  } else {
    fill.addColorStop(0, `rgba(${c},.5)`);
    fill.addColorStop(0.25, `rgba(${c},.24)`);
    fill.addColorStop(0.55, `rgba(${c},.07)`);
  }
  fill.addColorStop(1, `rgba(${c},0)`);
  g.fillStyle = fill;
  g.fillRect(0, 0, size, size);
  return canvas;
}

function makeStars(kind, count, rand) {
  const tilt = 0.35 + rand() * 0.4;
  const turn = rand() * Math.PI;
  return Array.from({ length: count }, (_, i) => {
    let x, y;
    let speed = 0.93 + rand() * 0.14;
    if (kind === "ring") {
      const a = (i / count) * Math.PI * 2;
      const u = Math.cos(a), v = Math.sin(a) * tilt;
      x = u * Math.cos(turn) - v * Math.sin(turn);
      y = u * Math.sin(turn) + v * Math.cos(turn);
      speed = 0.98 + rand() * 0.04;
    } else {
      // Even points on a ball, seen from the front.
      const z = 1 - (2 * (i + 0.5)) / count;
      const a = i * 2.39996 + rand() * 0.35;
      const flat = Math.sqrt(1 - z * z);
      x = Math.cos(a) * flat;
      y = Math.sin(a) * flat;
      if (kind === "willow") speed = 0.62 + rand() * 0.42;
    }
    return { x: x * speed, y: y * speed, life: i % 3, seed: rand(), seed2: rand() };
  });
}

function buildShow(width, height, accent) {
  const small = Math.min(width, height) < 600;
  const unit = Math.min(height, width * 1.25);
  const sprites = new Map();
  const sprite = (color, hard) => {
    const key = `${color}${hard}`;
    if (!sprites.has(key)) sprites.set(key, glowSprite(color, hard));
    return sprites.get(key);
  };
  const shells = SHOW.map((s, i) => {
    const rand = seeded(i + 11);
    const kind = KINDS[s.kind];
    const far = s.r < 0.13;
    const color = (s.accent && accent) || COLORS[s.color];
    const amount = (small ? 0.5 : 1) * (far ? 0.42 : s.r < 0.22 ? 0.75 : 1);
    const part = (tint, count, reach) => ({
      css: rgb(tint), dot: sprite(tint, true), reach: s.r * unit * reach, stars: makeStars(s.kind, Math.round(count), rand),
    });
    const parts = [part(color, kind.stars * amount, 1)];
    if (s.core) parts.push(part(COLORS[s.core], kind.stars * amount * 0.36, 0.46));
    return {
      ...kind, cuts: small ? Math.ceil(kind.cuts * 0.6) : kind.cuts, parts, far, r: s.r * unit, x: s.x * width, y: s.y * height,
      at: (T.curtain + s.at * (T.exit - T.curtain)) / 1000,
      rise: far ? 0.75 : 0.95,
      fromX: (s.x + (0.5 - s.x) * 0.16 + (rand() - 0.5) * 0.05) * width,
      wave: rand() * 6.28,
      light: far ? 0.62 : 1,
      scale: (far ? 0.6 : 0.8 + s.r) * (small ? 0.85 : 1),
      glow: sprite(color, false),
      trail: Array.from({ length: Math.round((far ? 14 : 56) * (small ? 0.6 : 1)) }, () => [rand(), rand(), rand()]),
    };
  });
  return { width, height, shells, hot: sprite(HOT, true), warm: sprite(COLORS.gold, true) };
}

function dot(g, image, x, y, size, alpha) {
  if (alpha < 0.03) return;
  g.globalAlpha = alpha > 1 ? 1 : alpha;
  g.drawImage(image, x - size / 2, y - size / 2, size, size);
}

// p: 0 = launch, 1 = burst. It slows as it climbs and sways a little.
function rocketAt(shell, height, p) {
  const up = 1 - (1 - p) ** 1.9;
  const sway = Math.sin(p * 11 + shell.wave) * (1 - p) * shell.r * 0.05;
  return [shell.fromX + (shell.x - shell.fromX) * up + sway, height * 1.04 + (shell.y - height * 1.04) * up];
}

function drawRocket(g, show, s, t) {
  const since = t - (s.at - s.rise);
  const p = since / s.rise;
  for (const [a, b, c] of s.trail) {
    const born = a * 0.97;
    const age = since - born * s.rise;
    const life = 0.25 + b * 0.55;
    if (age < 0 || age > life) continue;
    const [x, y] = rocketAt(s, show.height, born);
    const left = 1 - age / life;
    dot(g, show.warm, x + (c - 0.5) * s.r * 0.42 * age, y + s.r * (0.12 * age + 0.5 * age * age), 9 * s.scale * (0.5 + left * 0.5), left * left * 0.8 * s.light);
  }
  if (p >= 1) return;
  g.strokeStyle = rgb(COLORS.gold);
  let [x0, y0] = rocketAt(s, show.height, p);
  dot(g, show.hot, x0, y0, 17 * s.scale, 0.95 * s.light);
  for (let i = 1; i <= 5; i++) {
    const [x1, y1] = rocketAt(s, show.height, Math.max(0, p - i * 0.028));
    g.globalAlpha = (1 - i / 6) * 0.75 * s.light;
    g.lineWidth = (2.3 - i * 0.3) * s.scale;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    x0 = x1;
    y0 = y1;
  }
}

// Every star of a shell shares the same drag and gravity, so its path is
// burst + direction * spread(age) + fall(age): one pair of numbers per moment.
const spread = (s, age) => 1 - Math.exp(-s.drag * age);
const fall = (s, age) => ((s.gravity * s.r) / s.drag) * (age - spread(s, age) / s.drag) * 2;

function drawBurst(g, show, s, t) {
  const age = t - s.at;
  const glow = Math.exp(-age * 3.2) * 0.75 + Math.max(0, 1 - age / s.life) * 0.22;
  const bloom = s.r * (2 + spread(s, age) * 1.5);
  dot(g, s.glow, s.x, s.y + fall(s, age), bloom, glow * s.light * clamp(age / 0.05));
  if (age < 0.3) dot(g, show.hot, s.x, s.y, s.r * (0.35 + age * 1.6), (1 - age / 0.3) ** 2 * 0.8 * s.light);

  const steps = [];
  for (let i = 0; i <= s.cuts; i++) {
    const a = Math.max(0, age - (s.tail * i) / s.cuts);
    steps.push([spread(s, a), fall(s, a)]);
  }
  for (const part of s.parts) {
    for (let k = 0; k < 3; k++) {
      const life = s.life * LIVES[k];
      if (age >= life) continue;
      const left = 1 - age / life;
      const fade = Math.min(1, left * 1.9) ** 1.4 * s.light;
      // All tails of a group go into one path per piece: a few strokes per shell.
      for (let i = 0; i < s.cuts; i++) {
        const [e0, f0] = steps[i], [e1, f1] = steps[i + 1];
        if (e0 - e1 < 1e-4) break;
        const back = 1 - i / s.cuts;
        g.beginPath();
        for (const star of part.stars) {
          if (star.life !== k) continue;
          const vx = star.x * part.reach, vy = star.y * part.reach;
          g.moveTo(s.x + vx * e0, s.y + vy * e0 + f0);
          g.lineTo(s.x + vx * e1, s.y + vy * e1 + f1);
        }
        g.lineWidth = s.width * s.scale * (0.45 + back * 0.75);
        g.strokeStyle = part.css;
        g.globalAlpha = back ** 1.5 * 0.72 * fade;
        g.stroke();
        if (age < 0.32) {
          g.strokeStyle = rgb(HOT);
          g.globalAlpha = (1 - age / 0.32) * back * 0.7 * s.light;
          g.stroke();
        }
      }
      const [e, f] = steps[0];
      const late = clamp((age / life - 0.5) * 2.5);
      for (const star of part.stars) {
        if (star.life !== k) continue;
        const twinkle = 1 - late * (0.4 - 0.4 * Math.sin(age * 14 + star.seed * 6.28));
        dot(g, part.dot, s.x + star.x * part.reach * e, s.y + star.y * part.reach * e + f,
          (s.sparks ? 7.5 : 11) * s.scale * (0.55 + 0.45 * left), fade * twinkle);
      }
    }
    if (s.sparks) drawFallingSparks(g, show, s, part, age);
    if (s.pops) drawPops(g, show, s, part, age);
  }
}

// Glitter shed along the willow's branches: it hangs where it was dropped and sinks.
function drawFallingSparks(g, show, s, part, age) {
  const every = 0.34;
  const lasts = every * s.sparks;
  for (const star of part.stars) {
    const shift = star.seed * every;
    const newest = Math.floor((age - shift) / every);
    for (let n = Math.max(0, newest - s.sparks + 1); n <= newest; n++) {
      const born = shift + n * every;
      const own = age - born;
      const left = 1 - own / lasts;
      const dim = clamp((s.life * 1.05 - born) / s.life * 1.5);
      const side = Math.sin((n + 1) * 7.3 + star.seed2 * 40);
      const e = spread(s, born);
      dot(g, show.warm, s.x + star.x * part.reach * e + side * s.r * 0.03 * own,
        s.y + star.y * part.reach * e + fall(s, born) + s.r * 0.16 * own,
        5.5 * s.scale, left * dim * (0.45 + 0.4 * star.seed2) * s.light);
    }
  }
}

// Each star ends in a few separate sparks, each lit once.
function drawPops(g, show, s, part, age) {
  for (const star of part.stars) {
    for (let n = 0; n < s.pops; n++) {
      const own = age - (0.55 + ((star.seed * 7.7 + n * 0.37) % 1) * 0.85);
      if (own < 0 || own > 0.2) continue;
      const a = star.seed2 * 6.28 + n * 2.1;
      const out = s.r * (0.03 + 0.35 * own);
      const e = spread(s, age);
      dot(g, show.hot, s.x + star.x * part.reach * e + Math.cos(a) * out,
        s.y + star.y * part.reach * e + fall(s, age) + Math.sin(a) * out,
        12 * s.scale, (1 - own / 0.2) * 0.9 * s.light);
    }
  }
}

function paint({ g, ratio, show }, ms) {
  const t = ms / 1000;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, show.width, show.height);
  g.globalCompositeOperation = "lighter";
  for (const s of show.shells) {
    if (t < s.at - s.rise || t > s.at + s.life * 1.1 + 0.7) continue;
    if (t < s.at + 0.65) drawRocket(g, show, s, t);
    if (t >= s.at) drawBurst(g, show, s, t);
  }
  g.globalAlpha = 1;
}

export default function Fireworks({ accentColor }) {
  const canvasRef = useRef(null);
  const stage = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const accent = accentRgb(accentColor);
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (!width || !height) return;
      const ratio = canvasRatio();
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      stage.current = { g: canvas.getContext("2d"), ratio, show: buildShow(width, height, accent) };
    };
    fit();
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      stage.current = null;
    };
  }, [accentColor]);

  const draw = useCallback((ms) => {
    if (stage.current) paint(stage.current, ms);
  }, []);
  useOpeningClock(canvasRef, draw, T.total);

  return <canvas ref={canvasRef} className="fw-canvas" />;
}
