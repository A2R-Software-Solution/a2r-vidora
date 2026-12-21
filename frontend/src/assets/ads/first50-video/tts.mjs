// Sarvam TTS: one WAV per VO line. Key comes only from env SARVAM_API_KEY.
import fs from "node:fs";
import path from "node:path";

const key = process.env.SARVAM_API_KEY;
if (!key) throw new Error("SARVAM_API_KEY not set");
const speaker = process.argv[2] || "anushka";
const outDir = path.resolve("vo", speaker);
fs.mkdirSync(outDir, { recursive: true });

const lines = JSON.parse(fs.readFileSync("vo-lines.json", "utf8"));
for (const [id, text] of Object.entries(lines)) {
  const res = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: { "api-subscription-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      target_language_code: "hi-IN",
      speaker,
      model: "bulbul:v3",
      pace: 1.1,
      speech_sample_rate: 24000,
    }),
  });
  if (!res.ok) { console.error(id, res.status, await res.text()); process.exit(1); }
  const j = await res.json();
  fs.writeFileSync(path.join(outDir, `${id}.wav`), Buffer.from(j.audios.join(""), "base64"));
  console.log("ok", id);
}
