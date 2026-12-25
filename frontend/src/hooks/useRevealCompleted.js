import { useEffect, useRef } from "react";
import { justCompleted, revealWhenIdle } from "../utils/reveal";

// Scrolls to a job's card (id = prefix + job id) when it completes while the
// page is open. Jobs that were already finished on arrival never scroll.
export function useRevealCompleted(jobs, isPending, prefix) {
  const pending = useRef(new Set());
  const cancel = useRef(null);
  useEffect(() => {
    if (!jobs) return;
    const done = justCompleted(pending.current, jobs);
    pending.current = new Set(jobs.filter(isPending).map((job) => job.id));
    if (!done) return;
    cancel.current?.();
    cancel.current = revealWhenIdle(() => document.getElementById(prefix + done.id));
  }, [jobs, isPending, prefix]);
  useEffect(() => () => cancel.current?.(), []);
}
