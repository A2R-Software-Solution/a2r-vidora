import { useCallback, useLayoutEffect, useRef } from "react";
import { TIMELINES } from "../openingTimeline";
import { canvasRatio, useOpeningClock } from "../useOpeningClock";
import "./Curtain.css";

// Each ramp runs from the bottom of a fold to its crest.
const VELVET = {
  christmas: { ramp: ["#0d0306", "#3a0710", "#8c1220", "#d8434a"], light: "214,52,44", glow: .3 },
  new_year: { ramp: ["#07050c", "#170d24", "#2f1a45", "#644a80"], light: "112,78,150", glow: .16 },
  message: { ramp: ["#0a0807", "#1d1715", "#40312b", "#96664c"], light: "190,98,56", glow: .24 },
};
const GOLD = ["#3d2508", "#8a5a1c", "#e9b75a", "#fff1c4"];
const SHADES = 64;
const ROWS = 10;

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (v) => { const x = clamp(v); return x * x * (3 - 2 * x); };
const parting = (v) => { const x = clamp(v); const a = x ** 2.3; return a / (a + (1 - x) ** 2.5); };
// Smooth minimum: rounds the corner where loose cloth meets the gathered bunch.
const softMin = (a, b, k) => {
  if (k < .01) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * .25;
};

function shades(ramp, dim = 1) {
  const rgb = ramp.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  return Array.from({ length: SHADES }, (_, i) => {
    const at = (i / (SHADES - 1)) * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(at));
    return `rgb(${rgb[k].map((c, j) => Math.round((c + (rgb[k + 1][j] - c) * (at - k)) * dim)).join(",")})`;
  });
}
const pick = (list, v) => list[Math.round(clamp(v) * (SHADES - 1))];

const PALETTES = Object.fromEntries(Object.entries(VELVET).map(([scene, v]) => [scene, {
  ...v, front: shades(v.ramp), inner: shades(v.ramp, .68), gold: shades(GOLD, .92), innerGold: shades(GOLD, .5),
}]));

// How bright the cloth is at u (0 = outer edge, 1 = leading edge).
function foldLight(u, pleats, seed) {
  const at = u * pleats + .22 * Math.sin(u * 9 + seed);
  const wave = at * Math.PI * 2;
  const crest = .5 + .5 * Math.cos(wave);
  const each = .84 + .16 * Math.sin(Math.round(at) * 2.4 + seed);
  // The slope that faces the centre catches more light, plus a thin velvet sheen.
  return (.04 + .56 * crest ** 1.5 + .14 * Math.max(0, Math.sin(wave)) + .2 * crest ** 9) * each;
}

// Where the cloth of one drape is, for this moment. Returns x(u, row).
function drape(ms, { w, start, span, gather, over, swing }) {
  const closed = w * (.5 + over);
  const rows = Array.from({ length: ROWS + 1 }, (_, r) => {
    const y = r / ROWS;
    // The rail pulls the top; the hem follows later.
    const t = ms - start - span * .2 * y ** 1.4;
    const move = span * .82;
    const brace = smooth((ms - start + 170) / 170) * (1 - smooth(t / (move * .3)));
    const go = parting(t / move);
    const after = Math.max(0, t - move * .86) / 1000;
    const sway = Math.sin(after * 9.5) * Math.exp(-after * 4.6) * w * swing * y;
    const packed = w * gather * (1 - .13 * Math.sin(Math.PI * clamp(y * 1.1 - .05)) + .03 * y);
    const lead = closed + (packed - closed) * go + brace * w * .011 - sway;
    const billow = Math.sin(clamp(t / move) * Math.PI) * w * .006 * y;
    return { y, go, packed, lead, billow, k: Math.min(w * .14, .5 * Math.max(0, Math.min(closed - lead, lead - packed))) };
  });
  return {
    rows, closed,
    x(u, r) {
      const { y, go, packed, lead, billow, k } = rows[r];
      // Pleats stack up behind the leading edge first; the outer ones wait their turn.
      const stacked = softMin(u * closed, lead - (1 - u) * packed, k);
      const x = stacked * .74 + u * lead * .26;
      return x + billow * Math.sin(u * 17 + y * 5 + go * 6) * u * (1 - u) * 4;
    },
  };
}

