// Snow lying on top of a box: a row of thin columns that grow, slide and melt,
// the grains in the air, and the snowballs and snowmen people make from it.
// x runs right from the box's left edge and y up from its top edge, in CSS
// pixels. Amounts of snow are areas, in square pixels. Times are in seconds.

export const MAX_FIGURES = 4;
// How far above and below the box's top edge things are still shown.
export const ROOM = 126, FALL = 56;
const DEPTH = { low: 11, medium: 15, high: 19 };
const COLUMN = 3;
const APPEAR = 6; // in which the first snow fades in
const CYCLE = 80; // snowing, then a thaw, and again
const GROW = 1 / 26; // each second the snow moves this share of the way to its full depth
const THAW = 1 / 8; // extra share lost each second of a thaw
const FILM = 1; // left behind wherever snow is taken
const STEEP = 1.1; // a steeper slope slides down
const ROUNDING = 9;
const HEAP = 1.8; // the highest heap, as a share of the usual depth
const GRAVITY = 900;
const MAX_GRAINS = 240;
const HAND = 13; // radius of the cursor's push
const MAX_BALL = 17;
const MIN_BASE = 10, MIN_HEAD = 7; // smaller balls would not show a face
const BALLS = 3; // in one snowman
// How long a ball or a snowman stays, then how long it takes to melt.
const LIFE = [[8, 7], [16, 12]];
// How far a snowman has melted when each of these drops off.
const DROPS_OFF = { nose: 0.5, arms: 0.6, eyes: 0.72, hat: 1 };
export const PROP_LIFE = 4;

const between = (min, max) => min + Math.random() * (max - min);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
// Moves a value towards a goal by the same feel at any frame rate.
const towards = (from, to, rate, dt) => from + (to - from) * (1 - Math.exp(-rate * dt));

// The balls of a figure, bottom first. Melting, it slumps into itself.
export function ballsOf({ x, y, radii, shifts, lean, melt }) {
  return radii.map((r, i) => {
    if (i) {
      const gap = (radii[i - 1] + r) * (0.84 - melt * 0.3);
      x += Math.sin(lean * i) * gap + shifts[i];
      y += Math.cos(lean * i) * gap;
    }
    return { x, y, r };
  });
}

export class Pile {
  constructor(amount) {
    this.depth = DEPTH[amount] ?? DEPTH.medium;
    this.seed = Math.random() * 100;
    this.time = 0;
    this.cover = 0; // how far the first snow has faded in, 0 to 1
    this.warmth = 0; // 0 snowing, 1 thawing
    this.width = 0; // nothing below works before the first resize
    this.heights = [];
    this.grains = []; // loose snow in the air
    this.drops = []; // melted water
    this.props = []; // hats and carrots of melted snowmen
    this.figures = [];
    this.held = null; // what the pointer has hold of
    this.cursor = null;
    this.touchedAt = -Infinity;
    this.moves = 0;
    this.box = null; // the element it lies on, for the falling snow to find
  }

  resize(width, radius) {
    const old = this.heights, oldWidth = this.width;
    const count = Math.max(2, Math.round(width / COLUMN));
    this.width = width;
    this.step = width / count;
    this.base = new Float32Array(count); // the box's own top edge: lower at its round corners
    this.full = new Float32Array(count); // how deep the snow gets here
    this.lip = new Float32Array(count); // how far it hangs over the edge
    for (let i = 0; i < count; i++) {
      const x = (i + 0.5) * this.step, inside = Math.min(x, width - x), corner = Math.max(0, radius - inside);
      this.base[i] = Math.sqrt(radius * radius - corner * corner) - radius;
      const shoulder = 1 - Math.min(1, inside / 36);
      const hills = 0.84 + 0.11 * Math.sin(x * 0.021 + this.seed) + 0.07 * Math.sin(x * 0.053 + this.seed * 2);
      this.full[i] = this.depth * Math.sqrt(1 - shoulder * shoulder) * hills;
    }
    for (let x = 0, lobe = 0; x < width; lobe++) {
      const wide = 15 + 21 * Math.abs(Math.sin(this.seed + lobe * 2.4)), deep = 3 + 5.5 * Math.abs(Math.sin(this.seed * 3 + lobe * 1.7));
      for (let i = Math.ceil(x / this.step - 0.5); i < count && (i + 0.5) * this.step < x + wide; i++) {
        const off = ((i + 0.5) * this.step - x) / wide * 2 - 1;
        this.lip[i] = 1.5 + deep * Math.sqrt(1 - off * off);
      }
      x += wide;
    }
    // A bare box at first: the snow settles while people watch.
    this.heights = this.full.map((_, i) => old[Math.min(old.length - 1, Math.floor((i + 0.5) / count * old.length))] ?? 0);
    if (oldWidth) this.figures.forEach((figure) => { figure.x *= width / oldWidth; });
  }

