// Soothing background bed for the ad, synthesised from scratch (no samples, no licences).
//   node music.mjs <seconds> <out.wav>
// D major, 80 BPM, one chord per bar: Dmaj7 - Bm7 - Gmaj7 - A. Soft pad from the start,
// bass + arpeggio from the demo (4s), light beat from the AI scene (8.35s),
// chimes on the offer reveal and the CTA. Times match ad.html's timeline.
import fs from "node:fs";

const DUR = parseFloat(process.argv[2] || "39.3");
const OUT = process.argv[3] || "music.wav";
const SR = 48000, N = Math.ceil(DUR * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const sendL = new Float32Array(N), sendR = new Float32Array(N); // reverb bus

const BEAT = 60 / 80, BAR = BEAT * 4;
const T = { arp: 4.0, beat: 8.35, offer: 21.8, ticket: 25.5, cta: 34.8 };
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const CHORDS = [
  { bass: 38, pad: [57, 61, 62, 66] }, // Dmaj7
  { bass: 35, pad: [57, 59, 62, 66] }, // Bm7
  { bass: 31, pad: [55, 59, 62, 66] }, // Gmaj7
  { bass: 33, pad: [57, 61, 64, 69] }, // A
];
const TAU = Math.PI * 2;
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

function add(i, l, r, send = 0) {
  if (i < 0 || i >= N) return;
  L[i] += l; R[i] += r; sendL[i] += l * send; sendR[i] += r * send;
}

// pad: soft additive voices, three detuned copies spread in stereo
const bars = Math.ceil(DUR / BAR) + 1;
for (let b = 0; b < bars; b++) {
  const ch = CHORDS[b % 4], t0 = b * BAR, len = BAR + 1.4;
  for (const m of ch.pad) for (const [cents, pan] of [[-7, -0.6], [0, 0], [7, 0.6]]) {
    const f = hz(m) * Math.pow(2, cents / 1200);
    const s0 = Math.floor(t0 * SR), s1 = Math.min(N, Math.floor((t0 + len) * SR));
    for (let i = s0; i < s1; i++) {
      const t = i / SR - t0;
      const env = smooth(t / 0.9) * (1 - smooth((t - BAR) / 1.4));
      const ph = TAU * f * (i / SR);
      const v = (Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.08 * Math.sin(3 * ph)) * env * 0.022 * (1 + 0.15 * Math.sin(TAU * 0.25 * i / SR));
      add(i, v * (1 - pan) * 0.7, v * (1 + pan) * 0.7, 0.35);
    }
  }
  // sub bass from the demo onwards
  if (t0 + BAR > T.arp) {
    const f = hz(ch.bass + 12), s0 = Math.floor(t0 * SR), s1 = Math.min(N, Math.floor((t0 + BAR + 0.3) * SR));
    for (let i = s0; i < s1; i++) {
      const t = i / SR - t0, g = smooth((i / SR - T.arp) / 2);
      const env = smooth(t / 0.15) * (1 - smooth((t - BAR) / 0.3)) * (0.7 + 0.3 * Math.exp(-t * 2));
      const v = (Math.sin(TAU * f * i / SR) + 0.2 * Math.sin(TAU * 2 * f * i / SR)) * env * 0.09 * g;
      add(i, v, v);
    }
  }
}

// arpeggio plucks on eighth notes
function pluck(t0, m, amp, pan, decay = 4.5) {
  const f = hz(m), s0 = Math.floor(t0 * SR), s1 = Math.min(N, s0 + Math.floor(1.6 * SR));
  for (let i = s0; i < s1; i++) {
    const t = i / SR - t0;
    const env = Math.min(1, t / 0.004) * Math.exp(-t * decay);
    const ph = TAU * f * t;
    const v = (Math.sin(ph) + 0.3 * Math.sin(2 * ph) * Math.exp(-t * 8) + 0.1 * Math.sin(3 * ph) * Math.exp(-t * 12)) * env * amp;
    add(i, v * (1 - pan), v * (1 + pan), 0.6);
  }
}
const PATTERN = [0, 2, 1, 3, 2, 1, 3, 2];
for (let k = Math.ceil(T.arp / (BEAT / 2)); k * BEAT / 2 < DUR - 1.5; k++) {
  const t0 = k * BEAT / 2, ch = CHORDS[Math.floor(t0 / BAR) % 4];
  const g = smooth((t0 - T.arp) / 3);
  pluck(t0, ch.pad[PATTERN[k % 8]] + 12, 0.045 * g * (k % 2 ? 0.75 : 1), k % 2 ? 0.35 : -0.35);
}

// light beat: soft kick on 1 and 3, shaker on off-beats
let seed = 7;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
for (let k = Math.ceil(T.beat / (BEAT / 2)); k * BEAT / 2 < DUR - 2.5; k++) {
  const t0 = k * BEAT / 2, g = smooth((t0 - T.beat) / 2) * (t0 > T.cta ? 0.5 : 1);
  if (k % 4 === 0) {
    const s0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let i = 0; i < 0.5 * SR && s0 + i < N; i++) {
      const t = i / SR;
      ph += TAU * (50 + 70 * Math.exp(-t * 30)) / SR;
      const v = Math.sin(ph) * Math.exp(-t * 8) * 0.16 * g;
      add(s0 + i, v, v);
    }
  }
  if (k % 2 === 1) {
    const s0 = Math.floor(t0 * SR);
    let prev = 0;
    for (let i = 0; i < 0.12 * SR && s0 + i < N; i++) {
      const n = noise(), hp = n - prev; prev = n; // crude high-pass
      const v = hp * Math.exp(-(i / SR) * 45) * 0.018 * g;
      add(s0 + i, v * 0.7, v * 1.3, 0.2);
    }
  }
}

