// Render ad.html frame by frame with headless Chrome, mux with the Sarvam VO.
//   node render.mjs stills 1 5 10        -> out/still-<t>.png
//   node render.mjs video priya          -> out/vidora-first50-priya.mp4
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const AD = "d:/coding/A2R/vidoraai/frontend/src/assets/ads/first50-video/ad.html";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const FPS = 30;
// VO line -> start second (matches SUBS in ad.html; s7/s8 have no subtitle)
const VO_START = { s1: 0.2, s3: 4.1, s4: 8.45, s5: 13.6, s6: 19.4, s7: 22.05, s8: 28.95 };

const [mode, ...args] = process.argv.slice(2);
fs.mkdirSync("out", { recursive: true });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--allow-file-access-from-files", "--hide-scrollbars"] });
const page = await browser.newPage();
await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(AD).href, { waitUntil: "load" });
await page.evaluate(async () => { await document.fonts.ready; });
const stage = await page.$("#stage");
const END = await page.evaluate(() => window.END);

async function frame(t, type = "jpeg") {
  await page.evaluate((t) => window.seek(t), t);
  return stage.screenshot({ type, ...(type === "jpeg" ? { quality: 95 } : {}) });
}

if (mode === "stills") {
  for (const t of args) fs.writeFileSync(`out/still-${t}.png`, await frame(parseFloat(t), "png"));
  console.log("stills done");
} else if (mode === "video") {
  const voice = args[0] || "priya";
  const silent = `out/video-silent.mp4`;
  if (!args.includes("--audio-only")) {
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
      "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent], { stdio: ["pipe", "inherit", "inherit"] });
    const n = Math.round(END * FPS);
    for (let i = 0; i < n; i++) {
      const buf = await frame(i / FPS);
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
      if (i % 60 === 0) console.log(`frame ${i}/${n}`);
    }
    ff.stdin.end();
    await new Promise((r) => ff.on("close", r));
  }
  // VO mix: each line delayed to its start, mixed, normalised, padded to END.
  const ids = Object.keys(VO_START);
  const inputs = ids.flatMap((id) => ["-i", path.join("vo", voice, `${id}.wav`)]);
  const chains = ids.map((id, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(VO_START[id] * 1000)}:all=1[a${i}]`).join(";");
  const mix = `${chains};${ids.map((_, i) => `[a${i}]`).join("")}amix=inputs=${ids.length}:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=9,apad,atrim=0:${END}[aout]`;
  const out = `out/vidora-first50-${voice}.mp4`;
  await new Promise((res, rej) => {
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, ...inputs, "-filter_complex", mix, "-map", "0:v", "-map", "[aout]",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", out], { stdio: "inherit" });
    ff.on("close", (c) => (c ? rej(new Error("ffmpeg " + c)) : res()));
  });
  console.log("wrote", out);
}
await browser.close();
