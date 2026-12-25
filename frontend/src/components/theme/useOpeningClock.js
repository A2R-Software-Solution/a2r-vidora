import { useEffect } from "react";

const SLOW_DRAW_MS = 9;

// Pixels per CSS pixel for a layer's canvas: sharp enough for moving art, less on weak devices.
export function canvasRatio() {
  const weak = (navigator.deviceMemory ?? 8) <= 4 || (navigator.hardwareConcurrency ?? 8) <= 4;
  return Math.min(window.devicePixelRatio || 1, weak ? 1 : 1.5);
}

// For layers drawn on a canvas: calls draw(ms) every frame with the time since
// the opening began. The time comes from an animation on the canvas itself, so it
// pauses and seeks together with the CSS animations. draw must depend only on ms.
// A layer that is slow to draw is drawn every second frame.
export function useOpeningClock(canvasRef, draw, total) {
  useEffect(() => {
    const clock = canvasRef.current.animate([{ opacity: 1 }, { opacity: 1 }], { duration: total, fill: "forwards" });
    let cost = 0, skipped = false;
    let frame = window.requestAnimationFrame(function tick() {
      frame = window.requestAnimationFrame(tick);
      skipped = cost > SLOW_DRAW_MS && !skipped;
      if (skipped && clock.playState === "running") return;
      const before = performance.now();
      draw(clock.currentTime ?? 0);
      cost = cost * 0.7 + (performance.now() - before) * 0.3;
    });
    return () => { window.cancelAnimationFrame(frame); clock.cancel(); };
  }, [canvasRef, draw, total]);
}
