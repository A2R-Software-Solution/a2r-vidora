import { useEffect, useRef } from "react";
import { snowfall } from "./snow/flakes";
import { piles, setSnow } from "./snow/snowStore";
import "./ThemeEffect.css";

const COUNTS = { low: 25, medium: 50, high: 90 };
const FRAME_MS = 1000 / 30;
const TOO_SLOW_MS = 45; // between the browser's frames, on average over
const PATIENCE_MS = 4000;
const MAX_PIXEL_RATIO = 1.5;
const SMALL_SCREEN = 768;
const between = (min, max) => min + Math.random() * (max - min);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// For drawings that are made around (0, 0).
const inPlace = (draw) => (ctx, p) => {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.globalAlpha = p.alpha;
  ctx.fillStyle = p.color;
  draw(ctx, p);
  ctx.restore();
};

// Each effect: a new particle, its movement and its drawing. Times are in
// seconds, distances in CSS pixels.
const EFFECTS = {
  snow: snowfall,
  confetti: {
    create: (accent) => ({ size: between(7, 12), speed: between(32, 74), sway: between(10, 34), spin: between(-2.4, 2.4),
      alpha: between(0.45, 0.85), color: pick(accent ? [accent, accent, "#f2b134"] : ["#ff6b35", "#f2b134", "#3d9be9", "#e5484d", "#2fa36b"]) }),
    move(p, dt) { p.y += p.speed * dt; p.x += Math.sin(p.age + p.phase) * p.sway * dt; },
    draw: inPlace((ctx, p) => {
      ctx.rotate(p.phase + p.age * p.spin);
      ctx.scale(1, Math.cos(p.age * 2.2 + p.phase)); // turning over as it falls
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
    }),
  },
  sparkles: {
    create: (accent) => ({ size: between(4, 10), speed: between(3, 10), alpha: between(0.5, 0.95), color: accent || pick(["#e8a317", "#f5b83d", "#ff8f5c"]) }),
    move(p, dt) { p.y -= p.speed * dt; },
    draw: inPlace((ctx, p) => {
      const glow = Math.max(0, Math.sin(p.age * 1.3 + p.phase));
      ctx.globalAlpha = p.alpha * glow;
      const r = p.size * (0.5 + glow / 2);
      ctx.beginPath();
      ctx.moveTo(0, -r);
      for (const [x, y] of [[r, 0], [0, r], [-r, 0], [0, -r]]) ctx.quadraticCurveTo(0, 0, x, y);
      ctx.fill();
    }),
  },
};

// Falling or twinkling particles behind the page's content. `contained` fills
// the parent instead of the window (the admin preview).
export default function ThemeEffect({ effect, intensity, accentColor, contained = false }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const kind = EFFECTS[effect];
    if (!ctx || !kind) return undefined;
    const snowing = kind === snowfall;
    let width = 0, height = 0, frame = 0, last = 0, seen = 0, pace = 0;
    let particles = [], share = 1; // a slow device gets only a share of the particles
    const create = () => ({ ...kind.create(accentColor), x: between(0, width), y: between(0, height),
      phase: between(0, Math.PI * 2), age: 0 });
    const fill = () => {
      const usual = kind.count?.(intensity, width * height)
        ?? (COUNTS[intensity] ?? COUNTS.medium) * (width < SMALL_SCREEN ? 0.5 : 1);
      const count = Math.round(usual * share);
      particles = particles.slice(0, count);
      while (particles.length < count) particles.push(create());
    };

    const resize = () => {
      const oldWidth = width, oldHeight = height;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (oldWidth && oldHeight) particles.forEach((p) => { p.x *= width / oldWidth; p.y *= height / oldHeight; });
      fill();
    };

    // Snow settles on the boxes with a pile. They scroll under a canvas that
    // stays still, so each frame measures them. The app hides pages it keeps
    // for later, and a box on a hidden page has no width.
    const findPiles = () => {
      if (!snowing || !piles.size) return [];
      const { left, top } = canvas.getBoundingClientRect();
      return Array.from(piles, (pile) => ({ pile, box: pile.box.getBoundingClientRect() }))
        .filter(({ box }) => box.width)
        .map(({ pile, box }) => ({ pile, x: box.left - left, y: box.top - top }));
    };
    const settled = (p, before, boxes) => p.settles && boxes.some(({ pile, x, y }) => {
      const along = p.x - x;
      if (along < 0 || along > pile.width) return false;
      const surface = y - pile.surface(along);
      if (before >= surface || p.y < surface) return false;
      pile.land(along, p);
      return true;
    });

    const paint = (dt) => {
      const boxes = findPiles();
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        const before = p.y;
        p.age += dt;
        kind.move(p, dt);
        if (settled(p, before, boxes)) Object.assign(p, create(), { y: -12 });
        // Leaving one edge, a particle comes back at the opposite one.
        if (p.y > height + 12) { p.y = -12; p.x = between(0, width); }
        if (p.y < -12) { p.y = height + 12; p.x = between(0, width); }
        if (p.x > width + 12) p.x = -12;
        if (p.x < -12) p.x = width + 12;
        kind.draw(ctx, p);
      }
    };

    const tick = (now) => {
      frame = window.requestAnimationFrame(tick);
      const wait = Math.min(now - seen, 100);
      seen = now;
      pace += (wait - pace) * wait / PATIENCE_MS;
      const passed = now - last;
      if (passed < FRAME_MS - 2) return;
      last = now;
      paint(Math.min(passed, 100) / 1000); // after a pause, continue instead of jumping
      // A device that cannot keep up gets fewer, until it can.
      if (pace > TOO_SLOW_MS && particles.length > COUNTS.medium) {
        share /= 2;
        fill();
        pace = 0;
      }
    };
    const run = () => {
      window.cancelAnimationFrame(frame);
      if (!document.hidden) frame = window.requestAnimationFrame(tick);
    };

    const observer = new ResizeObserver(() => { resize(); paint(0); });
    resize();
    observer.observe(canvas);
    document.addEventListener("visibilitychange", run);
    run();
    if (snowing) setSnow(intensity);
    return () => {
      if (snowing) setSnow(null);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", run);
    };
  }, [effect, intensity, accentColor]);

  return <canvas ref={canvasRef} className={`theme-effect${contained ? " theme-effect--contained" : ""}`} aria-hidden="true" />;
}
