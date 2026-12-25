import { useCallback, useEffect, useRef } from "react";
import { TIMELINES } from "../openingTimeline";
import { canvasRatio, useOpeningClock } from "../useOpeningClock";
import "./Santa.css";

// Santa's sleigh. The leader follows a curved route; every other part follows the
// same route a fixed distance behind, so the train bends along it like a ribbon.
// Parts are drawn in their own units facing right, scaled by depth along the route.

const TAU = Math.PI * 2;
// Where the leader is and when: x and y as shares of the screen, depth scale, ms.
const ROUTE = [
  [-0.36, 0.52, 0.26, 200],
  [-0.03, 0.635, 0.32, 820],
  [0.17, 0.6, 0.4, 1230],
  [0.315, 0.42, 0.5, 1620],
  [0.43, 0.245, 0.6, 2020],
  [0.55, 0.205, 0.7, 2420],
  [0.655, 0.275, 0.84, 2800],
  [0.75, 0.36, 1, 3130],
  [0.86, 0.29, 1.2, 3500],
  [0.98, 0.09, 1.5, 3880],
  [1.2, -0.25, 1.9, 4220],
  [1.75, -0.95, 2.5, 4700],
];
const DEER = [0, 64, 128, 192]; // how far behind the leader each one runs
const SLEIGH = 284;
const DUST = 460;
const DUST_FROM = 700;
const DUST_TO = 4700;

const rand = (n) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const spline = (a, b, c, d, t) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

// Samples the route for this screen size. `at` is the distance along it measured
// in the parts' own units, so spacing shrinks and grows with depth.
function buildRoute(W, H) {
  const base = (W + H) / 1580;
  // A tall screen would make the climbs almost vertical, so flatten them there.
  const rise = clamp((W / H) * 0.55 + 0.22, 0.44, 1);
  const pts = ROUTE.map(([x, y, s, t]) => [x * W, (0.2 + (y - 0.2) * rise) * H, s * base, t]);
  const points = [];
  const marks = [0];
  for (let i = 0; i < pts.length - 1; i++) {
    const p = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)]];
    for (let k = i ? 1 : 0; k <= 60; k++) {
      const [x, y, s] = [0, 1, 2].map((n) => spline(p[0][n], p[1][n], p[2][n], p[3][n], k / 60));
      const last = points[points.length - 1];
      points.push({ x, y, s, at: last ? last.at + Math.hypot(x - last.x, y - last.y) / ((s + last.s) / 2) : 0 });
    }
    marks.push(points[points.length - 1].at);
  }
  return { points, marks, times: pts.map((p) => p[3]) };
}

// Distance travelled by the leader at ms: a monotone curve through the marks, so
// speed changes smoothly and it never backs up.
function travelled({ marks, times }, ms) {
  const last = times.length - 1;
  const t = clamp(ms, times[0], times[last]);
  let i = 0;
  while (i < last - 1 && t > times[i + 1]) i++;
  const slope = (n) => (marks[n + 1] - marks[n]) / (times[n + 1] - times[n]);
  const tangent = (n) => {
    if (n === 0) return slope(0);
    if (n === last) return slope(last - 1);
    const [a, b] = [slope(n - 1), slope(n)];
    return (2 * a * b) / (a + b);
  };
  const h = times[i + 1] - times[i];
  const u = (t - times[i]) / h;
  return marks[i] * (1 + 2 * u) * (1 - u) ** 2 + tangent(i) * h * u * (1 - u) ** 2
    + marks[i + 1] * u * u * (3 - 2 * u) + tangent(i + 1) * h * u * u * (u - 1);
}

function pointAt({ points }, at) {
  const end = points.length - 1;
  if (at <= 0) return { ...points[0], x: points[0].x + at * points[0].s };
  let lo = 0;
  let hi = end;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid].at > at) hi = mid; else lo = mid; }
  const [a, b] = [points[lo], points[hi]];
  const u = clamp((at - a.at) / (b.at - a.at), 0, 1);
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, s: a.s + (b.s - a.s) * u };
}

// A part's place and tilt: the tilt is the line between its two ends on the route.
function pose(route, at, half, bob, rock) {
  const p = pointAt(route, at);
  const front = pointAt(route, at + half);
  const back = pointAt(route, at - half);
  const angle = Math.atan2(front.y - back.y, front.x - back.x) + rock;
  return { x: p.x - Math.sin(angle) * bob * p.s, y: p.y + Math.cos(angle) * bob * p.s, s: p.s, cos: Math.cos(angle), sin: Math.sin(angle) };
}
const toWorld = (p, x, y) => [p.x + (x * p.cos - y * p.sin) * p.s, p.y + (x * p.sin + y * p.cos) * p.s];

