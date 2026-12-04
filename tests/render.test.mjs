// render_gif.mjs end to end. Most of these drive a real Chrome over tiny offline scenes and are skipped
// without one; the command line and CHROME checks need none. The bundled scenes load Google Fonts, so
// they need the network (set FLOW_GIF_OFFLINE=1 to skip them).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { decodeGif } from "../skills/animated-flow-gif/scripts/gif.mjs";
import { run, SKILL } from "./helpers.mjs";

const DARK = [16, 32, 48];
const ORANGE = [255, 128, 0];
const FAINT = [88, 61, 34]; // orange at 30% over the dark ground, give or take Chrome's rounding: a color the palette has to fit

// A 64 by 48 scene of 6 frames: an 8 by 8 orange square at x = 4 * i, y = 10, with a faint stripe.
// Every part can be replaced to break one thing at a time.
function scene({ meta = {}, head = "", ready = "undefined", problems = "[]", frame, canvas = [64, 48], script = "" } = {}) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${head}</head><body>
<canvas id="c" width="${canvas[0]}" height="${canvas[1]}"></canvas>
<script>
${script}
const cv = document.getElementById("c");
const ctx = cv.getContext("2d");
function draw(i) {
  ctx.fillStyle = "#102030"; ctx.fillRect(0, 0, 64, 48);
  ctx.fillStyle = "rgba(255,128,0,0.3)"; ctx.fillRect(0, 30, 64, 4);
  ctx.fillStyle = "#ff8000"; ctx.fillRect(4 * i, 10, 8, 8);
}
window.scene = {
  meta: Object.assign({ width: 64, height: 48, fps: 20, frames: 6, fonts: [], keyColors: ["#102030", "#ff8000"] }, ${JSON.stringify(meta)}),
  ready: ${ready},
  frame: ${frame ?? "(i) => { draw(i); return cv.toDataURL('image/png'); }"},
  stats: { webdriver: navigator.webdriver },
  problems() { return ${problems}; },
};
</script></body></html>`;
}

// A face backed by a font the machine has, so loading it works offline: Arial on macOS and Windows,
// Liberation Sans wherever Chrome's package is installed.
const LOCAL_FACE = `<style>@font-face { font-family: Present; src: local("Arial"), local("Liberation Sans"), local("Helvetica"), local("DejaVu Sans"); }</style>`;
const MISSING_FACE = `<style>@font-face { font-family: Absent; src: local("No Such Font Anywhere 9f3a"); }</style>`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "render-test-"));
let counter = 0;

after(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(html) {
  const file = path.join(dir, `scene${counter++}.html`);
  fs.writeFileSync(file, html);
  return file;
}

async function render(html, extra = [], env = {}) {
  const out = path.join(dir, `out${counter++}.gif`);
  const result = await run("render_gif.mjs", [write(html), out, ...extra], env);
  return { ...result, out };
}

// one render tells us whether there is a Chrome, and is the result the first test checks
const good = await render(scene({ meta: {} }));
const hasChrome = !/no Chrome or Chromium found/.test(good.stderr);
const chrome = { skip: !hasChrome && "no Chrome or Chromium found" };
const network = { skip: (!hasChrome && "no Chrome or Chromium found") || (process.env.FLOW_GIF_OFFLINE && "FLOW_GIF_OFFLINE is set") };

const pixel = (gif, frame, x, y) => [...gif.stills.get(frame).subarray((y * gif.width + x) * 3, (y * gif.width + x) * 3 + 3)];

describe("a scene that renders", chrome, () => {
  test("writes a looping GIF with the right frames, timing and exact key colors", () => {
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /: 6 frames at 20 fps, 64x48, [\d,]+ bytes, stats /);
    const gif = decodeGif(fs.readFileSync(good.out));
    assert.deepEqual([gif.width, gif.height, gif.loop], [64, 48, 0]);
    assert.deepEqual(gif.delays, [5, 5, 5, 5, 5, 5]);
    for (let i = 0; i < 6; i++) {
      assert.deepEqual(pixel(gif, i, 4 * i + 3, 14), ORANGE, `the square in frame ${i}`);
      assert.deepEqual(pixel(gif, i, 63, 46), DARK, `the ground in frame ${i}`);
      const stripe = pixel(gif, i, 63, 31);
      assert.ok(stripe.every((v, k) => Math.abs(v - FAINT[k]) <= 2), `the fitted stripe color in frame ${i} is ${stripe}`);
    }
    // the square has left x 0 to 3 by frame 1
    assert.deepEqual(pixel(gif, 1, 2, 14), DARK);
  });

  test("runs the page under automation, so a scene can skip its live preview", () => {
    assert.match(good.stdout, /"webdriver":true/);
  });

  test("accepts a listed font the scene awaited, and 12.5 fps", async () => {
    const r = await render(
      scene({
        head: LOCAL_FACE,
        meta: { fonts: ["12px Present"], fps: 12.5 },
        ready: `document.fonts.load("12px Present").then(() => {})`,
      }),
    );
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(decodeGif(fs.readFileSync(r.out)).delays, [8, 8, 8, 8, 8, 8]);
  });
});

describe("a scene that must not render", { ...chrome, concurrency: 4 }, () => {
  const cases = [
    ["fps that is not whole centiseconds", { meta: { fps: 30 } }, /meta\.fps 30 is not a frame time/],
    ["fps above what GIF can time", { meta: { fps: 100 } }, /meta\.fps 100/],
    ["no frames", { meta: { frames: 0 } }, /meta\.frames must be a whole number of at least 1, got 0/],
    ["a fractional canvas size", { meta: { width: 64.5 } }, /meta\.width and meta\.height must be whole pixels/],
    ["fonts that are not strings", { meta: { fonts: [12] } }, /meta\.fonts must be a list of CSS font strings/],
    ["duplicate key colors", { meta: { keyColors: ["#102030", "#102030"] } }, /meta\.keyColors has duplicates/],
    ["an uppercase key color", { meta: { keyColors: ["#FF8000"] } }, /entry "#FF8000" is not a lowercase #rrggbb color/],
    ["no key colors", { meta: { keyColors: [] } }, /meta\.keyColors needs 1 to 32 colors/],
    ["more than 32 key colors", { meta: { keyColors: Array.from({ length: 33 }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`) } }, /needs 1 to 32 colors/],
    ["a scene that reports problems", { problems: `["the batch is too big", "the loop does not close"]` }, /the scene reports problems:\n  the batch is too big\n  the loop does not close/],
    ["a font that never loads", { head: MISSING_FACE, meta: { fonts: ["12px Absent"] }, ready: `document.fonts.load("12px Absent").catch(() => {})` }, /font "12px Absent" did not load/],
    ["a system font in meta.fonts", { meta: { fonts: ["12px Arial"] } }, /font "12px Arial" did not load: no web font face matches it.*never system fonts/],
    ["a ready that cannot fetch its font", { head: MISSING_FACE, ready: `document.fonts.load("12px Absent")` }, /scene\.ready rejected: .*NetworkError.*\n  \(a font or other file could not be fetched: is the network up\?\)/s],
    ["a font the scene did not await", { head: LOCAL_FACE, meta: { fonts: ["12px Present"] } }, /font "12px Present" loaded late/],
    ["a ready that rejects", { ready: `Promise.reject(new Error("no data"))` }, /scene\.ready rejected: .*no data/s],
    ["a frame that throws", { frame: `(i) => { throw new Error("frame " + i + " broke"); }` }, /the scene threw: .*frame 0 broke/s],
    ["a frame that is not a PNG data URL", { frame: `(i) => "nope"` }, /scene\.frame\(0\) did not return a PNG data URL/],
    ["a frame with transparent pixels", { frame: `(i) => { draw(i); if (i === 2) ctx.clearRect(5, 5, 3, 3); return cv.toDataURL("image/png"); }` }, /frame 2 has transparent pixels/],
    ["frames of another size than meta", { canvas: [32, 48], frame: `(i) => cv.toDataURL("image/png")` }, /frame 0 is 32x48, but meta says 64x48/],
    ["a scene without frame()", { frame: "undefined" }, /window\.scene has no frame/],
  ];
  for (const [name, options, message] of cases) {
    test(name, async () => {
      const r = await render(scene(options));
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, message);
      assert.match(r.stderr, /^render_gif: /);
      assert.equal(fs.existsSync(r.out), false, "no GIF is left behind");
    });
  }

  test("reports every problem with meta at once", async () => {
    const r = await render(scene({ meta: { fps: 30, frames: 0, keyColors: ["#abc"] } }));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /meta\.fps 30/);
    assert.match(r.stderr, /meta\.frames/);
    assert.match(r.stderr, /"#abc" is not a lowercase #rrggbb color/);
  });

  test("a page without window.scene says so, with what the page threw", async () => {
    const r = await render(`<!DOCTYPE html><html><body><script>throw new Error("boom in the scene script");</script></body></html>`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the page defines no window\.scene; the page threw:\n  .*boom in the scene script/s);
  });
});