  at(row, x) {
    const place = clamp(x / this.step - 0.5, 0, row.length - 1), i = Math.floor(place);
    return row[i] + (row[Math.min(i + 1, row.length - 1)] - row[i]) * (place - i);
  }
  surface(x) { return this.at(this.heights, x) + this.at(this.base, x); }

  // Lays snow down around x. What misses the box falls past it, and what would
  // make a heap too high flies off.
  add(x, area, reach = 3) {
    const { heights, step } = this, middle = Math.floor(x / step), whole = (reach + 1) ** 2, most = this.depth * HEAP;
    let missed = 0, over = 0;
    for (let i = middle - reach; i <= middle + reach; i++) {
      const part = area * (reach + 1 - Math.abs(i - middle)) / whole;
      if (i < 0 || i >= heights.length) { missed += part; continue; }
      const height = heights[i] + part / step;
      heights[i] = Math.min(height, most);
      over += (height - heights[i]) * step;
    }
    if (missed > 1) this.spill(x > this.width / 2, missed);
    if (over > 1) this.toss(x, most + 4, over, between(-90, 90), 110);
  }

  spill(right, area) {
    this.toss(right ? this.width + 2 : -2, this.base[0], area, right ? 26 : -26, 10);
  }

  // Throws snow up as loose grains.
  toss(x, y, area, vx, vy) {
    const count = Math.min(Math.ceil(area / 7), 20, MAX_GRAINS - this.grains.length);
    if (count < 1) return;
    for (let i = 0; i < count; i++) {
      this.grains.push({ x: x + between(-3, 3), y: y + between(0, 4), vx: vx * between(0.5, 1.2) + between(-24, 24),
        vy: vy * between(0.4, 1.2), area: area / count, size: Math.floor(Math.random() * 3) });
    }
  }

  // Takes away the snow inside a circle and returns how much there was.
  carve(x, y, r) {
    const { heights, base, step } = this;
    let area = 0;
    for (let i = Math.max(0, Math.floor((x - r) / step)); i < heights.length && i * step < x + r; i++) {
      const off = (i + 0.5) * step - x, half = Math.sqrt(Math.max(0, r * r - off * off));
      const from = Math.max(y - half - base[i], FILM), to = Math.min(y + half - base[i], heights[i]);
      if (to <= from) continue;
      heights[i] -= to - from;
      area += (to - from) * step;
    }
    return area;
  }

  // ---- The visitor's hand ----

  // The free cursor: passing through, it ploughs the snow ahead of itself.
  // Returns whether it touched any.
  brush(x, y, now) {
    const last = this.cursor;
    this.cursor = { x, y, now };
    if (!last || now - last.now > 0.15) return false;
    const far = Math.hypot(x - last.x, y - last.y), way = Math.sign(x - last.x);
    if (!far || Math.max(y, last.y) < -HAND || Math.min(y, last.y) > 100) return false;
    const speed = Math.min(far / Math.max(now - last.now, 0.004), 1600), hops = Math.ceil(far / 4);
    let touched = false;
    for (let hop = 1; hop <= hops; hop++) {
      const px = last.x + (x - last.x) * hop / hops, py = last.y + (y - last.y) * hop / hops;
      const figure = this.figureAt(px, py);
      if (figure) { // it only wobbles, so that it can be caught
        figure.leanV = clamp(figure.leanV + way * speed * 0.0006, -2.4, 2.4);
        touched = true;
        continue;
      }
      const area = this.carve(px, py, HAND);
      if (area < 0.5) continue;
      touched = true;
      const loose = area * Math.min(0.14, 0.03 + speed / 9000);
      const side = way || (hop % 2 ? 1 : -1);
      this.add(px + side * (HAND + 9), area - loose);
      this.toss(px + side * HAND * 0.5, this.surface(px) + 5, loose, side * speed * 0.16, 60 + speed * 0.11);
    }
    if (touched) this.touchedAt = this.time;
    return touched;
  }

