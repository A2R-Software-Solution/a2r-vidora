import { useCallback, useEffect, useRef } from "react";
import { TIMELINES } from "../openingTimeline";
import { canvasRatio, useOpeningClock } from "../useOpeningClock";
import { art } from "./art";

// Santa's sleigh and three reindeer, drawn on a canvas from the design's parts.
// The leader follows ROUTE and the others follow the same line behind it.
// Numbers are in units of the 1600 x 900 stage.
const T = TIMELINES.christmas;

const ROUTE = [
  [2900, 470], [2290, 482], [1804, 467], [1560, 425], [1370, 350], [1190, 274], [1010, 222], [823, 189], [678, 161], [536, 123],
  [380, 58], [190, -60], [-60, -260], [-420, -560],
];
const STOP = 9; // where the leader slows down, in ROUTE
const TEAM = [{ behind: 0, pose: 0, head: "deer-head-red" }, { behind: 147, pose: 2, head: "deer-head" }, { behind: 294, pose: 1, head: "deer-head" }];
const SLEIGH = 483;
const DRIFT = 26; // units it still moves while it hovers

// A gallop of four poses. Angles in degrees; hip and knee per leg.
const POSE_MS = 140;
const RIG = [[2.1, -3.8, 3], [-2.1, 2.3, -3], [-0.7, 3.1, -1], [2.9, -1.4, 4]]; // x, y, angle
const HIND = { x: 45.9, y: 72.4 }, FRONT = { x: 43.2, y: 69.1 };
const LEGS = {
  hindfar: { x: 133.9, y: 130.7, knee: HIND, hip: [-44, -4, 36, -24], bend: [0, 56, 14, 18] },
  frontfar: { x: 68, y: 140.4, knee: FRONT, hip: [46, -8, -22, 52], bend: [0, 12, -44, -58] },
  hindnear: { x: 140.4, y: 129.6, knee: HIND, hip: [-62, -24, 22, -8], bend: [0, 36, 20, 12] },
  frontnear: { x: 74.5, y: 142.6, knee: FRONT, hip: [66, 18, -36, 34], bend: [0, 4, -20, -94] },
};
const DEER = ["deer-back", "hindfar", "frontfar", "deer-torso", "hindnear", "deer-muscle", "frontnear", "deer-neck"];
const DEER_SIZE = [172.8, 178.2], SLEIGH_SIZE = [243.6, 191.4];
const DEER_REIN = [98, 127], SLEIGH_REIN = [79, 110]; // where the reins are tied

const PARTS = ["trail", "deer-head", "deer-head-red", ...DEER.filter((n) => n.startsWith("deer")),
  ...Object.keys(LEGS).flatMap((leg) => [`deer-${leg}-upper`, `deer-${leg}-lower`]),
  ...["sack", "wave", "body", "rein", "sleigh"].map((n) => `santa-${n}`)];

const rad = (degrees) => (degrees * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rand = (n) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
const spline = (a, b, c, d, t) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

// The route as points with their distance along it. `stop` is the distance at STOP.
const LINE = (() => {
  const points = [];
  let stop = 0;
  for (let i = 0; i < ROUTE.length - 1; i += 1) {
    const [a, b, c, d] = [ROUTE[Math.max(0, i - 1)], ROUTE[i], ROUTE[i + 1], ROUTE[Math.min(ROUTE.length - 1, i + 2)]];
    if (i === STOP) stop = points[points.length - 1].at;
    for (let k = i ? 1 : 0; k <= 24; k += 1) {
      const x = spline(a[0], b[0], c[0], d[0], k / 24), y = spline(a[1], b[1], c[1], d[1], k / 24);
      const last = points[points.length - 1];
      points.push({ x, y, at: last ? last.at + Math.hypot(x - last.x, y - last.y) : 0 });
    }
  }
  return { points, stop, end: points[points.length - 1].at };
})();

function pointAt(at) {
  const { points, end } = LINE;
  const want = clamp(at, 0, end);
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid].at <= want) lo = mid; else hi = mid; }
  const a = points[lo], b = points[hi], t = (want - a.at) / (b.at - a.at || 1);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
// The slope is taken over a stretch as long as a reindeer, so nobody twitches.
function placeAt(at) {
  const front = pointAt(at + 70), back = pointAt(at - 70);
  return { ...pointAt(at), angle: Math.atan2(back.y - front.y, back.x - front.x) };
}

