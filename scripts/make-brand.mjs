/**
 * Builds every logo file the site serves. Re-run after changing the logo:
 *
 *   node scripts/make-brand.mjs
 *
 * The letters come from the original artwork (public/logo.JPG). The wave is
 * drawn here, from the same curve for the wordmark, the dividers and the icons.
 * Drawing needs a browser canvas, so this drives a headless Edge or Chrome
 * (set BROWSER to its path if it is not in the default Windows location).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BROWSER = process.env.BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9347;

/** Runs inside the browser: returns every file as { path: base64 | text }. */
async function draw(sourceUrl) {
  const INK = "26,23,19";
  const PAPER = "247,245,240";
  const NAVY = "#07182A";
  const CREAM = "#F5F4EF";

  // The wave, on a 1000 x 1000 box: three humps shared by every version.
  const humps = [
    [[210, 415], [300, 415], [280, 645], [365, 645]],
    [[365, 645], [440, 645], [430, 380], [505, 380]],
    [[505, 380], [580, 380], [560, 645], [640, 645]],
  ];
  // Standalone (icons): the ends flick free.
  const mark = [
    [[100, 500], [135, 440], [165, 415], [210, 415]],
    ...humps,
    [[640, 645], [745, 645], [750, 375], [900, 380]],
  ];
  // In the wordmark and dividers: the ends level out to meet the hairlines.
  const inline = [
    [[100, 400], [145, 400], [165, 415], [210, 415]],
    ...humps,
    [[640, 645], [745, 645], [755, 400], [900, 400]],
  ];

  const bez = (p, t) => {
    const u = 1 - t;
    return [0, 1].map((i) => u * u * u * p[0][i] + 3 * u * u * t * p[1][i] + 3 * u * t * t * p[2][i] + t * t * t * p[3][i]);
  };

  /** Short strokes along the curve, heavier on the way down, pointed at the ends. */
  function brush(segments, { thick, hair, tip = 0.1, window = 45 }) {
    const pts = segments.flatMap((s, k) => Array.from({ length: k ? 300 : 301 }, (_, i) => bez(s, (i + (k ? 1 : 0)) / 300)));
    const len = [0];
    for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = len.at(-1);
    const nib = (-45 * Math.PI) / 180;
    const raw = pts.map((_, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      return hair + (thick - hair) * Math.sin(Math.atan2(b[1] - a[1], b[0] - a[0]) - nib) ** 2;
    });
    const width = pts.map((_, i) => {
      const from = Math.max(0, i - window);
      const to = Math.min(raw.length, i + window + 1);
      const mean = raw.slice(from, to).reduce((s, v) => s + v, 0) / (to - from);
      const e = Math.min(1, Math.min(len[i], total - len[i]) / (total * 0.14));
      return mean * (tip + (1 - tip) * e * e * (3 - 2 * e));
    });
    const strokes = [];
    for (let i = 0; i < pts.length - 1; i += 6) {
      const j = Math.min(pts.length - 1, i + 6);
      strokes.push({ from: pts[i], via: pts.slice(i + 1, j + 1), width: (width[i] + width[j]) / 2 });
    }
    return strokes;
  }

  function paint(ctx, strokes, colour) {
    ctx.strokeStyle = colour;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const s of strokes) {
      ctx.lineWidth = s.width;
      ctx.beginPath();
      ctx.moveTo(...s.from);
      for (const p of s.via) ctx.lineTo(...p);
      ctx.stroke();
    }
  }

  const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
  const png = (c) => c.toDataURL("image/png").split(",")[1];

  const source = new Image();
  source.src = sourceUrl;
  await source.decode();

  /** The letters alone, keyed off the near-white background, in one colour. */
  function letters(rgb) {
    const c = canvas(source.width, source.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(source, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height);
    const px = data.data;
    const lum = (i) => (px[i] + px[i + 1] + px[i + 2]) / 3;
    const background = lum(0);
    const [r, g, b] = rgb.split(",").map(Number);
    for (let i = 0; i < px.length; i += 4) {
      const a = Math.max(0, Math.min(1, (background - lum(i)) / (background - 20)));
      px.set([r, g, b, a > 0.07 ? a * 255 : 0], i);
    }
    ctx.putImageData(data, 0, 0);
    // Remove the artwork's own hairlines and wave, keeping the dot on the "i".
    ctx.clearRect(0, 0, c.width, 342);
    ctx.clearRect(405, 342, 180, 32);
    ctx.clearRect(585, 342, 55, 12);
    return c;
  }

  // Geometry below is in the pixel coordinates of logo.JPG.
  const flourish = brush(
    inline.map((s) => s.map(([x, y]) => [428 + (x - 100) * 0.2225, 327.2 + (y - 400) * 0.178])),
    { thick: 15, hair: 4.5, tip: 0.2, window: 90 }
  );
  function rules(ctx, rgb) {
    for (const [from, to] of [[236, 429], [632, 787]]) {
      ctx.fillStyle = `rgba(${rgb},0.68)`;
      ctx.fillRect(from, 326, to - from, 1);
      ctx.fillStyle = `rgba(${rgb},0.95)`;
      ctx.fillRect(from, 327, to - from, 1);
    }
    paint(ctx, flourish, `rgb(${rgb})`);
  }

  /** A window onto the artwork: crop origin and size in logo.JPG pixels. */
  function crop(rgb, x, y, w, h, withLetters, scale = 1) {
    const c = canvas(Math.round(w * scale), Math.round(h * scale));
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.scale(scale, scale);
    ctx.translate(-x, -y);
    if (withLetters) ctx.drawImage(letters(rgb), 0, 0);
    rules(ctx, rgb);
    return c;
  }

  const files = {};
  for (const [tone, rgb] of [["ink", INK], ["paper", PAPER]]) {
    files[`public/brand/logo-${tone}.png`] = png(crop(rgb, 227, 311, 574, 171, true));
    files[`public/brand/rule-${tone}.png`] = png(crop(rgb, 232, 313, 560, 70, false));
    // Pieces for a divider of any width (SignatureRule): same height, so they meet.
    files[`public/brand/rule-center-${tone}.png`] = png(crop(rgb, 423, 313, 209, 70, false));
    files[`public/brand/rule-line-${tone}.png`] = png(crop(rgb, 240, 313, 8, 70, false));
  }

  // Social share card.
  const card = canvas(1200, 630);
  const cardCtx = card.getContext("2d");
  cardCtx.fillStyle = `rgb(${PAPER})`;
  cardCtx.fillRect(0, 0, 1200, 630);
  const lockup = crop(INK, 227, 311, 574, 171, true, 620 / 574);
  cardCtx.drawImage(lockup, (1200 - lockup.width) / 2, (630 - lockup.height) / 2);
  files["public/og-image.png"] = png(card);

  // Icons. The smallest sizes get a heavier stroke so the wave does not fade.
  const weight = (size) => (size <= 16 ? { thick: 140, hair: 60 } : size <= 48 ? { thick: 115, hair: 42 } : { thick: 84, hair: 22 });
  function icon(size, rounded = true) {
    const big = canvas(size * 4, size * 4);
    const ctx = big.getContext("2d");
    ctx.scale((size * 4) / 1000, (size * 4) / 1000);
    ctx.fillStyle = NAVY;
    ctx.beginPath();
    ctx.roundRect(0, 0, 1000, 1000, rounded ? 188 : 0);
    ctx.fill();
    paint(ctx, brush(mark, weight(size)), CREAM);
    const out = canvas(size, size);
    const small = out.getContext("2d");
    small.imageSmoothingQuality = "high";
    small.drawImage(big, 0, 0, size, size);
    return png(out);
  }
  // iOS draws transparency as black, so the 180px touch icon is a full square.
  for (const size of [16, 32, 48, 96, 180, 512]) files[`public/favicon-${size}.png`] = icon(size, size !== 180);

  const f = (p) => p.map((v) => v.toFixed(1)).join(" ");
  files["public/favicon.svg"] =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">` +
    `<rect width="1000" height="1000" rx="188" fill="${NAVY}"/>` +
    `<g fill="none" stroke="${CREAM}" stroke-linecap="round" stroke-linejoin="round">` +
    brush(mark, weight(48))
      .map((s) => `<path stroke-width="${s.width.toFixed(1)}" d="M${f(s.from)}L${s.via.map(f).join(" ")}"/>`)
      .join("") +
    `</g></svg>\n`;

  return files;
}