  figureAt(x, y) {
    return this.figures.findLast((figure) => ballsOf(figure).some((ball) => Math.hypot(x - ball.x, y - ball.y) < ball.r + 3));
  }

  // Takes hold of a snowball or a snowman, or of the snow, which becomes a
  // ball as soon as it is dragged.
  press(x, y) {
    this.held = { x, y, startX: x, startY: y, dx: 0, dy: 0, vx: 0, figure: null };
    this.touchedAt = this.time;
    let figure = this.figureAt(x, y);
    if (!figure) return;
    const top = ballsOf(figure).at(-1);
    if (figure.radii.length > 1 && Math.hypot(x - top.x, y - top.y) < top.r + 2) { // the head comes off
      figure.radii.pop();
      figure.shifts.pop();
      this.touch(figure);
      this.dress(figure);
      figure = this.newFigure(top.x, top.y, top.r, figure);
    }
    this.touch(figure);
    this.held = { ...this.held, figure, dx: figure.x - x, dy: figure.y - y };
  }

  drag(x, y) {
    const { held } = this;
    if (!held) return;
    held.x = x;
    held.y = y;
    if (held.figure || Math.hypot(x - held.startX, y - held.startY) < 4) return;
    const place = clamp(x, 4, this.width - 4), area = this.carve(place, this.surface(place), 7);
    if (area < 8) this.add(place, area, 1); // hardly any snow here: keep looking
    else held.figure = this.newFigure(place, this.surface(place) + 4, clamp(Math.sqrt(area / Math.PI), 3.5, 6));
  }

  release(tapped = true) {
    const { held } = this;
    this.held = null;
    if (!held) return;
    if (held.figure) {
      this.touch(held.figure);
      if (!this.under(held.figure)) held.figure.vx = clamp(held.vx * 0.4, -220, 220);
    } else if (tapped) { // a puff of snow
      const x = clamp(held.x, 0, this.width);
      this.toss(x, this.surface(x) + 2, this.carve(x, this.surface(x), 8), 0, 150);
    }
  }

  // One figure too many: the oldest falls apart, but never `keep`.
  newFigure(x, y, r, keep = null) {
    if (this.figures.length >= MAX_FIGURES) {
      const [old] = this.figures.splice(this.figures.findIndex((figure) => figure !== keep), 1);
      ballsOf(old).forEach((ball) => this.toss(ball.x, ball.y, ball.r * ball.r * Math.PI, 0, 60));
    }
    const figure = { radii: [r], shifts: [0], x, y, vx: 0, vy: 0, angle: 0, lean: 0, leanV: 0, squash: 0, squashV: 0,
      idle: 0, melt: 0, whole: null, dressed: null, gone: new Set(), lookX: 0.6, lookY: 0, seed: Math.random() * 100, moved: 0 };
    this.figures.push(figure);
    return figure;
  }

  // A touched figure starts its life again, at the size it still has and with
  // whatever dropped off it.
  touch(figure) {
    Object.assign(figure, { idle: 0, whole: null, moved: ++this.moves });
    if (figure.gone.size) this.dress(figure);
  }

  // Two balls make a snowman: it gets its face, hat, scarf and arms.
  dress(figure) {
    figure.dressed = figure.radii.length > 1 ? 0 : null;
    figure.gone.clear();
  }

  // ---- Time passing ----

  // 2: draw every frame, 1: half of them, 0: a few times a second.
  get pace() {
    if (this.held || this.grains.length || this.props.length || this.time - this.touchedAt < 1) return 2;
    if (this.figures.some((figure) => figure.vx || figure.vy || Math.abs(figure.leanV) > 0.01)) return 2;
    return this.figures.length || this.drops.length ? 1 : 0;
  }

  advance(seconds) {
    this.time += seconds;
    this.cover = Math.min(1, this.cover + seconds / (this.touchedAt < 0 ? APPEAR : 0.4)); // soon, once someone plays
    this.weather(seconds);
    for (let left = seconds; left > 0.0005; left -= 1 / 60) {
      const dt = Math.min(left, 1 / 60);
      this.settle(dt);
      this.moveLoose(dt);
      [...this.figures].forEach((figure) => this.moveFigure(figure, dt));
    }
  }

