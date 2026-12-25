import test from "node:test";
import assert from "node:assert/strict";
import { justCompleted, revealWhenIdle } from "./reveal.js";

function setup({ visible = true, calm = false } = {}) {
  let time = 0;
  let tick = null;
  const listeners = {};
  const scrolls = [];
  const win = {
    document: { hidden: false },
    setInterval: (run) => { tick = run; return 1; },
    clearInterval: () => { tick = null; },
    addEventListener: (name, run) => { listeners[name] = run; },
    removeEventListener: (name) => { delete listeners[name]; },
    matchMedia: () => ({ matches: calm }),
  };
  const element = { getClientRects: () => (visible ? [{}] : []), scrollIntoView: (options) => scrolls.push(options) };
  const cancel = revealWhenIdle(() => element, { win, now: () => time });
  return {
    win, scrolls, cancel, listeners,
    fire: (type) => listeners[type]?.({ type }),
    advance: (ms) => { for (let end = time + ms; time < end;) { time += 300; tick?.(); } },
  };
}

test("an idle visitor is taken to the result once", () => {
  const page = setup();
  page.advance(3000);
  assert.deepEqual(page.scrolls, [{ behavior: "smooth", block: "center" }]);
  assert.deepEqual(Object.keys(page.listeners), []);
});

test("typing or dragging delays the scroll until the visitor stops", () => {
  const page = setup();
  page.fire("keydown");
  page.advance(900);
  assert.equal(page.scrolls.length, 0);
  page.fire("pointerdown");
  page.advance(6000);
  assert.equal(page.scrolls.length, 0);
  page.fire("pointerup");
  page.advance(1800);
  assert.equal(page.scrolls.length, 1);
});

test("a background tab scrolls only when the visitor comes back", () => {
  const page = setup();
  page.win.document.hidden = true;
  page.advance(90000);
  assert.equal(page.scrolls.length, 0);
  page.win.document.hidden = false;
  page.advance(300);
  assert.equal(page.scrolls.length, 1);
});

test("hidden results and cancelled waits never scroll; reduced motion jumps", () => {
  const hidden = setup({ visible: false });
  hidden.advance(3000);
  assert.equal(hidden.scrolls.length, 0);
  const cancelled = setup();
  cancelled.cancel();
  cancelled.advance(3000);
  assert.equal(cancelled.scrolls.length, 0);
  const calm = setup({ calm: true });
  calm.advance(300);
  assert.equal(calm.scrolls[0].behavior, "auto");
});

test("only a job that was pending and is now completed counts", () => {
  const pending = new Set(["a", "b"]);
  assert.equal(justCompleted(pending, [{ id: "c", status: "completed" }, { id: "a", status: "failed" }]), undefined);
  assert.equal(justCompleted(pending, [{ id: "b", status: "completed" }]).id, "b");
});