/** Wraps PNGs in an .ico container. */
function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(([size, data], i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size, at);
    head.writeUInt8(size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...entries.map(([, data]) => data)]);
}

const profile = mkdtempSync(join(tmpdir(), "brand-"));
const browser = spawn(
  BROWSER,
  ["--headless=new", "--disable-gpu", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore" }
);
let socket;
try {
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === "page");
    } catch {
      // not listening yet
    }
  }
  if (!page) throw new Error(`Could not start the browser at ${BROWSER}`);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const source = `data:image/jpeg;base64,${readFileSync("public/logo.JPG").toString("base64")}`;
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The browser did not answer")), 60_000);
    socket.onmessage = (e) => {
      const message = JSON.parse(e.data);
      if (message.id !== 1) return;
      clearTimeout(timer);
      resolve(message);
    };
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: `(${draw})(${JSON.stringify(source)})`, awaitPromise: true, returnByValue: true },
      })
    );
  });
  if (reply.error || reply.result.exceptionDetails) throw new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails));

  const files = reply.result.result.value;
  for (const [path, body] of Object.entries(files)) {
    writeFileSync(path, path.endsWith(".svg") ? body : Buffer.from(body, "base64"));
    console.log(path);
  }
  writeFileSync("public/favicon.ico", ico([16, 32, 48].map((s) => [s, Buffer.from(files[`public/favicon-${s}.png`], "base64")])));
  console.log("public/favicon.ico");
} finally {
  socket?.close();
  browser.kill();
  await new Promise((r) => setTimeout(r, 1000));
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // the browser may still hold a file; the OS cleans its temp folder
  }
}