  weather(dt) {
    const { heights, full, step } = this, phase = (this.time / CYCLE) % 1;
    this.warmth = smooth((phase - 0.68) / 0.08) * (1 - smooth((phase - 0.92) / 0.08));
    const rate = GROW + THAW * this.warmth, keep = Math.exp(-rate * dt), most = this.depth * 1.35;
    for (let i = 0; i < heights.length; i++) {
      const x = (i + 0.5) * step;
      const covered = this.figures.some((figure) => Math.abs(figure.x - x) < figure.radii[0] * 0.7);
      const goal = covered ? FILM : full[i] * GROW / rate;
      heights[i] = goal + (heights[i] - goal) * keep;
      if (heights[i] > most) heights[i] = towards(heights[i], most, 1.5, dt); // a heap packs down
    }
    if (this.warmth > 0.4 && Math.random() < dt * this.width / 260) this.drip(between(12, this.width - 12));
  }

  drip(x) {
    if (this.at(this.heights, x) > 2.5) this.drops.push({ x, y: this.at(this.base, x) - this.at(this.lip, x) * 0.8, v: 0, age: 0 });
  }

  settle(dt) {
    const { heights, base, full, step } = this, end = heights.length - 1;
    const level = heights.reduce((sum, h) => sum + h, 0) / full.reduce((sum, h) => sum + h, 0);
    for (let pass = 0; pass < 4; pass++) {
      for (let k = 0; k < end; k++) {
        const i = pass % 2 ? end - 1 - k : k;
        const drop = heights[i] + base[i] - heights[i + 1] - base[i + 1];
        let slide = Math.sign(drop) * Math.max(0, Math.abs(drop) - STEEP * step) * 0.5;
        // Bumps and holes slowly round off, back towards the snow's usual shape.
        if (!pass) slide += (heights[i] - heights[i + 1] - (full[i] - full[i + 1]) * level) * ROUNDING * dt;
        slide = clamp(slide, -heights[i + 1], heights[i]);
        heights[i] -= slide;
        heights[i + 1] += slide;
      }
    }
    for (const i of [0, end]) {
      const extra = (heights[i] - 3) * step;
      if (extra < 5) continue;
      heights[i] = 3;
      this.spill(i > 0, extra);
    }
  }

  moveLoose(dt) {
    this.grains = this.grains.filter((grain) => {
      grain.vy -= GRAVITY * dt;
      grain.vx *= 1 - dt;
      grain.x += grain.vx * dt;
      grain.y += grain.vy * dt;
      if (grain.x < 0 || grain.x > this.width) return grain.y > -FALL;
      if (grain.vy > 0 || grain.y > this.surface(grain.x)) return true;
      this.add(grain.x, grain.area, 1);
      return false;
    });
    this.drops = this.drops.filter((drop) => {
      drop.age += dt;
      if (drop.age > 0.7) { drop.v += 160 * dt; drop.y -= drop.v * dt; } // it swells first, then falls
      return drop.age < 1.15;
    });
    this.props = this.props.filter((prop) => {
      prop.age += dt;
      const floor = this.surface(prop.x) + prop.size * 0.2;
      prop.vy -= GRAVITY * 0.6 * dt;
      prop.y += prop.vy * dt;
      if (prop.y > floor) { prop.x = clamp(prop.x + prop.vx * dt, 4, this.width - 4); prop.angle += prop.spin * dt; }
      else { prop.y = floor; prop.vy = 0; }
      return prop.age < PROP_LIFE;
    });
  }

  // A dot from the sky settles. It adds little: in heavy snow very many land.
  land(x, { radius }) {
    this.add(x, radius);
  }

  // How high a ball's centre is: rolling, it sinks into the snow ahead of it;
  // at rest, it lies on the snow below it.
  rollingHeight(x, r, way) {
    const ahead = (this.surface(x + way * r) + this.surface(x + way * (r + 5)) + this.surface(x + way * (r + 10))) / 3;
    return Math.max(ahead + r * 0.35, this.at(this.base, x) + FILM + r * 0.9);
  }
  restingHeight(x, r) {
    let y = -Infinity;
    for (let i = Math.max(0, Math.floor((x - r * 0.6) / this.step)); i < this.heights.length && i * this.step < x + r * 0.6; i++) {
      const off = (i + 0.5) * this.step - x;
      y = Math.max(y, this.heights[i] + this.base[i] + Math.sqrt(Math.max(0, r * r - off * off)));
    }
    return y - r * 0.15;
  }