// How far the leader has come: in fast, slowing to a hover, then off again.
const ARRIVE = 2300;
function travelled(ms) {
  const t = clamp((ms - T.ride) / ARRIVE, 0, 1);
  const hover = clamp((ms - T.ride) / (T.exit - T.ride), 0, 1);
  const leave = Math.max(0, ms - T.exit + 250) / 1000;
  return LINE.stop * (1 - (1 - t) ** 2.6) + DRIFT * hover * hover + 900 * leave ** 2.2;
}

const between = (list, at) => { const i = Math.floor(at), t = at - i; return list[i % 4] + (list[(i + 1) % 4] - list[i % 4]) * t; };

// Glitter shed along the way: [when, distance of the leader then, and its own dice].
const GLITTER = Array.from({ length: 90 }, (_, i) => {
  const born = T.ride + 250 + (i / 90) * (T.total - T.ride - 250);
  return { born, at: travelled(born) - SLEIGH - 70, side: rand(i) - 0.5, fall: 40 + rand(i + 200) * 70, life: 700 + rand(i + 400) * 800, size: 1.6 + rand(i + 600) * 3 };
});

// Where the stage sits on a screen of this size. The same split as the CSS.
function viewOf(W, H) {
  if (W > H) {
    const u = Math.min(W / 1600, H / 900);
    return { k: u, x: W / 2 - 800 * u, y: H / 2 - 450 * u };
  }
  const u = W / 1400, k = u * 1.5;
  return { k, x: W / 2 - 830 * k, y: H * 0.55 - 395 * u - 150 * k };
}