// ---------- drawings ----------
const art = () => {
  const p = (d) => new Path2D(d);
  return {
    deer: p("M-19-6C-13-10-4-8 4-8.6C10-9 13-13 15.5-18.5C17.5-23.5 20-27 24-27.3C28-27.4 31-25.4 34-22.6C36-21 37.6-20 37.4-18.4C37-16.8 35-16.6 33-17C30-17.4 28-17.4 26.4-16.4C24.6-11 23.4-5 20 .6C17 5.4 11 6.4 5 5C-2 3.2-6 2.6-10 4.4C-15 6.6-20 4.4-21-.4C-21.4-3-20.6-5-19-6Z"),
    deerRim: p("M-20.6-2C-20.4-4.6-19.6-5.8-18-6.6C-12-9.8-4-7.8 4-8.4C10-8.9 13-13 15.5-18.5C17.5-23.5 20-27 24-27.1C28-27.2 31-25.2 34-22.4"),
    tail: p("M-19-5C-23-6-26-9.5-25.4-12.4C-22-12.4-18.6-9.6-17.4-6.6Z"),
    ear: p("M22-25.6C18.4-25 15.2-24.6 14.4-27.4C16.6-30.4 20.6-29.4 23-27Z"),
    antler: p("M23.4-27C20-31 15.4-34 14.6-39.4C14-43.6 16.4-47.4 19.8-49.6M15-36.8C11.4-37.6 9-40.4 8.6-44M14.7-41.4C18-41.6 21.4-43 23-46M20.4-30C23.4-31.4 26-34 26.6-37"),
    collar: p("M14.6-14.6C17.6-11.4 21.4-9.6 24.6-9.8"),
    girth: p("M1-8.4C3-4 3 1 1.6 4.4"),
    hull: p("M-46-31C-40-35-34-31-32.4-23C-30-12-21-10.6-9-10.6L7-10.6C18-10.6 23-15 25.4-23C27.4-30 33-33.6 38.6-31C43.6-28.4 43.4-21.4 38.4-20.6C36.6-20.4 35.4-21.6 35.4-23C40-8 33 9 15 10.6L-21 10.6C-39 9.6-45-9-46-31Z"),
    hullRim: p("M-46-31C-40-35-34-31-32.4-23C-30-12-21-10.6-9-10.6L7-10.6C18-10.6 23-15 25.4-23C27.4-30 33-33.6 38.6-31C43.6-28.4 43.4-21.4 38.4-20.6C36.6-20.4 35.4-21.6 35.4-23"),
    scroll: p("M-37-13C-34 0-26 5-14 5L10 5C22 5 30-2 32-12M-20-3C-14-7-8-3-11 0C-13 2-16 0-15-2M8-3C2-7-4-3-1 0C1 2 4 0 3-2"),
    runner: p("M-46 21L22 21C39 21 49 13 48 3C47.4-3 39.6-3 40 2.6C40.2 5 42.6 5.6 43.8 4M-27 10L-29 21M-4 10.6L-4 21M17 10L19 21"),
    sack: p("M-36-13C-46-28-42-46-29-49C-30-52-32-55-31-57C-28-56-25-57-22-56C-22-54-23.6-51-24-49C-12-46-8-28-14-12Z"),
    sackRim: p("M-41-26C-42-38-37-47-29-49C-30-52-32-55-31-57C-28-56-25-57-22-56C-22-54-23.6-51-24-49C-19-47.6-16-44-14-39"),
    gift: p("M-22-53L-11-57L-7-46L-18-42Z"),
    coat: p("M-13-9C-15-24-10-36 1-37C11-37 16-26 16-9Z"),
    coatRim: p("M-12.6-15C-13-27-8-36 1-37"),
    arm: p("M2-32C9-33 14-28 22-25.4C24.6-24.6 24.4-20 21.6-20C14-19.6 6-21 1-25Z"),
    cuff: p("M18.6-26.8L20.8-26.2L20-19.6L17.4-19.8Z"),
    beard: p("M-2-42C-3-35 0-28 7-26.6C13-28 15.6-34 14-41.4C10-38.6 6-39.4 3-42Z"),
    face: p("M-3-45C-3-51 13-52 13.6-44.6C16-44 16-41.4 13.6-41.2C11-38.6 3-38-1-41Z"),
  };
};