  // The ball a figure sits on, if it is over another figure. Of two free
  // figures, the one moved last climbs the other.
  under(figure) {
    const r = figure.radii[0];
    let best = null;
    for (const other of this.figures) {
      if (other === figure || other === this.held?.figure || (figure !== this.held?.figure && other.moved > figure.moved)) continue;
      ballsOf(other).forEach((ball, i) => {
        const reach = (r + ball.r) * 0.84, off = figure.x - ball.x;
        if (Math.abs(off) >= reach) return;
        const y = ball.y + Math.sqrt(reach * reach - off * off);
        if (!best || y > best.y) best = { y, off, ball, other, top: i === other.radii.length - 1 };
      });
    }
    return best;
  }

  // Rolls a figure along. Its lowest ball grows with the snow it goes through,
  // and once full it pushes the rest ahead.
  roll(figure, distance) {
    const hops = Math.ceil(Math.abs(distance) / this.step);
    for (let hop = 0; hop < hops; hop++) {
      const r = figure.radii[0], part = distance / hops, before = figure.x;
      figure.x = clamp(before + part, r * 0.8, this.width - r * 0.8);
      figure.angle += (figure.x - before) / r;
      const area = this.carve(figure.x, figure.y, r);
      if (!area) continue;
      const grown = Math.min(Math.sqrt(r * r + area / Math.PI), Math.max(r, MAX_BALL));
      figure.radii[0] = grown;
      const extra = area - (grown * grown - r * r) * Math.PI;
      if (extra > 0.1) this.add(figure.x + Math.sign(part) * (grown + 4), extra);
    }
  }

  moveFigure(figure, dt) {
    const held = this.held?.figure === figure && this.held;
    if (figure.dressed !== null) figure.dressed += dt;
    figure.squashV += (-420 * figure.squash - 18 * figure.squashV) * dt;
    figure.squash = clamp(figure.squash + figure.squashV * dt, -0.3, 0.3);
    figure.leanV += (-70 * figure.lean - 5 * figure.leanV) * dt;
    figure.lean = clamp(figure.lean + figure.leanV * dt, -0.5, 0.5);
    figure.shifts = figure.shifts.map((shift) => towards(shift, 0, 11, dt));
    if (!figure.whole) figure.melt = towards(figure.melt, 0, 8, dt);
    this.look(figure, dt);
    if (held) this.carry(figure, held, dt);
    else {
      this.drop(figure, dt);
      if (this.figures.includes(figure)) this.melt(figure, dt);
    }
  }

  carry(figure, held, dt) {
    const r = figure.radii[0];
    const move = towards(figure.x, clamp(held.x + held.dx, r * 0.8, this.width - r * 0.8), 28, dt) - figure.x;
    const ground = Math.abs(move) > 0.04 ? this.rollingHeight(figure.x, r, Math.sign(move)) : this.restingHeight(figure.x, r);
    const low = Math.max(ground, this.under(figure)?.y ?? -Infinity);
    const top = ballsOf(figure).at(-1), hat = figure.dressed === null ? 4 : top.r * 1.2;
    const high = ROOM - (top.y - figure.y + top.r + hat);
    figure.y = Math.max(low - r * 0.1, towards(figure.y, Math.max(low, Math.min(held.y + held.dy, high)), 28, dt));
    figure.vy = 0;
    this.roll(figure, move);
    held.vx = towards(held.vx, move / dt, 12, dt);
    figure.leanV -= clamp(held.vx, -400, 400) * 0.02 * dt;
  }

