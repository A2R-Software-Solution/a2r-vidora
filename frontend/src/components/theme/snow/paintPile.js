import { ballsOf, PROP_LIFE } from "./Pile";
import { stampDot } from "./flakes";

// Draws a pile. The snow itself is pure white; its shape shows by warm grey
// shade and shadow.
const SHADOW = "rgba(112, 78, 50, 0.42)";
const shade = (alpha) => `rgba(134, 104, 80, ${alpha})`;
const COAL = "#2b211c", ORANGE = "#ff6b35", BARK = "#6d4b34";
const TAU = Math.PI * 2;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
// 0 to 1 with a small overshoot, in half a second.
const pop = (seconds) => {
  const t = clamp(seconds / 0.5, 0, 1) - 1;
  return 1 + 2.7 * t ** 3 + 1.7 * t ** 2;
};

function dropShadow(ctx, ratio, blur, down) {
  ctx.shadowColor = SHADOW;
  ctx.shadowBlur = blur * ratio;
  ctx.shadowOffsetY = down * ratio;
}
const noShadow = (ctx) => { ctx.shadowColor = "transparent"; };

// A smooth line through points.
function curve(path, points) {
  points.forEach(([x, y], i) => {
    const next = points[i + 1];
    if (next) path.quadraticCurveTo(x, y, (x + next[0]) / 2, (y + next[1]) / 2);
    else path.lineTo(x, y);
  });
}

function bedShape({ heights, base, lip, step, width }) {
  const top = [], bottom = [];
  heights.forEach((height, i) => {
    const x = (i + 0.5) * step;
    top.push([x, -(base[i] + height)]);
    bottom.push([x, lip[i] * Math.min(1, height / 7) - base[i]]);
  });
  const path = new Path2D();
  path.moveTo(0, -base[0]);
  curve(path, top);
  path.lineTo(width, -base.at(-1));
  curve(path, bottom.reverse());
  path.closePath();
  return path;
}

function drawBed(ctx, pile, ratio) {
  const shape = bedShape(pile);
  // Thin snow has thin shadows, or it would look grey.
  const deep = clamp(pile.heights.reduce((sum, height) => sum + height, 0) / pile.heights.length / 10, 0.3, 1);
  ctx.save();
  dropShadow(ctx, ratio, 5 * deep, 2 * deep);
  ctx.fillStyle = "#fff";
  ctx.fill(shape);
  noShadow(ctx);
  ctx.clip(shape);
  // Shade along the rim and on slopes facing away from the light: everything
  // around the snow is filled, and its shadow falls onto the snow.
  const around = new Path2D(shape);
  around.rect(-60, -120, pile.width + 120, 240);
  ctx.save();
  ctx.shadowColor = shade(0.42);
  ctx.shadowBlur = 4 * deep * ratio;
  ctx.shadowOffsetX = -deep * ratio;
  ctx.shadowOffsetY = -1.4 * deep * ratio;
  ctx.fill(around, "evenodd");
  ctx.restore();
  // Contact shadows of the snowballs.
  for (const { x, y, radii: [r] } of pile.figures) {
    const ground = pile.surface(x);
    if (y - r > ground + 14) continue;
    ctx.save();
    ctx.translate(x + r * 0.15, -ground);
    ctx.scale(1, 0.42);
    const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.35);
    pool.addColorStop(0, shade(0.3 * (1 - clamp((y - r - ground) / 14, 0, 1))));
    pool.addColorStop(1, shade(0));
    ctx.fillStyle = pool;
    ctx.fillRect(-r * 1.4, -r * 1.4, r * 2.8, r * 2.8);
    ctx.restore();
  }
  ctx.restore();
}

function drawBall(ctx, { r }, turn, melt, ratio) {
  ctx.save();
  dropShadow(ctx, ratio, 4, 1.2);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  noShadow(ctx);
  ctx.clip();
  const light = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.3, 0, 0, r * 1.06);
  light.addColorStop(0, shade(0));
  light.addColorStop(0.55, shade(0));
  light.addColorStop(1, shade(0.3));
  ctx.fillStyle = light;
  ctx.fillRect(-r, -r, r * 2, r * 2);
  // Dents, which show the ball turning. Melting smooths them.
  ctx.rotate(turn);
  ctx.strokeStyle = ctx.fillStyle = shade(0.26 * (1 - melt));
  ctx.lineWidth = Math.max(0.7, r * 0.07);
  ctx.lineCap = "round";
  for (const [far, from, long] of [[0.68, 0.4, 0.8], [0.42, 2.5, 1], [0.74, 3.9, 0.6]]) {
    ctx.beginPath();
    ctx.arc(0, 0, r * far, from, from + long);
    ctx.stroke();
  }
  for (const [far, at] of [[0.5, 1.6], [0.75, 5.4], [0.2, 0.3], [0.62, 3.2]]) ctx.fillRect(Math.cos(at) * r * far, Math.sin(at) * r * far, 1, 1);
  ctx.restore();
}