function paintDrape(ctx, cloth, { w, h, right, pleats, seed, tones, trim, plain }) {
  const px = (x) => (right ? w - x : x);
  const xs = (u) => cloth.rows.map((_, r) => px(cloth.x(u, r)));
  // Wide pleats need more strips than gathered ones.
  const width = Math.max(cloth.rows[0].lead, cloth.rows[ROWS].lead);
  const strips = Math.round(clamp(width / 4.6, 44, 190));
  const yOf = (r) => (r / ROWS) * h;
  const lap = right ? -1.3 : 1.3;
  const bandTop = h * .945, bandFor = Math.max(4, h * .012);
  // Gathered pleats merge into a few uneven folds, rounded like one bundle.
  const bunched = smooth((cloth.rows[ROWS >> 1].go - .55) / .45);
  const lightAt = (u) => {
    const loose = foldLight(u, pleats, seed);
    if (!bunched) return loose;
    const merged = foldLight(u + .05 * Math.sin(u * 13 + seed), pleats * .5, seed + 2) * (.5 + .62 * Math.sin(Math.PI * (.12 + u * .8)));
    return loose + (loose * .22 + merged * 1.15 - loose) * bunched;
  };
  const hemAt = bandTop / h * ROWS - (ROWS - 1);
  const atHem = (x) => x[ROWS - 1] + (x[ROWS] - x[ROWS - 1]) * hemAt;
  let left = xs(0);
  for (let i = 0; i < strips; i++) {
    const next = xs((i + 1) / strips);
    const light = lightAt((i + .5) / strips);
    ctx.fillStyle = pick(tones, light);
    ctx.beginPath();
    ctx.moveTo(left[0], 0);
    for (let r = 1; r <= ROWS; r++) ctx.lineTo(left[r], yOf(r));
    for (let r = ROWS; r >= 0; r--) ctx.lineTo(next[r] + lap, yOf(r));
    ctx.fill();
    // Gold braid near the hem, lit by the same folds and dipping with them.
    const a = atHem(left), b = atHem(next) + (i < strips - 1 ? lap : 0), y = bandTop + light * h * .009;
    ctx.fillStyle = pick(trim, .1 + light * .85);
    ctx.fillRect(Math.min(a, b), y, Math.abs(b - a), bandFor);
    if (!plain) ctx.fillRect(Math.min(a, b), y + bandFor * 1.5, Math.abs(b - a), Math.max(1, bandFor * .25));
    left = next;
  }
  return left;
}

function strokeEdge(ctx, edge, h, layers) {
  ctx.beginPath();
  edge.forEach((x, r) => (r ? ctx.lineTo(x, (r / ROWS) * h) : ctx.moveTo(x, 0)));
  for (const [color, width] of layers) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); }
}
// Stacked wide strokes stand in for a blur, which is slow on phones.
const softShadow = (size, alpha) => Array.from({ length: 7 }, (_, i) => [`rgba(3,3,9,${alpha})`, size * (1 - i / 7.4) * 2]);