  drop(figure, dt) {
    const r = figure.radii[0], over = this.under(figure), rolling = Math.abs(figure.vx) > 3;
    const ground = rolling ? this.rollingHeight(figure.x, r, Math.sign(figure.vx)) : this.restingHeight(figure.x, r);
    const floor = Math.max(ground, over ? over.y : -Infinity);
    if (figure.y > floor + 1) {
      figure.vy -= GRAVITY * dt;
      figure.y += figure.vy * dt;
      figure.x = clamp(figure.x + figure.vx * dt, r * 0.8, this.width - r * 0.8);
      if (figure.y > floor) return;
      const hit = -figure.vy;
      figure.y = floor;
      figure.vy = 0;
      if (hit > 90) {
        figure.squashV += Math.min(hit / 90, 5);
        for (const side of [-1, 1]) this.toss(figure.x + side * r * 0.8, this.surface(figure.x + side * r), 6, side * 60, 60);
      }
    }
    figure.y = towards(figure.y, floor, 14, dt);
    if (over && over.y >= ground) {
      const fits = over.top && figure.radii.length + over.other.radii.length <= BALLS;
      if (fits && Math.abs(over.off) < over.ball.r * 0.8) return this.stack(figure, over);
      figure.vx += Math.sign(over.off || 1) * 500 * dt; // too far out, or too many: it rolls off
    }
    if (rolling || over) {
      this.roll(figure, figure.vx * dt);
      figure.vx *= Math.exp(-2.6 * dt);
    } else figure.vx = 0;
  }

  // One figure lands on another and they become one. Every ball is trimmed to
  // sit well on the one below it.
  stack(figure, { other, off, ball }) {
    let trimmed = 0;
    if (other.radii.length === 1) other.radii[0] = Math.max(other.radii[0], MIN_BASE);
    figure.radii.forEach((r, i) => {
      const fits = clamp(r, MIN_HEAD, Math.max(MIN_HEAD, other.radii.at(-1) * 0.8));
      trimmed += Math.max(0, r * r - fits * fits) * Math.PI;
      other.radii.push(fits);
      other.shifts.push(i ? 0 : off); // it slides to the middle
    });
    this.figures.splice(this.figures.indexOf(figure), 1);
    for (const side of [-1, 1]) this.toss(ball.x + side * ball.r * 0.7, ball.y + ball.r * 0.7, trimmed / 2, side * 50, 50);
    other.leanV += off * 0.06;
    other.squashV += 3;
    this.touch(other);
    this.dress(other);
  }

  // A snowman looks at the cursor.
  look(figure, dt) {
    const at = this.held ?? this.cursor, head = ballsOf(figure).at(-1);
    const dx = at ? at.x - head.x : 40, dy = at ? at.y - head.y : 0, far = Math.hypot(dx, dy) || 1;
    figure.lookX = towards(figure.lookX, dx / far * Math.min(1, far / 30), 7, dt);
    figure.lookY = towards(figure.lookY, dy / far * Math.min(1, far / 30), 7, dt);
  }

  melt(figure, dt) {
    const [stays, takes] = LIFE[figure.radii.length > 1 ? 1 : 0];
    figure.idle += dt;
    if (figure.idle < stays) return;
    figure.whole ??= [...figure.radii];
    figure.melt = Math.min(1, (figure.idle - stays) / takes);
    const before = figure.radii.reduce((sum, r) => sum + r * r, 0);
    // The head goes a little faster than the body.
    figure.radii = figure.whole.map((r, i) => r * Math.sqrt(Math.max(0.0001, 1 - figure.melt ** (1.25 - i * 0.12))));
    const lost = (before - figure.radii.reduce((sum, r) => sum + r * r, 0)) * Math.PI;
    if (lost > 0) this.add(figure.x + between(-1, 1) * figure.whole[0], lost * 0.25, 4); // slush
    if (Math.random() < dt * 2.5) this.drip(clamp(figure.x + between(-1, 1) * figure.whole[0], 6, this.width - 6));
    if (figure.dressed !== null) this.dropProps(figure);
    if (figure.melt === 1) this.figures.splice(this.figures.indexOf(figure), 1);
  }

  dropProps(figure) {
    const balls = ballsOf(figure), head = balls.at(-1), body = balls.at(-2), size = figure.whole.at(-1);
    const fall = (kind, x, y, side) => this.props.push({ kind, x, y, vx: side * between(8, 22), vy: 20, angle: side * 0.3, spin: side * between(1, 3), size, age: 0, side });
    for (const [part, at] of Object.entries(DROPS_OFF)) {
      if (figure.melt < at || figure.gone.has(part)) continue;
      figure.gone.add(part);
      if (part === "nose") fall("nose", head.x, head.y, Math.sign(figure.lookX) || 1);
      if (part === "hat") fall("hat", head.x, head.y + 2, 0);
      if (part === "eyes") [-1, 1].forEach((side) => fall("coal", head.x + side * size * 0.35, head.y, side));
      if (part === "arms") [-1, 1].forEach((side) => fall("arm", body.x + side * body.r, body.y, side));
    }
  }
}