let shared;
function drawings(ctx) {
  if (shared) return shared;
  const fade = (y0, y1, ...stops) => {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
    return g;
  };
  // Soft round glows, drawn once and stamped. Kept off the graphics card, which can
  // drop its canvases when short of memory and would leave these blank.
  const glow = (...stops) => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d", { willReadFrequently: true });
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    stops.forEach(([at, color]) => r.addColorStop(at, color));
    g.fillStyle = r;
    g.fillRect(0, 0, 64, 64);
    return c;
  };
  const star = glow([0, "rgba(255,250,225,1)"], [0.12, "rgba(255,226,150,.9)"], [0.3, "rgba(240,180,80,.22)"], [1, "rgba(230,150,50,0)"]);
  const s = star.getContext("2d");
  s.fillStyle = "rgba(255,240,195,.9)";
  s.fill(new Path2D("M32 4L33.4 30.6L60 32L33.4 33.4L32 60L30.6 33.4L4 32L30.6 30.6Z"));
  shared = {
    ...art(),
    coatDeer: fade(-28, 8, "#8d6350", "#523639", "#22151f"),
    hullFill: fade(-32, 11, "#a01c30", "#6a1022", "#26060f"),
    gold: fade(-34, 22, "#fff1c4", "#e9b75a", "#b67a28"),
    sackFill: fade(-56, -10, "#6e4c34", "#36221f", "#170e14"),
    santaFill: fade(-38, -8, "#c02438", "#6a1020"),
    dust: glow([0, "rgba(255,246,214,1)"], [0.16, "rgba(255,214,130,.85)"], [0.45, "rgba(233,160,70,.2)"], [1, "rgba(220,140,40,0)"]),
    haze: glow([0, "rgba(255,206,120,.55)"], [0.5, "rgba(233,160,80,.16)"], [1, "rgba(220,140,40,0)"]),
    nose: glow([0, "rgba(255,170,150,1)"], [0.14, "rgba(255,60,50,.85)"], [0.4, "rgba(255,40,40,.25)"], [1, "rgba(255,30,30,0)"]),
    star,
  };
  return shared;
}

// A tapering two-part leg. Angles are from straight down, forwards positive.
function leg(ctx, x, y, a, b, upper, lower, width) {
  const kx = x + Math.sin(a) * upper;
  const ky = y + Math.cos(a) * upper;
  const hx = kx + Math.sin(b) * lower;
  const hy = ky + Math.cos(b) * lower;
  const [ux, uy] = [Math.cos(a), -Math.sin(a)];
  const [lx, ly] = [Math.cos(b), -Math.sin(b)];
  ctx.beginPath();
  ctx.moveTo(x + ux * width, y + uy * width);
  ctx.quadraticCurveTo(kx + ux * width * 0.6, ky + uy * width * 0.6, kx + lx * 1.35, ky + ly * 1.35);
  ctx.lineTo(hx + lx * 1.1, hy + ly * 1.1);
  ctx.lineTo(hx + lx * 1.9 + Math.sin(b) * 2.6, hy + ly * 1.9 + Math.cos(b) * 2.6);
  ctx.lineTo(hx - lx * 1.2 + Math.sin(b) * 2.6, hy - ly * 1.2 + Math.cos(b) * 2.6);
  ctx.lineTo(hx - lx * 1, hy - ly * 1);
  ctx.lineTo(kx - lx * 1.35, ky - ly * 1.35);
  ctx.quadraticCurveTo(kx - ux * width * 0.7, ky - uy * width * 0.7, x - ux * width, y - uy * width);
  ctx.fill();
}

function gallop(ctx, phase, far) {
  const lag = far ? 0.7 : 0;
  const front = phase - lag;
  const hind = phase + Math.PI * 0.95 - lag;
  const fa = 0.42 + 0.8 * Math.sin(front);
  const ha = -0.34 + 0.72 * Math.sin(hind);
  leg(ctx, 14, 0, fa, fa - 0.2 - 1.15 * Math.max(0, Math.cos(front)), 11, 13, 3.4);
  leg(ctx, -15, 0, ha + 0.12, ha - 0.3 - 0.75 * Math.max(0, Math.cos(hind)), 12, 14, 4.6);
}

