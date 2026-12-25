// Festival themes: which animation runs where, and the admin form's dates.
export const OPENINGS = { new_year: "Happy New Year", christmas: "Merry Christmas", message: "" };
export const EFFECTS = ["snow", "confetti", "sparkles"];
export const INTENSITIES = ["low", "medium", "high"];

const SEEN_KEY = "vidora_theme_opening";
const OPENING_PATHS = new Set(["/", "/pricing", "/downloader", "/reels", "/analyze", "/song-merger"]);
const TOOL_PATHS = new Set(["/reels", "/analyze", "/song-merger"]);

// The server's theme with anything this version cannot show removed, or null
// when nothing is left to show.
export function readTheme(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const message = typeof raw.message === "string" ? raw.message : "";
  let opening = typeof raw.opening === "string" && Object.hasOwn(OPENINGS, raw.opening) ? raw.opening : null;
  if (opening === "message" && !message) opening = null;
  const effect = EFFECTS.includes(raw.effect) ? raw.effect : null;
  const endsAt = raw.ends_at ? Date.parse(raw.ends_at) : null;
  if ((!opening && !effect) || (endsAt !== null && !(endsAt > now))) return null;
  return {
    id: String(raw.id), opening, effect, endsAt,
    text: message || OPENINGS[opening] || "",
    accentColor: /^#[0-9a-f]{6}$/i.test(raw.accent_color) ? raw.accent_color : null,
    intensity: INTENSITIES.includes(raw.intensity) ? raw.intensity : "medium",
  };
}

// The opening stays off reading pages, where people arrive from a search. Tools
// get a light effect, and none while a video's workspace is open.
export function themeForPage(path, { workspaceOpen = false } = {}) {
  const working = workspaceOpen && (path === "/reels" || path === "/analyze");
  return {
    opening: OPENING_PATHS.has(path) && !working,
    effect: path !== "/admin" && !working,
    light: TOOL_PATHS.has(path),
  };
}

const seenMark = (id, now) => `${id}:${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

// Each theme's opening plays once a day on a device. Without storage it plays once per page load.
export function openingSeen(id, now = new Date()) {
  try { return localStorage.getItem(SEEN_KEY) === seenMark(id, now); } catch { return false; }
}
export function markOpeningSeen(id, now = new Date()) {
  try { localStorage.setItem(SEEN_KEY, seenMark(id, now)); } catch { /* storage is blocked */ }
}

// Admin dates are typed and shown in India time, whatever the computer's timezone.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const toIstInput = (iso) => (iso ? new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 16) : "");
export const fromIstInput = (value) => (value ? new Date(`${value.slice(0, 16)}:00+05:30`).toISOString() : null);
export const formatIst = (iso) => new Date(iso).toLocaleString("en-IN",
  { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