function paintCurtains(ctx, w, h, ms, scene) {
  const { curtain, curtainFor } = TIMELINES[scene];
  const look = PALETTES[scene];
  const phone = w < 640;
  const pleats = phone ? 5 : 8;
  const front = drape(ms, { w, start: curtain, span: curtainFor, gather: phone ? .04 : .062, over: .003, swing: .014 });
  const inner = drape(ms, { w, start: curtain + curtainFor * .16, span: curtainFor * .98, gather: phone ? .055 : .084, over: .012, swing: .01 });
  const opening = clamp((ms - curtain) / curtainFor);
  const blur = Math.min(w, h) * .055;
  const inside = [], outside = [];

  ctx.clearRect(0, 0, w, h);
  if (opening > 0) {
    for (const right of [true, false]) inside.push(paintDrape(ctx, inner, { w, h, right, pleats: pleats + 1, seed: 4, tones: look.inner, trim: look.innerGold, plain: true }));
    // The front drape's shadow falls on the inner one only.
    ctx.globalCompositeOperation = "source-atop";
    for (const right of [true, false]) strokeEdge(ctx, front.rows.map((_, r) => (right ? w - front.x(1, r) : front.x(1, r))), h, softShadow(blur, .125));
    ctx.globalCompositeOperation = "source-over";
  }
  for (const right of [true, false]) {
    const edge = paintDrape(ctx, front, { w, h, right, pleats, seed: 1, tones: look.front, trim: look.gold });
    outside.push(edge);
    const trim = clamp(w * .0032, 2, 5);
    // The countdown sits on this seam, so keep its gold low until the cloth moves.
    if (scene === "new_year") ctx.globalAlpha = .22 + .78 * smooth(opening * 5);
    strokeEdge(ctx, edge, h, [[look.gold[14], trim * 1.7], [look.gold[34], trim], [look.gold[50], trim * .3]]);
    ctx.globalAlpha = 1;
  }

  // Light on the cloth only: a pool while closed, dark corners, shade from the valance.
  ctx.globalCompositeOperation = "source-atop";
  const pool = ctx.createRadialGradient(w / 2, h * .44, 0, w / 2, h * .44, Math.max(w * .56, h * .6));
  const shut = 1 - smooth(opening * 1.6);
  pool.addColorStop(0, `rgba(${look.light},${look.glow * shut})`);
  pool.addColorStop(.32, `rgba(${look.light},${look.glow * .4 * shut})`);
  pool.addColorStop(.55, "rgba(4,3,9,.12)");
  pool.addColorStop(1, `rgba(4,3,9,${.2 + .52 * shut})`);
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, w, h);
  const fall = ctx.createLinearGradient(0, 0, 0, h);
  fall.addColorStop(0, "rgba(3,3,8,.85)");
  fall.addColorStop(.2, "rgba(3,3,8,.12)");
  fall.addColorStop(.7, "rgba(3,3,8,0)");
  fall.addColorStop(1, "rgba(3,3,8,.28)");
  ctx.fillStyle = fall;
  ctx.fillRect(0, 0, w, h);

  // Behind everything: the shadow the curtains cast on the scene.
  ctx.globalCompositeOperation = "destination-over";
  for (const edge of inside) strokeEdge(ctx, edge, h, softShadow(blur, .09));
  ctx.globalCompositeOperation = "source-over";
}