function drawDeer(ctx, d, phase, leader) {
  ctx.fillStyle = "#2a1a22";
  gallop(ctx, phase, true);
  ctx.strokeStyle = "#5d463c";
  ctx.lineWidth = 1.5;
  ctx.save();
  ctx.translate(3, 0.6);
  ctx.stroke(d.antler);
  ctx.restore();
  ctx.fillStyle = d.coatDeer;
  ctx.fill(d.tail);
  gallop(ctx, phase, false);
  ctx.fill(d.deer);
  ctx.fill(d.ear);
  ctx.strokeStyle = "#a98a68";
  ctx.lineWidth = 1.8;
  ctx.stroke(d.antler);
  ctx.strokeStyle = "rgba(226,236,255,.8)";
  ctx.lineWidth = 0.9;
  ctx.stroke(d.deerRim);
  ctx.strokeStyle = "#a51d31";
  ctx.lineWidth = 2.8;
  ctx.stroke(d.collar);
  ctx.stroke(d.girth);
  ctx.fillStyle = "#f3cf7c";
  ctx.beginPath();
  ctx.arc(23.4, -7.6, 1.7, 0, TAU);
  ctx.fill();
  if (leader) {
    ctx.fillStyle = "#ff4a3d";
    ctx.beginPath();
    ctx.arc(37, -18.8, 2.3, 0, TAU);
    ctx.fill();
  }
}

function drawSleigh(ctx, d, ms) {
  ctx.strokeStyle = d.gold;
  ctx.lineWidth = 2.6;
  ctx.stroke(d.runner);
  ctx.fillStyle = "#7d2032";
  ctx.fill(d.gift);
  ctx.strokeStyle = "#e9b75a";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-16.5, -55);
  ctx.lineTo(-12.5, -44);
  ctx.stroke();
  ctx.fillStyle = d.sackFill;
  ctx.fill(d.sack);
  ctx.strokeStyle = "rgba(232,238,255,.6)";
  ctx.lineWidth = 0.9;
  ctx.stroke(d.sackRim);
  ctx.strokeStyle = "#e9b75a";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-30, -49.4);
  ctx.lineTo(-23.4, -49.4);
  ctx.stroke();

  ctx.save();
  ctx.translate(0, Math.sin(ms * 0.011) * 0.8);
  ctx.fillStyle = d.santaFill;
  ctx.fill(d.coat);
  ctx.strokeStyle = "rgba(255,226,220,.65)";
  ctx.lineWidth = 0.9;
  ctx.stroke(d.coatRim);
  ctx.fillStyle = "#e0a583";
  ctx.fill(d.face);
  ctx.fillStyle = "#f1f2f8";
  ctx.fill(d.beard);
  // The hat streams behind him and flutters.
  const w = Math.sin(ms * 0.013) * 2.2;
  const w2 = Math.sin(ms * 0.013 - 0.9) * 3.4;
  ctx.fillStyle = "#c4263a";
  ctx.beginPath();
  ctx.moveTo(-3.6, -46.6);
  ctx.bezierCurveTo(-3, -56, 2, -61, 6, -60.4);
  ctx.bezierCurveTo(11, -59, 13.4, -54, 13.4, -48.6);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(6, -60.4);
  ctx.bezierCurveTo(-2, -64 + w * 0.4, -8, -61 + w, -14, -57 + w2);
  ctx.bezierCurveTo(-9, -56 + w, -5, -54, -1, -50);
  ctx.lineTo(8, -55);
  ctx.fill();
  ctx.fillStyle = "#fbf7f0";
  ctx.beginPath();
  ctx.arc(-15, -56 + w2, 3.1, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = "#fbf7f0";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-3, -46.4);
  ctx.quadraticCurveTo(6, -50.4, 13.6, -47.6);
  ctx.stroke();
  ctx.fillStyle = "#9c1a2d";
  ctx.fill(d.arm);
  ctx.fillStyle = "#fbf7f0";
  ctx.fill(d.cuff);
  ctx.restore();

  ctx.fillStyle = d.hullFill;
  ctx.fill(d.hull);
  ctx.strokeStyle = "rgba(233,183,90,.55)";
  ctx.lineWidth = 1.1;
  ctx.stroke(d.scroll);
  ctx.strokeStyle = d.gold;
  ctx.lineWidth = 2;
  ctx.stroke(d.hullRim);
}

function strap(ctx, points, sag) {
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (!i) { ctx.moveTo(x, y); return; }
    const [px, py] = points[i - 1];
    ctx.quadraticCurveTo((px + x) / 2, (py + y) / 2 + sag * Math.hypot(x - px, y - py), x, y);
  });
  ctx.stroke();
}

