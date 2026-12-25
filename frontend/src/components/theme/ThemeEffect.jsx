import { useEffect, useRef } from "react";
import "./ThemeEffect.css";

const COUNTS = { low: 25, medium: 50, high: 90 };
const FRAME_MS = 1000 / 30;
const MAX_PIXEL_RATIO = 1.5;
const SMALL_SCREEN = 768;
const between = (min, max) => min + Math.random() * (max - min);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Each effect: a new particle at a random place, its movement, and its drawing
// around (0, 0). Times are in seconds, distances in CSS pixels.
const EFFECTS = {
  snow: {
    // Pale blue: white flakes would vanish on the site's cream background.
    create: () => ({ size: between(1.6, 4.4), speed: between(22, 60), sway: between(8, 26), alpha: between(0.35, 0.8), color: "#86b1d6" }),
    move(p, dt) { p.y += p.speed * dt; p.x += Math.sin(p.age * 0.8 + p.phase) * p.sway * dt; },
    draw(ctx, p) { ctx.beginPath(); ctx.arc(0, 0, p.size, 0, Math.PI * 2); ctx.fill(); },
  },
  confetti: {
    create: (accent) => ({ size: between(7, 12), speed: between(32, 74), sway: between(10, 34), spin: between(-2.4, 2.4),
      alpha: between(0.45, 0.85), color: pick(accent ? [accent, accent, "#f2b134"] : ["#ff6b35", "#f2b134", "#3d9be9", "#e5484d", "#2fa36b"]) }),
    move(p, dt) { p.y += p.speed * dt; p.x += Math.sin(p.age + p.phase) * p.sway * dt; },
    draw(ctx, p) {
      ctx.rotate(p.phase + p.age * p.spin);
      ctx.scale(1, Math.cos(p.age * 2.2 + p.phase)); // turning over as it falls
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
    },
  },
  sparkles: {
    create: (accent) => ({ size: between(4, 10), speed: between(3, 10), alpha: between(0.5, 0.95), color: accent || pick(["#e8a317", "#f5b83d", "#ff8f5c"]) }),
    move(p, dt) { p.y -= p.speed * dt; },
    draw(ctx, p) {
      const glow = Math.max(0, Math.sin(p.age * 1.3 + p.phase));
      ctx.globalAlpha = p.alpha * glow;
      const r = p.size * (0.5 + glow / 2);
      ctx.beginPath();
      ctx.moveTo(0, -r);
      for (const [x, y] of [[r, 0], [0, r], [-r, 0], [0, -r]]) ctx.quadraticCurveTo(0, 0, x, y);
      ctx.fill();
    },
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
    let width = 0, height = 0, frame = 0, last = 0;
    let particles = [];
    const create = () => ({ ...kind.create(accentColor), x: between(0, width), y: between(0, height),
      phase: between(0, Math.PI * 2), age: 0 });

    const resize = () => {
      const oldWidth = width, oldHeight = height;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (oldWidth && oldHeight) particles.forEach((p) => { p.x *= width / oldWidth; p.y *= height / oldHeight; });
      const count = Math.round((COUNTS[intensity] ?? COUNTS.medium) * (width < SMALL_SCREEN ? 0.5 : 1));
      particles = particles.slice(0, count);
      while (particles.length < count) particles.push(create());
    };

    const paint = (dt) => {
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.age += dt;
        kind.move(p, dt);
        // Leaving one edge, a particle comes back at the opposite one.
        if (p.y > height + 12) { p.y = -12; p.x = between(0, width); }
        if (p.y < -12) { p.y = height + 12; p.x = between(0, width); }
        if (p.x > width + 12) p.x = -12;
        if (p.x < -12) p.x = width + 12;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        kind.draw(ctx, p);
        ctx.restore();
      }
    };

    const tick = (now) => {
      frame = window.requestAnimationFrame(tick);
      const passed = now - last;
      if (passed < FRAME_MS - 2) return;
      last = now;
      paint(Math.min(passed, 100) / 1000); // after a pause, continue instead of jumping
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
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", run);
    };
  }, [effect, intensity, accentColor]);

  return <canvas ref={canvasRef} className={`theme-effect${contained ? " theme-effect--contained" : ""}`} aria-hidden="true" />;
}