// A short level bar with round ends.
function drawBar(ctx, half, thick, colour) {
  ctx.strokeStyle = colour;
  ctx.lineWidth = thick;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-half + thick / 2, 0);
  ctx.lineTo(half - thick / 2, 0);
  ctx.stroke();
}

function drawHat(ctx, size) {
  drawBar(ctx, size * 0.98, size * 0.24, COAL);
  ctx.fillStyle = COAL;
  ctx.beginPath();
  ctx.moveTo(-size * 0.62, 0);
  ctx.lineTo(-size * 0.68, -size * 1.02);
  ctx.quadraticCurveTo(0, -size * 1.16, size * 0.68, -size * 1.02);
  ctx.lineTo(size * 0.62, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = ORANGE;
  ctx.fillRect(-size * 0.635, -size * 0.4, size * 1.27, size * 0.27);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fillRect(-size * 0.48, -size * 0.96, size * 0.16, size * 0.84);
}

// A carrot pointing right.
function drawNose(ctx, size, long = 1) {
  const tip = size * (0.35 + 0.6 * long);
  const colour = ctx.createLinearGradient(0, -size * 0.17, 0, size * 0.17);
  colour.addColorStop(0, "#ffa04d");
  colour.addColorStop(1, "#ee6a1c");
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.17);
  ctx.quadraticCurveTo(tip * 0.6, -size * 0.1, tip, 0);
  ctx.quadraticCurveTo(tip * 0.6, size * 0.13, 0, size * 0.17);
  ctx.arc(0, 0, size * 0.17, Math.PI / 2, -Math.PI / 2);
  ctx.fill();
}

// A twig pointing right.
function drawArm(ctx, size) {
  ctx.strokeStyle = BARK;
  ctx.lineWidth = Math.max(1.1, size * 0.13);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(size * 0.7, -size * 0.12, size * 1.45, 0);
  ctx.moveTo(size * 0.98, -size * 0.04);
  ctx.lineTo(size * 1.35, -size * 0.4);
  ctx.moveTo(size * 1.05, -size * 0.03);
  ctx.lineTo(size * 1.36, size * 0.3);
  ctx.stroke();
}

function drawCoal(ctx, radius) {
  ctx.fillStyle = COAL;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, TAU);
  ctx.fill();
}

function drawScarf(ctx, size, sway) {
  ctx.fillStyle = "#d94f1c";
  ctx.save(); // the loose end
  ctx.translate(-size * 0.45, size * 0.05);
  ctx.rotate(0.22 + sway);
  ctx.fillRect(-size * 0.2, 0, size * 0.42, size * 0.98);
  ctx.fillStyle = "#ffd9c4";
  ctx.fillRect(-size * 0.2, size * 0.66, size * 0.42, size * 0.13);
  ctx.restore();
  drawBar(ctx, size * 0.84, size * 0.42, ORANGE);
}

function drawFace(ctx, figure, size, time) {
  const { lookX, lookY, dressed, gone, seed } = figure;
  const x = lookX * size * 0.14, y = -lookY * size * 0.1;
  const part = (from, name, draw) => {
    const grown = gone.has(name) ? 0 : pop(dressed - from);
    if (grown <= 0) return;
    ctx.save();
    draw(grown);
    ctx.restore();
  };
  part(0.35, "eyes", (grown) => {
    ctx.fillStyle = "rgba(255, 122, 72, 0.26)"; // cheeks
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(x + side * size * 0.58, y + size * 0.2, size * 0.17 * grown, 0, TAU);
      ctx.fill();
    }
    const blink = (time + seed) % 3.4 < 0.13 ? 0.15 : 1;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(x + side * size * 0.34, y - size * 0.2);
      ctx.scale(1, blink);
      drawCoal(ctx, size * 0.125 * grown);
      ctx.fillStyle = "#fff";
      ctx.fillRect(-size * 0.07, -size * 0.08, size * 0.06, size * 0.06);
      ctx.restore();
    }
    ctx.strokeStyle = COAL;
    ctx.lineWidth = Math.max(0.8, size * 0.075);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y + size * 0.12, size * 0.4, 0.55, Math.PI - 0.55);
    ctx.stroke();
  });
  part(0.5, "nose", (grown) => {
    ctx.translate(x * 1.3, y + size * 0.05);
    ctx.scale(grown, grown);
    ctx.rotate(Math.atan2(-lookY, lookX || 0.01));
    drawNose(ctx, size, Math.min(1, Math.hypot(lookX, lookY)));
  });
}

