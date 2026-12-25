import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { createTheme, deleteTheme, getThemes, updateTheme } from "../../api/adminApi";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { errorText } from "../../utils/adminError";
import { formatIst, fromIstInput, OPENINGS, readTheme, toIstInput } from "../../utils/siteTheme";
import LoadBoundary from "../../components/common/LoadBoundary";
import OpeningPlayer from "../../components/theme/OpeningPlayer";
import SnowLedge from "../../components/theme/snow/SnowLedge";
import Table from "./Table";

const ThemeEffect = lazy(() => import("../../components/theme/ThemeEffect"));

const OPENING_LABELS = { new_year: "New Year: countdown and fireworks", christmas: "Christmas: star lantern and Santa", message: "Your message with the logo", none: "No opening" };
const EFFECT_LABELS = { snow: "Snow", confetti: "Confetti", sparkles: "Sparkles", none: "No effect" };
const INTENSITY_LABELS = { low: "Low", medium: "Medium", high: "High" };
const STATUS_LABELS = { live: "Live", scheduled: "Scheduled", overridden: "Running, but hidden by another theme", expired: "Expired", off: "Off" };
const TEMPLATES = [
  { label: "New Year", opening: "new_year", effect: "confetti" },
  { label: "Christmas", opening: "christmas", effect: "snow" },
  { label: "Winter", opening: "none", effect: "snow" },
  { label: "Custom", opening: "message", effect: "sparkles" },
];
const DEFAULT_COLOR = "#ff6b35";
const EMPTY = { name: "", opening: "new_year", effect: "confetti", message: "", ownColor: false, color: DEFAULT_COLOR,
  intensity: "medium", starts: "", ends: "" };

const draftOf = (t) => ({ name: t.name, opening: t.opening, effect: t.effect, message: t.message || "",
  ownColor: !!t.accent_color, color: t.accent_color || DEFAULT_COLOR, intensity: t.intensity,
  starts: toIstInput(t.starts_at), ends: toIstInput(t.ends_at) });

function problemWith(draft) {
  if (!draft.name.trim()) return "Give the theme a name.";
  if (draft.opening === "none" && draft.effect === "none") return "Choose an opening, an effect, or both.";
  if (draft.opening === "message" && !draft.message.trim()) return "Write the message for the opening.";
  const start = draft.starts ? Date.parse(fromIstInput(draft.starts)) : Date.now();
  if (draft.ends && Date.parse(fromIstInput(draft.ends)) <= start) return "The end must be after the start.";
  return "";
}

function fieldsOf(draft, editing) {
  const fields = { name: draft.name.trim(), opening: draft.opening, effect: draft.effect, message: draft.message.trim() || null,
    accent_color: draft.ownColor ? draft.color : null, intensity: draft.intensity };
  // The inputs hold whole minutes, so an untouched date is left out to keep its seconds.
  const before = editing && draftOf(editing);
  if (!before || draft.starts !== before.starts) fields.starts_at = fromIstInput(draft.starts) || new Date().toISOString();
  if (!before || draft.ends !== before.ends) fields.ends_at = fromIstInput(draft.ends);
  return fields;
}

const Options = ({ labels }) => Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>);