// A face that loads from a file takes a real, asynchronous fetch, like a web font. (A local() face is
// loaded the moment the scene draws with it, so it cannot show a scene drawing in a fallback font.)
// The file is any TrueType font the machine has.
const FONT_FILE = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/Library/Fonts/Arial.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
].find((file) => fs.existsSync(file));
const fetched = { skip: (!hasChrome && "no Chrome or Chromium found") || (!FONT_FILE && "no TrueType font file found on this machine") };
const FILE_FACE = `<style>@font-face { font-family: Fetched; src: url(fetched.ttf); }</style>`;

describe("a font fetched from a file", fetched, () => {
  before(() => fs.copyFileSync(FONT_FILE, path.join(dir, "fetched.ttf")));

  test("renders when the scene awaited it", async () => {
    const r = await render(scene({ head: FILE_FACE, meta: { fonts: ["12px Fetched"] }, ready: `document.fonts.load("12px Fetched").then(() => {})` }));
    assert.equal(r.status, 0, r.stderr);
  });

  // drawing with a face starts loading it, so by the time the renderer asks it may well have arrived:
  // the renderer has to know what was loaded when `ready` resolved, not when it looks
  test("fails as loaded late when the scene drew with it without awaiting", async () => {
    const r = await render(scene({ head: FILE_FACE, meta: { fonts: ["12px Fetched"] }, ready: `(async () => { ctx.font = "12px Fetched"; ctx.fillText("x", 4, 20); })()` }));
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /font "12px Fetched" loaded late/);
  });

  // the realistic mistake: the static layer is drawn at once and the font awaited afterwards. By the time
  // `ready` resolves the face is loaded, so only the draw itself shows that the layer is in a fallback font.
  test("fails when the scene drew with it before awaiting it", async () => {
    const r = await render(
      scene({
        head: FILE_FACE,
        meta: { fonts: ["12px Fetched"] },
        ready: `(async () => { ctx.font = "12px Fetched"; ctx.fillText("x", 4, 20); await document.fonts.load("12px Fetched"); })()`,
      }),
    );
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /the scene drew "x" in 12px Fetched before that font loaded/);
    assert.doesNotMatch(r.stderr, /loaded late/, "the font was loaded by the time ready resolved");
  });

  test("renders when text is only drawn once the font has loaded, in ready and in every frame", async () => {
    const r = await render(
      scene({
        head: FILE_FACE,
        meta: { fonts: ["12px Fetched"] },
        ready: `document.fonts.load("12px Fetched").then(() => { ctx.font = "12px Fetched"; ctx.fillText("static", 2, 8); })`,
        frame: `(i) => { draw(i); ctx.font = "12px Fetched"; ctx.fillText(String(i), 2, 44); return cv.toDataURL("image/png"); }`,
      }),
    );
    assert.equal(r.status, 0, r.stderr);
  });
});