function drawFigure(ctx, figure, pile, ratio) {
  const { time } = pile, balls = ballsOf(figure), head = balls.at(-1), body = balls.at(-2);
  const { dressed, gone, squash, melt } = figure;
  // The clothes keep their size while the snow melts.
  const size = figure.whole?.at(-1) ?? head.r, trunk = figure.whole?.at(-2) ?? body?.r;
  ctx.save();
  // Squashed from the ground up; a melting figure spreads.
  ctx.translate(figure.x, -(figure.y - figure.radii[0]));
  ctx.scale(1 + squash + melt * 0.3, 1 - squash - melt * 0.25);
  ctx.translate(-figure.x, figure.y - figure.radii[0]);
  const near = pile.cursor && Math.hypot(pile.cursor.x - head.x, pile.cursor.y - head.y) < 70;
  if (body && !gone.has("arms")) {
    const grown = Math.max(0, pop(dressed - 0.1));
    for (const side of [-1, 1]) {
      const wave = side > 0 && (dressed < 2.6 || near) ? Math.sin(time * 11) * 0.3 - 0.25 : Math.sin(time * 1.7 + side) * 0.05;
      ctx.save();
      ctx.translate(body.x + side * trunk * 0.78, -body.y - trunk * 0.15);
      ctx.scale(side * grown, grown);
      ctx.rotate(-0.42 + wave + melt * 1.3);
      drawArm(ctx, Math.max(9, trunk * 0.85));
      ctx.restore();
    }
  }
  balls.forEach((ball, i) => {
    ctx.save();
    ctx.translate(ball.x, -ball.y);
    drawBall(ctx, ball, i ? figure.seed + i * 2 + figure.lean : figure.angle, melt, ratio);
    ctx.restore();
  });
  if (body) {
    ctx.save();
    ctx.translate(body.x, -body.y);
    for (const down of [-0.12, 0.34]) {
      ctx.save();
      ctx.translate(figure.lookX * body.r * 0.06, down * body.r);
      drawCoal(ctx, Math.max(0, pop(dressed - 0.2)) * trunk * 0.085 * (1 - melt));
      ctx.restore();
    }
    ctx.restore();
    ctx.save();
    ctx.translate(head.x, -head.y);
    ctx.rotate(figure.lean * (balls.length - 1));
    ctx.save();
    const wrapped = Math.max(0, pop(dressed - 0.22)) * (1 - clamp((melt - 0.75) * 4, 0, 1));
    ctx.translate(0, head.r * 0.86);
    ctx.scale(wrapped, wrapped);
    if (wrapped) drawScarf(ctx, size, Math.sin(time * 2.1 + figure.seed) * 0.12 - figure.leanV * 0.15);
    ctx.restore();
    drawFace(ctx, figure, Math.max(head.r, size * 0.6), time);
    if (!gone.has("hat")) {
      const placed = clamp((dressed - 0.62) / 0.3, 0, 1);
      ctx.globalAlpha = Math.min(1, placed * 2);
      ctx.translate(-size * 0.08, -head.r * 0.8 - 24 * (1 - placed * placed) + melt * size * 0.2);
      ctx.rotate(-0.13 + melt * 0.25);
      drawHat(ctx, size);
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawProp(ctx, prop) {
  ctx.save();
  ctx.globalAlpha = clamp((PROP_LIFE - prop.age) / 0.9, 0, 1);
  ctx.translate(prop.x, -prop.y);
  ctx.rotate(prop.angle);
  if (prop.kind === "hat") drawHat(ctx, prop.size);
  if (prop.kind === "nose") { ctx.scale(prop.side, 1); drawNose(ctx, prop.size); }
  if (prop.kind === "coal") drawCoal(ctx, prop.size * 0.125);
  if (prop.kind === "arm") { ctx.scale(prop.side, 1); drawArm(ctx, prop.size * 1.1); }
  ctx.restore();
}

// Water about to fall from the rim, then falling.
function drawDrop(ctx, { x, y, age }) {
  const grown = Math.min(1, age / 0.7);
  ctx.save();
  ctx.globalAlpha = clamp((1.15 - age) / 0.25, 0, 1) * 0.75;
  ctx.translate(x, -y);
  ctx.scale(grown, grown);
  ctx.fillStyle = shade(0.6);
  ctx.beginPath();
  ctx.moveTo(0, -3);
  ctx.quadraticCurveTo(1.9, 0, 1.7, 1.4);
  ctx.arc(0, 1.4, 1.7, 0, Math.PI);
  ctx.quadraticCurveTo(-1.9, 0, 0, -3);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.fillRect(-0.9, 0.7, 0.8, 1);
  ctx.restore();
}

// side and above: how far the canvas reaches past the box's top left corner.
export function paintPile(ctx, pile, { width, height, side, above, ratio }) {
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.translate(side, above);
  pile.figures.forEach((figure) => drawFigure(ctx, figure, pile, ratio));
  drawBed(ctx, pile, ratio);
  pile.props.forEach((prop) => drawProp(ctx, prop));
  for (const grain of pile.grains) {
    ctx.globalAlpha = clamp((grain.y + 50) / 30, 0, 1);
    stampDot(ctx, grain.size, grain.x, -grain.y);
  }
  ctx.globalAlpha = 1;
  pile.drops.forEach((drop) => drawDrop(ctx, drop));
}