// chimes
function chime(t0, m, amp) {
  for (const [mul, a, d] of [[1, 1, 2.2], [2.76, 0.4, 4], [5.4, 0.18, 7]]) {
    const f = hz(m) * mul, s0 = Math.floor(t0 * SR), s1 = Math.min(N, s0 + Math.floor(3 * SR));
    for (let i = s0; i < s1; i++) {
      const t = i / SR - t0;
      const v = Math.sin(TAU * f * t) * Math.min(1, t / 0.003) * Math.exp(-t * d) * amp * a;
      add(i, v, v, 0.8);
    }
  }
}
[[T.offer, [86, 90, 93]], [T.ticket, [81, 86, 90, 93]], [T.cta, [74, 78, 81, 86]]].forEach(([t, notes]) =>
  notes.forEach((m, j) => chime(t + j * 0.09, m, 0.05)));

// Schroeder reverb on the send bus
function reverb(inp, offset) {
  const out = new Float32Array(N);
  for (const [ms, fb] of [[29.7, 0.8], [37.1, 0.79], [41.1, 0.78], [43.7, 0.77]]) {
    const d = Math.floor((ms + offset) * SR / 1000), buf = new Float32Array(d);
    let p = 0, lp = 0;
    for (let i = 0; i < N; i++) {
      const y = buf[p];
      lp = y * 0.6 + lp * 0.4; // damping
      buf[p] = inp[i] + lp * fb;
      out[i] += y * 0.25;
      p = (p + 1) % d;
    }
  }
  for (const [ms, g] of [[5, 0.7], [1.7, 0.7]]) {
    const d = Math.floor(ms * SR / 1000), buf = new Float32Array(d);
    let p = 0;
    for (let i = 0; i < N; i++) {
      const b = buf[p], y = -g * out[i] + b;
      buf[p] = out[i] + g * y;
      out[i] = y;
      p = (p + 1) % d;
    }
  }
  return out;
}
const rvL = reverb(sendL, 0), rvR = reverb(sendR, 2.3);

// master: reverb mix, fades, soft clip, normalise to -1 dBFS
let peak = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR, fade = smooth(t / 1.2) * (1 - smooth((t - (DUR - 2.2)) / 2.2));
  L[i] = Math.tanh((L[i] + rvL[i] * 0.45) * 1.2) * fade;
  R[i] = Math.tanh((R[i] + rvR[i] * 0.45) * 1.2) * fade;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const gain = 0.89 / peak;
const data = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
  data.writeInt16LE(Math.round(L[i] * gain * 32767), i * 4);
  data.writeInt16LE(Math.round(R[i] * gain * 32767), i * 4 + 2);
}
const hdr = Buffer.alloc(44);
hdr.write("RIFF", 0); hdr.writeUInt32LE(36 + data.length, 4); hdr.write("WAVE", 8);
hdr.write("fmt ", 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 4, 28); hdr.writeUInt16LE(4, 32); hdr.writeUInt16LE(16, 34);
hdr.write("data", 36); hdr.writeUInt32LE(data.length, 40);
fs.writeFileSync(OUT, Buffer.concat([hdr, data]));
console.log("wrote", OUT, DUR + "s");
