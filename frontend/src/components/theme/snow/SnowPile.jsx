import { useEffect, useRef, useState } from "react";
import { ballsOf, FALL, MAX_FIGURES, Pile, ROOM } from "./Pile";
import { paintPile } from "./paintPile";
import { piles } from "./snowStore";
import "./SnowPile.css";

const SIDE = 26; // CSS pixels drawn beside the box, where the window has that much
const WAITS = [140, 30, 0]; // milliseconds between drawings, by the pile's pace
const PLAYING = 14; // moves in the snow that are more than passing through it
const TALL = 200; // on a box higher than this, the hint goes inside it
const pixelRatio = () => Math.min(window.devicePixelRatio || 1, 2);
let hinted = false; // once per page load

// Snow on the top edge of the box this is in. The canvas ignores the pointer;
// small areas over the snow and over each snowball take it.
export default function SnowPile({ amount }) {
  const rootRef = useRef(null);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    const root = rootRef.current, box = root.parentElement;
    const [canvas, bed, ...figures] = root.children;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const pile = new Pile(amount), view = { above: ROOM, height: ROOM + FALL };
    const placed = new Map();
    let frame = 0, last = performance.now(), visible = false, pointer = null, moves = 0;

    const fit = () => {
      const { left, right, width, height } = box.getBoundingClientRect();
      if (!width) return;
      // Never wider than the window, which would make the page scroll sideways.
      view.side = Math.floor(Math.max(0, Math.min(left, document.documentElement.clientWidth - right, SIDE)));
      view.width = width + view.side * 2;
      view.ratio = pixelRatio();
      canvas.width = Math.round(view.width * view.ratio);
      canvas.height = Math.round(view.height * view.ratio);
      Object.assign(canvas.style, { left: `${-view.side}px`, top: `${-ROOM}px`, width: `${view.width}px`, height: `${view.height}px` });
      Object.assign(root.style, { top: `${-box.clientTop}px`, left: `${-box.clientLeft}px`, width: `${width}px`, height: `${height}px` });
      root.classList.toggle("snow-pile--tall", height > TALL);
      pile.resize(width, parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0);
    };

    const put = (node, ...area) => {
      const [x, y, width, height] = area.map(Math.round), key = `${x} ${y} ${width} ${height}`;
      if (placed.get(node) === key) return;
      placed.set(node, key);
      Object.assign(node.style, { transform: `translate(${x}px, ${y}px)`, width: `${width}px`, height: `${height}px` });
    };
    const placeAreas = () => {
      const high = Math.min(22, Math.max(...pile.heights));
      put(bed, 0, -high - 1, pile.width, high + 5);
      figures.slice(0, MAX_FIGURES).forEach((node, i) => {
        if (!pile.figures[i]) return put(node, 0, 0, 0, 0);
        const balls = ballsOf(pile.figures[i]), base = balls[0], top = balls.at(-1), wide = base.r + 6;
        put(node, base.x - wide, -(top.y + top.r + 6), wide * 2, top.y + top.r - base.y + base.r + 6);
      });
    };

    const tick = (now) => {
      const passed = now - last;
      if (view.width && passed >= WAITS[pile.pace]) {
        last = now;
        if (view.ratio !== pixelRatio()) fit();
        pile.advance(Math.min(passed / 1000, 0.15)); // after a pause, continue instead of jumping
        paintPile(ctx, pile, view);
        canvas.style.opacity = pile.cover ** 2 * (3 - 2 * pile.cover);
        placeAreas();
      }
      frame = window.requestAnimationFrame(tick);
    };
    // Out of sight, or on a page the app is keeping hidden, it stands still.
    const run = (entries) => {
      visible = entries.at(-1).isIntersecting;
      window.cancelAnimationFrame(frame);
      if (visible) frame = window.requestAnimationFrame(tick);
    };

    const locate = (event) => {
      const { left, top } = root.getBoundingClientRect();
      return [event.clientX - left, top - event.clientY];
    };
    const explain = () => {
      if (!hinted) setHint(true);
      hinted = true;
    };
    const down = (event) => {
      if (pointer !== null || event.button) return;
      pointer = event.pointerId;
      root.setPointerCapture(pointer);
      root.classList.add("snow-pile--held");
      pile.press(...locate(event));
      explain();
    };
    const move = (event) => {
      if (!visible) return;
      const [x, y] = locate(event);
      if (event.pointerId === pointer) pile.drag(x, y);
      else if (pointer === null && event.pointerType !== "touch" && !event.buttons
        && pile.brush(x, y, event.timeStamp / 1000) && ++moves > PLAYING) explain();
    };
    // The box can be a link, which playing on it must not open or drag away.
    // Letting go outside the snow clicks on whatever is there.
    const ignore = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const holdMenu = (event) => { if (pointer !== null) event.preventDefault(); };
    const up = (event) => {
      if (event.pointerId !== pointer) return;
      window.addEventListener("click", ignore, true);
      window.setTimeout(() => window.removeEventListener("click", ignore, true));
      pointer = null;
      root.classList.remove("snow-pile--held");
      pile.release(event.type === "pointerup");
    };
    const keepFocus = (event) => event.preventDefault(); // someone may be typing in the box

    const sizes = new ResizeObserver(fit);
    const sight = new IntersectionObserver(run);
    sizes.observe(box);
    sight.observe(box);
    root.addEventListener("pointerdown", down);
    root.addEventListener("mousedown", keepFocus);
    root.addEventListener("click", ignore);
    root.addEventListener("contextmenu", holdMenu);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    fit();
    box.style.zIndex = 2; // over the glow that follows the cursor, which would tint the snow
    pile.box = root;
    piles.add(pile);
    return () => {
      piles.delete(pile);
      box.style.zIndex = "";
      window.cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("mousedown", keepFocus);
      root.removeEventListener("click", ignore);
      root.removeEventListener("contextmenu", holdMenu);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [amount]);

  return (
    <div className="snow-pile" ref={rootRef} aria-hidden="true">
      <canvas />
      <div className="snow-bed" />
      {Array.from({ length: MAX_FIGURES }, (_, i) => <div key={i} className="snow-figure" />)}
      {hint && <span className="snow-hint" onAnimationEnd={() => setHint(false)}>
        Drag the snow to roll a ball. Stack two for a snowman.</span>}
    </div>
  );
}
