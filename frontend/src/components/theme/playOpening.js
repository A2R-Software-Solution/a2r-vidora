const READY_FRAME_MS = 34;
const QUICK_FRAMES = 6;
const SHORTEST_WAIT_MS = 300; // the first frames are quick, before the scene is really painted
const LONGEST_WAIT_MS = 1500;
const TOO_SLOW_MS = 140;
const TOO_SLOW_FRAMES = 8;

// Runs the opening's timeline. The first paint of the whole scene is slow, so
// everything waits behind the closed curtains until frames come quickly, then
// starts together. A device that still cannot keep up gets the site instead.
// Returns a function that stops it.
export function playOpening(root, total, onDone) {
  const waiting = root.getAnimations({ subtree: true }).filter((a) => a.animationName !== "to-in");
  waiting.forEach((a) => a.pause());
  const asked = performance.now();
  let last = asked, quick = 0, slow = 0, playing = false, timer = 0;
  let frame = window.requestAnimationFrame(function check(now) {
    frame = window.requestAnimationFrame(check);
    const passed = now - last;
    last = now;
    if (!playing) {
      quick = passed < READY_FRAME_MS ? quick + 1 : 0;
      const waited = now - asked;
      if (waited < SHORTEST_WAIT_MS || (quick < QUICK_FRAMES && waited < LONGEST_WAIT_MS)) return;
      playing = true;
      waiting.forEach((a) => a.play());
      // A timer, not the end of an animation, so it always closes.
      timer = window.setTimeout(onDone, total);
      return;
    }
    // A single long gap is a hidden tab or a hiccup, not a slow device.
    slow = passed > TOO_SLOW_MS ? slow + 1 : 0;
    if (slow >= TOO_SLOW_FRAMES) onDone();
  });
  // Frames stop in a hidden tab, so this closes an opening that never got to start.
  const fallback = window.setTimeout(onDone, total + LONGEST_WAIT_MS + 1000);
  return () => {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    window.clearTimeout(fallback);
  };
}