describe("limits and the command line", () => {
  test("a GIF over --max-bytes is written and then fails the run", chrome, async () => {
    const r = await render(scene(), ["--max-bytes", "10"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /: 6 frames at 20 fps/);
    assert.match(r.stderr, /render_gif: [\d,]+ bytes is over the 10 byte limit/);
    assert.ok(fs.statSync(r.out).size > 10, "the file stays for inspection");
  });

  test("a CHROME that does not exist, or is not Chrome, fails with a reason", async () => {
    let r = await render(scene(), [], { CHROME: path.join(dir, "no-such-chrome") });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /CHROME points at .*no-such-chrome, which does not exist/);
    r = await render(scene(), [], { CHROME: "/usr/bin/false" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /chrome exited with code 1/);
  });

  // a stand-in for Chrome that answers the DevTools commands up to Page.navigate and then dies, so the
  // renderer is left waiting for a load event that will never come. (It reads the pipe through a socket:
  // an fs stream parks a threadpool thread in a blocking read, and node then cannot exit.)
  test("a Chrome that dies while the page loads fails at once, not after the timeout", { timeout: 30_000 }, async () => {
    const fake = path.join(dir, "fake-chrome");
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
let buffer = "";
new net.Socket({ fd: 3, readable: true, writable: false }).on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const result = { "Target.createTarget": { targetId: "t" }, "Target.attachToTarget": { sessionId: "s" } }[message.method] ?? {};
    fs.writeSync(4, JSON.stringify({ id: message.id, result }) + "\\0");
    if (message.method === "Page.navigate") setTimeout(() => process.exit(7), 50);
  }
});
`,
      { mode: 0o755 },
    );
    const started = Date.now();
    const r = await render(scene(), [], { CHROME: fake });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /render_gif: chrome exited with code 7/);
    assert.ok(Date.now() - started < 20_000, "it did not wait out the 300 s timeout");
  });

  test("a scene file that is missing fails before any browser starts", async () => {
    const r = await run("render_gif.mjs", [path.join(dir, "missing.html"), path.join(dir, "x.gif")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read .*missing\.html/);
  });

  test("a command line it cannot use exits 2 with the usage", async () => {
    for (const args of [[], ["only-one.html"], ["a.html", "b.gif", "c"], ["a.html", "b.gif", "--max-bytes", "lots"], ["a.html", "b.gif", "--max-bytes", "0"], ["a.html", "b.gif", "--nope"]]) {
      const { status, stderr } = await run("render_gif.mjs", args);
      assert.equal(status, 2, args.join(" "));
      assert.match(stderr, /usage: node render_gif.mjs SCENE.html OUT.gif/);
    }
  });
});

// the starter and every scene under examples/, so a new example is covered without touching this file
const BUNDLED = ["assets/template.html", ...fs.readdirSync(path.join(SKILL, "examples")).filter((f) => f.endsWith(".html")).sort().map((f) => `examples/${f}`)];

describe("the bundled scenes", { ...network, concurrency: 2 }, () => {
  for (const file of BUNDLED) {
    test(`${file} renders under 4 MB with its key colors exact`, async () => {
      const out = path.join(dir, `${path.basename(file, ".html")}.gif`);
      const r = await run("render_gif.mjs", [path.join(SKILL, file), out]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /: 240 frames at 20 fps, 800x450, /);
      const size = fs.statSync(out).size;
      assert.ok(size < 4_000_000, `${size} bytes`);
      const gif = decodeGif(fs.readFileSync(out), (i) => i === 0);
      assert.deepEqual(pixel(gif, 0, 5, 5), [14, 14, 24], "the paper color is exact");
    });
  }
});