function ThemeForm({ editing, onSaved, onCancel }) {
  const [draft, setDraft] = useState(editing ? draftOf(editing) : EMPTY);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const reducedMotion = useReducedMotion();
  const set = (key) => (e) => setDraft({ ...draft, [key]: e.target.value });
  const stop = useCallback(() => setPlaying(false), []);
  const preview = readTheme({ id: "preview", opening: draft.opening, effect: draft.effect, message: draft.message.trim(),
    accent_color: draft.ownColor ? draft.color : null, intensity: draft.intensity });

  const applyTemplate = ({ label, opening, effect }) => setDraft({ ...draft, opening, effect,
    name: !draft.name || TEMPLATES.some((t) => t.label === draft.name) ? label : draft.name });

  const save = async (event) => {
    event.preventDefault();
    const problem = problemWith(draft);
    setMessage(problem);
    if (problem) return;
    setSaving(true);
    try {
      if (editing) await updateTheme(editing.id, fieldsOf(draft, editing));
      else await createTheme(fieldsOf(draft));
      onSaved();
    } catch (e) {
      setMessage(errorText(e));
      setSaving(false);
    }
  };

  return (
    <form className="admin-coupon-form admin-theme-form" onSubmit={save}>
      <h2>{editing ? `Edit ${editing.name}` : "New theme"}</h2>
      {!editing && <div className="ad-pills" role="group" aria-label="Start from a template">
        {TEMPLATES.map((t) => <button key={t.label} type="button" onClick={() => applyTemplate(t)}>{t.label}</button>)}
      </div>}
      <div className="admin-settings">
        <label className="admin-setting">Name
          <input value={draft.name} onChange={set("name")} required maxLength={60} placeholder="New Year" />
          <span className="admin-muted">Only admins see this.</span></label>
        <label className="admin-setting">Opening
          <select value={draft.opening} onChange={set("opening")}><Options labels={OPENING_LABELS} /></select>
          <span className="admin-muted">Full screen for about 5 to 6 seconds, once a day per visitor.</span></label>
        <label className="admin-setting">Message
          <input value={draft.message} onChange={set("message")} maxLength={80} disabled={draft.opening === "none"}
            required={draft.opening === "message"} placeholder={OPENINGS[draft.opening] || ""} />
          <span className="admin-muted">Shown in the opening. {draft.message.length}/80</span></label>
        <label className="admin-setting">Effect
          <select value={draft.effect} onChange={set("effect")}><Options labels={EFFECT_LABELS} /></select>
          <span className="admin-muted">Runs behind the content on every page. Snow also settles on the boxes of the home page and of every tool, where visitors can play with it.</span></label>
        <label className="admin-setting">Amount
          <select value={draft.intensity} onChange={set("intensity")} disabled={draft.effect === "none"}><Options labels={INTENSITY_LABELS} /></select>
          <span className="admin-muted">The same on every page. An open video has no effect.</span></label>
        <div className="admin-setting"><span>Colour</span>
          <span className="admin-setting-input">
            <label><input type="checkbox" checked={draft.ownColor} onChange={(e) => setDraft({ ...draft, ownColor: e.target.checked })} /> My colour</label>
            {draft.ownColor && <input type="color" value={draft.color} onChange={set("color")} aria-label="Theme colour" />}</span>
          <span className="admin-muted">For the opening text, confetti and sparkles. Snow keeps its own.</span></div>
        <label className="admin-setting">Starts (IST)
          <input type="datetime-local" value={draft.starts} onChange={set("starts")} min="2000-01-01T00:00" max="2100-12-31T00:00" />
          <span className="admin-muted">Empty: starts now.</span></label>
        <label className="admin-setting">Ends (IST)
          <input type="datetime-local" value={draft.ends} onChange={set("ends")} min="2000-01-01T00:00" max="2100-12-31T00:00" />
          <span className="admin-muted">Empty: runs until you turn it off.</span></label>
      </div>

      <h3>Preview</h3>
      {reducedMotion
        ? <p className="admin-muted">Your device is set to reduce motion, so animations are off here, as they are for such visitors.</p>
        : <>
            <div className="admin-theme-preview">
              {preview?.effect
                ? <LoadBoundary resetKey={preview.effect}><Suspense fallback={null}><ThemeEffect contained effect={preview.effect} intensity={preview.intensity} accentColor={preview.accentColor} /></Suspense></LoadBoundary>
                : <span className="admin-muted">No effect</span>}
              {preview?.effect === "snow" && <div className="admin-theme-box">https://www.youtube.com/watch?v=...<SnowLedge /></div>}
            </div>
            <button type="button" className="admin-link" disabled={!preview?.opening} onClick={() => setPlaying(true)}>Play the opening</button>
            {playing && preview?.opening && <LoadBoundary><Suspense fallback={null}><OpeningPlayer theme={preview} onDone={stop} /></Suspense></LoadBoundary>}
          </>}

      <div className="admin-savebar">
        <button type="submit" className="admin-button" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Create theme"}</button>
        <button type="button" className="admin-link" onClick={onCancel}>Cancel</button>
        {message && <span role="alert">{message}</span>}
      </div>
    </form>
  );
}

export default function Themes() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null); // null, "new" or the theme being edited
  const [busy, setBusy] = useState("");

  const load = useCallback((signal) => getThemes(signal).then((r) => { setRows(r.data); setError(""); }).catch((e) => {
    if (!signal?.aborted) setError(errorText(e));
  }), []);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (theme, question, request) => {
    if (question && !window.confirm(question)) return;
    setBusy(theme.id);
    try {
      await request();
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const toggle = (t) => act(t, t.active && `Turn off ${t.name}?`, () => updateTheme(t.id, { active: !t.active }));
  const remove = (t) => act(t, `Delete ${t.name}? This cannot be undone.`, () => deleteTheme(t.id));

  return (
    <>
      <p className="admin-muted">A theme plays a short opening and an effect across the site. If two run at once, the one that
        started last is shown. Changes reach visitors within about 90 seconds, on their next page load.</p>
      {error && <p className="admin-error" role="alert">{error}</p>}
      {!rows && !error && <p className="admin-muted">Loading…</p>}
      {rows && <>
        {form
          ? <ThemeForm key={form === "new" ? "new" : form.id} editing={form === "new" ? null : form}
              onCancel={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />
          : <button type="button" className="admin-button" onClick={() => setForm("new")}>New theme</button>}
        <h2>All themes</h2>
        <Table rows={rows} columns={[
          ["Name", (t) => <strong>{t.name}</strong>],
          ["Status", (t) => STATUS_LABELS[t.status] || t.status],
          ["Opening", (t) => (OPENING_LABELS[t.opening] || t.opening).split(":")[0]],
          ["Effect", (t) => (t.effect === "none" ? EFFECT_LABELS.none : `${EFFECT_LABELS[t.effect] || t.effect}, ${t.intensity}`)],
          ["Starts (IST)", (t) => formatIst(t.starts_at)],
          ["Ends (IST)", (t) => (t.ends_at ? formatIst(t.ends_at) : "When turned off")],
          ["", (t) => (
            <span className="admin-coupon-actions">
              <button type="button" className="admin-link" onClick={() => setForm(t)}>Edit</button>
              <button type="button" className="admin-link" disabled={busy === t.id} onClick={() => toggle(t)}>{t.active ? "Turn off" : "Turn on"}</button>
              <button type="button" className="admin-link" disabled={busy === t.id || form?.id === t.id} onClick={() => remove(t)}>Delete</button>
            </span>)],
        ]} />
      </>}
    </>
  );
}