// The valance is painted once; CSS lifts it.
function paintValance(ctx, w, h, scene) {
  const look = PALETTES[scene];
  const swags = w < 640 ? 3 : 7;
  const each = w / swags;
  const drop = h * .125, fringe = h * .02, rise = h * .05;
  const sagTo = drop - fringe - rise;
  const swag = (i, depth) => {
    const x = i * each;
    ctx.beginPath();
    ctx.moveTo(x - 1, 0);
    ctx.lineTo(x - 1, rise);
    ctx.bezierCurveTo(x + each * .2, rise + depth * 1.333, x + each * .8, rise + depth * 1.333, x + each + 1, rise);
    ctx.lineTo(x + each + 1, 0);
    ctx.closePath();
  };
  const curveAt = (s) => rise + sagTo * 4 * s * (1 - s);

  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.shadowColor = "rgba(2,2,8,.8)";
  ctx.shadowBlur = h * .03;
  ctx.shadowOffsetY = h * .012;
  ctx.fillStyle = look.front[4];
  ctx.beginPath();
  ctx.moveTo(-40, -40);
  for (let i = 0; i < swags; i++) for (let s = 0; s <= 1; s += .05) ctx.lineTo((i + s) * each, curveAt(s) + fringe * .7);
  ctx.lineTo(w + 40, rise);
  ctx.lineTo(w + 40, -40);
  ctx.fill();
  ctx.restore();

  for (let i = 0; i < swags; i++) {
    // Fringe threads hang from the curve, then the cloth covers their tops.
    const threads = Math.round(each / 3);
    for (let n = 0; n <= threads; n++) {
      const s = n / threads;
      const x = (i + s) * each, y = curveAt(s);
      ctx.strokeStyle = pick(look.gold, .3 + .3 * Math.sin(n * 1.9) ** 2 + .25 * Math.sin(Math.PI * s));
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(x, y - 2);
      ctx.lineTo(x, y + fringe * (.9 + .1 * Math.sin(n * 2.7)));
      ctx.stroke();
    }
    const steps = 40;
    for (let n = 0; n < steps; n++) {
      const d = 1 - n / steps;
      const fold = .5 + .5 * Math.cos(d ** 1.25 * Math.PI * 2 * 3.5);
      swag(i, sagTo * (d * 1.6 - .6));
      ctx.fillStyle = pick(look.front, (.08 + .6 * fold ** 1.5 + .12 * fold ** 8) * (.45 + .55 * d));
      ctx.fill();
    }
    for (const [tone, width] of [[14, .42], [38, .26], [56, .08]]) {
      ctx.beginPath();
      for (let s = 0; s <= 1.001; s += .04) ctx.lineTo((i + s) * each, curveAt(s));
      ctx.strokeStyle = look.gold[tone];
      ctx.lineWidth = fringe * width;
      ctx.stroke();
    }
  }
  // Ends of each swag fall into shade, so they read as separate pieces.
  ctx.globalCompositeOperation = "source-atop";
  for (let i = 0; i <= swags; i++) {
    const shade = ctx.createLinearGradient((i - .22) * each, 0, (i + .22) * each, 0);
    shade.addColorStop(0, "rgba(3,3,8,0)");
    shade.addColorStop(.5, "rgba(3,3,8,.6)");
    shade.addColorStop(1, "rgba(3,3,8,0)");
    ctx.fillStyle = shade;
    ctx.fillRect((i - .22) * each, 0, each * .44, h);
  }
  ctx.globalCompositeOperation = "source-over";
  // A tassel hides each join.
  const size = h * .011;
  for (let i = 0; i <= swags; i++) {
    const x = i * each;
    const metal = ctx.createLinearGradient(x - size, 0, x + size, 0);
    [14, 40, 56, 34, 10].forEach((tone, n) => metal.addColorStop(n / 4, look.gold[tone]));
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.moveTo(x - size * .5, rise + size);
    ctx.lineTo(x + size * .5, rise + size);
    ctx.lineTo(x + size * .95, rise + size * 4.4);
    ctx.quadraticCurveTo(x, rise + size * 4.9, x - size * .95, rise + size * 4.4);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, rise + size * .3, size, 0, Math.PI * 2);
    ctx.fill();
  }
}

export default function Curtain({ scene }) {
  const clothRef = useRef(null);
  const valanceRef = useRef(null);
  const sizeRef = useRef({ w: 0, h: 0, ratio: 1 });
  const drawnRef = useRef(-1);
  const { curtain, curtainFor, total } = TIMELINES[scene];

  const draw = useCallback((ms) => {
    const { w, h, ratio } = sizeRef.current;
    // Nothing moves before the brace or after the settle, so paint those once.
    const at = clamp(ms, curtain - 180, curtain + curtainFor * 1.2 + 1000);
    if (!w || at === drawnRef.current) return;
    drawnRef.current = at;
    const ctx = clothRef.current.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintCurtains(ctx, w, h, at, scene);
  }, [scene, curtain, curtainFor]);

  // Before the first paint, so the scene never shows through.
  useLayoutEffect(() => {
    const cloth = clothRef.current, valance = valanceRef.current;
    const resize = () => {
      const w = cloth.clientWidth, h = cloth.clientHeight;
      const ratio = canvasRatio();
      sizeRef.current = { w, h, ratio };
      cloth.width = Math.round(w * ratio);
      cloth.height = Math.round(h * ratio);
      valance.width = cloth.width;
      valance.height = Math.round(h * .2 * ratio);
      const ctx = valance.getContext("2d");
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      paintValance(ctx, w, h, scene);
      const last = drawnRef.current;
      drawnRef.current = -1;
      draw(Math.max(0, last));
    };
    resize();
    window.addEventListener("resize", resize);
    // A canvas that lost its graphics memory comes back empty.
    for (const canvas of [cloth, valance]) canvas.addEventListener("contextrestored", resize);
    return () => {
      window.removeEventListener("resize", resize);
      for (const canvas of [cloth, valance]) canvas.removeEventListener("contextrestored", resize);
    };
  }, [scene, draw]);

  useOpeningClock(clothRef, draw, total);

  return (
    <>
      <canvas ref={clothRef} className="cu-cloth" />
      <canvas ref={valanceRef} className="cu-valance" />
    </>
  );
}