export default function Ride() {
  const canvasRef = useRef(null);
  const scene = useRef({ W: 0, H: 0, view: null, parts: null, buffer: null });

  useEffect(() => {
    const canvas = canvasRef.current;
    const state = scene.current;
    let images = null, gone = false;

    // Each part becomes a bitmap at the size it is drawn, once per screen size.
    const resize = () => {
      const ratio = canvasRatio();
      state.W = canvas.clientWidth;
      state.H = canvas.clientHeight;
      state.view = viewOf(state.W, state.H);
      const scale = state.view.k * ratio;
      state.scale = scale;
      state.origin = [state.view.x * ratio, state.view.y * ratio];
      canvas.width = Math.round(state.W * ratio);
      canvas.height = Math.round(state.H * ratio);
      state.buffer = document.createElement("canvas");
      state.buffer.width = canvas.width;
      state.buffer.height = canvas.height;
      if (!images) return;
      state.parts = Object.fromEntries(images.map(([name, image]) => {
        const bitmap = document.createElement("canvas");
        bitmap.width = Math.ceil(image.naturalWidth * scale) + 1;
        bitmap.height = Math.ceil(image.naturalHeight * scale) + 1;
        bitmap.getContext("2d").drawImage(image, 0, 0, image.naturalWidth * scale, image.naturalHeight * scale);
        return [name, { bitmap, w: bitmap.width / scale, h: bitmap.height / scale }];
      }));
    };
    Promise.all(PARTS.map(async (name) => {
      const image = new Image();
      image.src = art(name);
      await image.decode();
      return [name, image];
    })).then((loaded) => { if (!gone) { images = loaded; resize(); } }, () => {}); // without its pictures there is no ride
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => { gone = true; observer.disconnect(); };
  }, []);

  const draw = useCallback((ms) => {
    const { parts, buffer, scale, origin } = scene.current;
    const canvas = canvasRef.current;
    if (!canvas || !buffer) return;
    const out = canvas.getContext("2d");
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.clearRect(0, 0, canvas.width, canvas.height);
    if (!parts || ms < T.ride) return;

    const ctx = buffer.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, buffer.width, buffer.height);
    const put = (target, name) => target.drawImage(parts[name].bitmap, 0, 0, parts[name].w, parts[name].h);
    // Units from here on, with (0, 0) at the middle of a picture lying on the route.
    const settle = (target, place, [w, h], [dx, dy, turn] = [0, 0, 0]) => {
      target.setTransform(scale, 0, 0, scale, origin[0], origin[1]);
      target.translate(place.x, place.y);
      target.rotate(place.angle);
      target.translate(dx, dy);
      target.rotate(rad(turn));
      target.translate(-w / 2, -h / 2);
    };

    const leader = travelled(ms);
    const time = ms / 1000;
    const place = (behind, phase) => {
      const p = placeAt(leader - behind);
      return { ...p, y: p.y + Math.sin(time * 2.6 - phase) * 4 }; // a gentle bob on the air
    };
    const sleigh = place(SLEIGH, 2.4);
    const team = TEAM.map((deer, i) => ({ ...deer, place: place(deer.behind, i * 0.8), at: (ms / POSE_MS + deer.pose) % 4 }));

    // Behind everything: the ribbons of light and the glitter.
    out.save();
    out.setTransform(scale, 0, 0, scale, origin[0], origin[1]);
    out.translate(sleigh.x, sleigh.y);
    out.rotate(sleigh.angle);
    out.translate(65, 9);
    out.globalAlpha = clamp((ms - T.ride) / 500, 0, 1);
    put(out, "trail");
    out.restore();
    out.setTransform(scale, 0, 0, scale, origin[0], origin[1]);
    out.fillStyle = "#ffe9cf";
    for (const bit of GLITTER) {
      const age = (ms - bit.born) / bit.life;
      if (age <= 0 || age >= 1) continue;
      const from = pointAt(bit.at);
      out.globalAlpha = Math.sin(age * Math.PI) * (0.55 + 0.45 * Math.sin(ms / 60 + bit.size * 20));
      out.beginPath();
      out.arc(from.x + bit.side * 60 * age, from.y + 50 + bit.side * 70 + bit.fall * age * age, bit.size * (1 - age * 0.5), 0, 7);
      out.fill();
    }
    out.globalAlpha = 1;

    settle(ctx, sleigh, SLEIGH_SIZE, [0, 0, Math.sin(time * 2.6 - 3) * 1.2]);
    put(ctx, "santa-sack");
    ctx.save();
    ctx.translate(110.2, 84.7);
    ctx.rotate(rad(2 - 11 * Math.cos(time * Math.PI * 2)));
    ctx.translate(-63.8, -63.8);
    put(ctx, "santa-wave");
    ctx.restore();
    for (const name of ["santa-body", "santa-rein", "santa-sleigh"]) put(ctx, name);

    // Reins, tied from each one to the next.
    const ends = [...team.map((d) => [d.place, DEER_SIZE, DEER_REIN]), [sleigh, SLEIGH_SIZE, SLEIGH_REIN]].map(([p, size, tie]) => {
      const x = tie[0] - size[0] / 2, y = tie[1] - size[1] / 2, c = Math.cos(p.angle), s = Math.sin(p.angle);
      return [p.x + x * c - y * s, p.y + x * s + y * c];
    });
    ctx.setTransform(scale, 0, 0, scale, origin[0], origin[1]);
    ctx.strokeStyle = "#7a220c";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 1; i < ends.length; i += 1) for (const drop of [0, 7]) {
      const [a, b] = [ends[i - 1], ends[i]];
      ctx.moveTo(a[0], a[1] + drop);
      ctx.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + drop + 5, b[0], b[1] + drop);
    }
    ctx.stroke();

    for (const { place: at, at: pose, head } of [...team].reverse()) {
      settle(ctx, at, DEER_SIZE, [0, 1, 2].map((n) => between(RIG.map((r) => r[n]), pose)));
      for (const name of [...DEER, head]) {
        const leg = LEGS[name];
        if (!leg) { put(ctx, name); continue; }
        ctx.save();
        ctx.translate(leg.x, leg.y);
        ctx.rotate(rad(between(leg.hip, pose)));
        ctx.translate(-43.2, -43.2);
        ctx.save();
        ctx.translate(leg.knee.x, leg.knee.y);
        ctx.rotate(rad(between(leg.bend, pose)));
        ctx.translate(-leg.knee.x, -leg.knee.y);
        put(ctx, `deer-${name}-lower`);
        ctx.restore();
        put(ctx, `deer-${name}-upper`);
        ctx.restore();
      }
    }

    // One shadow for the whole ride, only over the part of the screen it covers.
    const xs = [...team.map((d) => d.place), sleigh];
    const left = Math.max(0, Math.floor(origin[0] + (Math.min(...xs.map((p) => p.x)) - 170) * scale));
    const top = Math.max(0, Math.floor(origin[1] + (Math.min(...xs.map((p) => p.y)) - 170) * scale));
    const width = Math.min(buffer.width, Math.ceil(origin[0] + (Math.max(...xs.map((p) => p.x)) + 170) * scale)) - left;
    const height = Math.min(buffer.height, Math.ceil(origin[1] + (Math.max(...xs.map((p) => p.y)) + 170) * scale)) - top;
    if (width <= 0 || height <= 0) return;
    out.save();
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.shadowColor = "rgba(26, 18, 13, .34)";
    out.shadowBlur = 10 * scale;
    out.shadowOffsetX = 5 * scale;
    out.shadowOffsetY = 10 * scale;
    out.drawImage(buffer, left, top, width, height, left, top, width, height);
    out.restore();
  }, []);
  useOpeningClock(canvasRef, draw, T.total);

  return <canvas ref={canvasRef} className="wl-ride" aria-hidden="true" />;
}