function setUp(canvas) {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const ratio = canvasRatio();
  canvas.width = Math.round(W * ratio);
  canvas.height = Math.round(H * ratio);
  const ctx = canvas.getContext("2d");
  ctx.lineCap = ctx.lineJoin = "round";
  const route = buildRoute(W, H);
  // Each grain is left where the runners were at the moment it was born.
  const dust = Array.from({ length: DUST }, (_, i) => {
    const born = DUST_FROM + ((i + rand(i)) / DUST) * (DUST_TO - DUST_FROM);
    const p = pointAt(route, travelled(route, born) - SLEIGH - 40 + rand(i + 900) * 50);
    const q = 0.55 + 0.45 * Math.min(p.s, 1.6);
    return {
      born, life: 900 + rand(i + 300) * 1100, star: i % 7 === 0,
      x: p.x + (rand(i + 500) - 0.5) * 22 * p.s, y: p.y + (12 + (rand(i + 700) - 0.5) * 26) * p.s,
      dx: (rand(i + 1100) - 0.65) * 30 * q, dy: (22 + rand(i + 1300) * 46) * q,
      size: (4 + rand(i + 1500) ** 2 * 10) * q, twinkle: rand(i + 1700) * TAU,
    };
  });
  return { ctx, W, H, ratio, route, dust };
}

function paint({ ctx, W, H, ratio, route, dust }, ms) {
  const d = drawings(ctx);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const head = travelled(route, ms);
  const stamp = (img, x, y, size, alpha) => { ctx.globalAlpha = alpha; ctx.drawImage(img, x - size / 2, y - size / 2, size, size); };

  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < 26; i++) {
    const p = pointAt(route, travelled(route, ms - i * 26) - SLEIGH - 20);
    stamp(d.haze, p.x, p.y + (8 + i * 0.5) * p.s, (70 - i) * p.s, 0.3 * (1 - i / 26) ** 1.5);
  }
  for (const g of dust) {
    const age = (ms - g.born) / g.life;
    if (age <= 0 || age >= 1) continue;
    const fall = age * (0.45 + 0.55 * age);
    const alpha = Math.min(1, age * 10) * (1 - age) ** 1.3 * (0.72 + 0.28 * Math.sin(ms * 0.012 + g.twinkle));
    stamp(g.star ? d.star : d.dust, g.x + g.dx * age, g.y + g.dy * fall, g.size * (g.star ? 2.3 : 1.25), alpha);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;

  // The sleigh tilts a moment after the team does, like a towed weight.
  const sleigh = pose(route, head - SLEIGH - 5, 46, Math.sin(ms * 0.0055) * 1.6, Math.sin(ms * 0.0048) * 0.035);
  const team = DEER.map((behind, i) => {
    const phase = ms * 0.0145 - i * 1.35;
    return { phase, ...pose(route, head - behind, 24, Math.sin(phase + 0.6) * 2.4, Math.sin(phase) * 0.06) };
  });
  const place = (p) => ctx.setTransform(p.cos * p.s * ratio, p.sin * p.s * ratio, -p.sin * p.s * ratio, p.cos * p.s * ratio, p.x * ratio, p.y * ratio);

  const back = [...team].reverse();
  ctx.lineWidth = Math.max(0.8, 1.3 * sleigh.s);
  ctx.strokeStyle = "#8a5a2c";
  strap(ctx, [toWorld(sleigh, 42, 0), ...back.map((p) => toWorld(p, 2, 1))], 0.05);

  place(sleigh);
  drawSleigh(ctx, d, ms);
  back.forEach((p, i) => { place(p); drawDeer(ctx, d, p.phase, i === back.length - 1); });

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineWidth = Math.max(0.9, 1.2 * sleigh.s);
  ctx.strokeStyle = "#d9a04c";
  strap(ctx, [toWorld(sleigh, 23, -22.5), ...back.map((p) => toWorld(p, 15.5, -13))], 0.07 + 0.02 * Math.sin(ms * 0.009));

  const [nx, ny] = toWorld(team[0], 37, -18.8);
  ctx.globalCompositeOperation = "lighter";
  stamp(d.nose, nx, ny, 40 * team[0].s, 0.8 + 0.15 * Math.sin(ms * 0.006));
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
}

export default function Santa() {
  const canvasRef = useRef(null);
  const sceneRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const reset = () => { sceneRef.current = setUp(canvas); };
    reset();
    window.addEventListener("resize", reset);
    canvas.addEventListener("contextrestored", reset);
    return () => {
      window.removeEventListener("resize", reset);
      canvas.removeEventListener("contextrestored", reset);
    };
  }, []);

  const draw = useCallback((ms) => paint(sceneRef.current, ms), []);
  useOpeningClock(canvasRef, draw, TIMELINES.christmas.total);

  return <canvas ref={canvasRef} className="sa-canvas" />;
}
