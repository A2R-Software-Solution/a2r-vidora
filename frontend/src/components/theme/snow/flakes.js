// The falling snow: plain white dots. On the site's cream background a soft
// shadow makes them show, never a tint.
const SIZES = [1.6, 2.1, 2.7, 3.4, 4.2]; // radius, in CSS pixels
// Heavy snow goes by the size of the window: a dot for each so many square
// pixels, up to as many as a slow computer can still draw.
const HEAVY = 1400, MOST = 1800;
const CELL = 20; // the square each dot has in the picture, with its shadow
const between = (min, max) => min + Math.random() * (max - min);

// The dots of all sizes side by side, drawn once and then stamped: a shadow is
// slow to draw, and one picture is quicker to stamp from than several.
function drawDots() {
  const scale = Math.min(2, Math.ceil(window.devicePixelRatio || 1));
  const canvas = document.createElement("canvas");
  canvas.width = CELL * SIZES.length * scale;
  canvas.height = CELL * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.shadowColor = "rgba(118, 80, 50, 0.5)";
  ctx.fillStyle = "#fff";
  SIZES.forEach((radius, i) => {
    ctx.shadowBlur = (1.4 + radius * 0.4) * scale;
    ctx.beginPath();
    ctx.arc((i + 0.5) * CELL, CELL / 2, radius, 0, Math.PI * 2);
    ctx.fill();
  });
  return canvas;
}

let dots = null;
export function stampDot(ctx, size, x, y) {
  dots ??= drawDots();
  const cell = dots.height;
  ctx.drawImage(dots, size * cell, 0, cell, cell, x - CELL / 2, y - CELL / 2, CELL, CELL);
}

// The larger dots are near and settle on the boxes; the small ones are far and
// pass behind them.
export const snowfall = {
  // Low and Medium are as few as in the other effects.
  count: (intensity, area) => (intensity === "high" ? Math.min(Math.round(area / HEAVY), MOST) : null),
  create() {
    const size = Math.floor(Math.random() * SIZES.length);
    return { size, radius: SIZES[size], settles: size > 1, speed: between(22, 60), sway: between(8, 26) };
  },
  move(p, dt) { p.y += p.speed * dt; p.x += Math.sin(p.age * 0.8 + p.phase) * p.sway * dt; },
  draw(ctx, p) { stampDot(ctx, p.size, p.x, p.y); },
};
