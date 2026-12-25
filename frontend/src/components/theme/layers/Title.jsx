import "./Title.css";

// Emoji (flags, keycaps, skin tones, joined families) stay whole and are kept
// out of the metal gradient, which would paint over their own colours.
const EMOJI = /((?:\p{RI}{2}|[0-9#*]\uFE0F?\u20E3|\p{ExtPict}(?:\p{ExtPict}|\p{EMod}|\uFE0F|\u200D|[\u{E0020}-\u{E007F}])*)+)/u;
const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const LTR = /[\p{Script=Latin}\p{Script=Devanagari}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// Rough width in em, only used to choose a font size.
function widthOf(text) {
  let em = 0;
  // The joined parts of an emoji family are drawn as one.
  for (const c of text.replace(/\u200D\p{ExtPict}/gu, "")) {
    if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(c)) continue;
    if (/\p{ExtPict}/u.test(c)) em += 1.35;
    else if (CJK.test(c)) em += 1;
    else if (/\p{Mc}/u.test(c)) em += 0.32;
    else if (/\p{Script=Devanagari}/u.test(c)) em += 0.72;
    else if (/[mwMW@%&]/.test(c)) em += 0.95;
    else if (/[ iljtfrI.,'!:;|]/.test(c)) em += 0.4;
    else if (/[\p{Lu}\p{Nd}]/u.test(c)) em += 0.76;
    else em += 0.62;
  }
  return Math.max(em, 0.5);
}

function layoutOf(text) {
  const words = text.trim().split(/\s+/);
  const joined = words.join(" ");
  // Animated words are separate boxes, which browsers do not reorder, so text
  // that mixes both directions moves as one piece to keep its reading order.
  const mixed = RTL.test(joined) && LTR.test(joined);
  const letters = /^[\x20-\x7e]+$/.test(joined) && joined.length <= 24 && words.every((w) => w.length <= 12);
  const units = mixed ? [joined] : words;
  return {
    letters,
    words: units.map((word) => (letters ? [...word] : [word])),
    total: widthOf(joined),
    // Chinese, Japanese, Korean and emoji can break between any two characters.
    longest: Math.max(...words.map((w) => (CJK.test(w) || EMOJI.test(w) ? Math.min(widthOf(w), 8) : widthOf(w)))),
  };
}

const Glyphs = ({ text }) => text.split(EMOJI).map((part, i) => part
  && <span key={i} className={i % 2 ? "ti-emoji" : "ti-ink"}>{part}</span>);

// One copy of the lettering. The shadow, metal and light copies share the same
// layout, so they sit exactly on top of each other.
function Lettering({ words, kind }) {
  const last = Math.max(words.flat().length - 1, 1);
  const starts = words.map((_, i) => words.slice(0, i).flat().length);
  return (
    <p className={`ti-copy ti-copy--${kind}`} dir="auto">
      {words.map((word, w) => [
        w > 0 && " ",
        <span key={w} className="ti-word">
          {word.map((unit, i) => (
            <span key={i} className="ti-unit" style={{ "--ti-at": (starts[w] + i) / last }}><Glyphs text={unit} /></span>
          ))}
        </span>,
      ])}
    </p>
  );
}

const Logo = () => (
  <svg className="ti-logo" viewBox="0 0 64 64">
    <defs>
      <linearGradient id="ti-logo-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ff8a5c" /><stop offset=".45" stopColor="#ff6b35" /><stop offset="1" stopColor="#e2501b" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#ti-logo-fill)" />
    <rect x="3" y="3" width="58" height="58" rx="15" fill="none" stroke="#fff" strokeOpacity=".28" strokeWidth="1.5" />
    <path d="M25 19.5v25a2 2 0 0 0 3 1.7l20-12.5a2 2 0 0 0 0-3.4L28 17.8a2 2 0 0 0-3 1.7z" fill="#fff" />
  </svg>
);

const LEAF = "M0 0C5-3 5-9 10-9 11-5 14-10 19-9 19-5 23-8 28-3 23-2 22 3 18 2 15 0 13 5 9 4 7 1 4 3 0 0z";
const Holly = () => (
  <svg className="ti-mark" viewBox="-32 -14 64 26">
    <defs>
      <linearGradient id="ti-leaf" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#8fd3a0" /><stop offset=".5" stopColor="#2f8a55" /><stop offset="1" stopColor="#12472f" />
      </linearGradient>
      <radialGradient id="ti-berry" cx=".35" cy=".3" r=".8">
        <stop offset="0" stopColor="#ffc2b8" /><stop offset=".35" stopColor="#e0323c" /><stop offset="1" stopColor="#6d0c1a" />
      </radialGradient>
    </defs>
    {[1, -1].map((side) => (
      <g key={side} transform={`scale(${side} 1) translate(2 1) rotate(-6)`}>
        <path d={LEAF} fill="url(#ti-leaf)" />
        <path d="M1 0Q13-4 26-3" fill="none" stroke="#d8f5dc" strokeOpacity=".6" strokeWidth=".7" />
      </g>
    ))}
    {[[-3.6, 1], [3.6, 1], [0, -4.4]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="3.7" fill="url(#ti-berry)" />)}
  </svg>
);

const Sparkle = ({ className }) => (
  <svg className={className} viewBox="-12 -12 24 24">
    <path d="M0-12Q1.2-1.2 12 0 1.2 1.2 0 12-1.2 1.2-12 0-1.2-1.2 0-12z" fill="currentColor" />
  </svg>
);

export default function Title({ text, scene }) {
  const { words, letters, total, longest } = layoutOf(text);
  const size = total <= 4 ? "short" : total <= 17 ? "medium" : "long";
  return (
    <div className={`ti-root ti-root--${scene} ti-root--${size}${letters ? " ti-root--letters" : ""}`} style={{ "--ti-longest": longest.toFixed(2), "--ti-total": total.toFixed(2) }}>
      <p className="ti-spoken" dir="auto">{text}</p>
      <div className="ti-drift" aria-hidden="true">
        <div className="ti-halo" />
        {scene === "message" && <Logo />}
        <div className="ti-stack">
          <Lettering words={words} kind="shadow" />
          <Lettering words={words} kind="metal" />
          <div className="ti-light"><div className="ti-light-hold"><Lettering words={words} kind="light" /></div></div>
        </div>
        <div className="ti-flourish">
          <i className="ti-line ti-line--start" />
          {scene === "christmas" ? <Holly /> : <Sparkle className="ti-mark" />}
          <i className="ti-line ti-line--end" />
          {scene === "new_year" && [1, 2, 3, 4].map((n) => <Sparkle key={n} className={`ti-glint ti-glint--${n}`} />)}
        </div>
      </div>
    </div>
  );
}
