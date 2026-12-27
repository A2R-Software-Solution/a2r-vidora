// The questions and answers shown for one video, oldest first.

const isLocal = (item) => Boolean(item.note);

// Puts a page of history (the server sends the newest first) under what is on
// screen. Answers that are not in that page stay where they are: one that
// finished while the page loaded, or an unfinished one that only exists here.
export function mergeHistory(current, newestFirst) {
  const merged = [...newestFirst].reverse();
  const saved = new Set(merged.map((item) => item.id));
  const shown = new Set(current.map((item) => item.id));
  const savedSince = new Set(merged.filter((item) => !shown.has(item.id)).map((item) => item.question));
  let at = current.some((item) => saved.has(item.id)) ? 0 : merged.length;
  for (const item of current) {
    if (saved.has(item.id)) at = merged.findIndex(({ id }) => id === item.id) + 1;
    // The server kept the full answer to a question that was cut short here.
    else if (!(isLocal(item) && savedSince.has(item.question))) merged.splice(at++, 0, item);
  }
  return merged;
}

const RECENT_MS = 5 * 60 * 1000;

// The saved answer to a question whose stream was cut, or null. knownIds: the
// answers that existed before; null when the history never loaded, and then only
// a recent one counts, as the same question may have been asked last week.
export function findSavedAnswer(newestFirst, question, knownIds, now = Date.now()) {
  return newestFirst.find((item) => item.question === question && (knownIds
    ? !knownIds.has(item.id)
    : Math.abs(now - new Date(item.created_at).getTime()) < RECENT_MS)) ?? null;
}
