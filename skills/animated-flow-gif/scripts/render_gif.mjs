// Renders an animated scene page to a looping GIF.
//
//     node render_gif.mjs SCENE.html OUT.gif [--max-bytes N]
//
// A scene is an HTML page that draws one canvas and exposes window.scene (see assets/template.html):
//
//     meta        { width, height, fps, frames, fonts, keyColors }
//     ready       a promise: fonts loaded, schedule precomputed
//     frame(i)    draws frame i and returns the canvas as a PNG data URL
//     stats       whatever the scene wants echoed in the summary line
//     problems()  a list of strings, empty when the schedule is fit to draw
//
// The page is loaded in headless Chrome over the DevTools pipe. The render stops, with the reason on
// stderr, if meta is malformed, a font in meta.fonts did not load or was not loaded when `ready`
// resolved, the scene drew text before its font loaded, the scene reports problems, or a frame has
// the wrong size or transparent pixels. Then every frame is collected and written with one shared
// palette that starts with meta.keyColors, exactly, so the colors that carry meaning cannot be
// muddied by the fit. Each frame after the first stores only the pixels that changed.
//
// Chrome is found through $CHROME, then the usual app paths and PATH names. Under automation
// navigator.webdriver is true, which is how a scene knows not to start its live preview loop.
// Exit codes: 0 written, 1 failed, 2 usage.
//
// Stdlib only (Node >= 22).

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { countColors, fitPalette, GifEncoder, nearestIndex, newHistogram } from "./gif.mjs";
import { decodePng } from "./png.mjs";

const DEFAULT_MAX_BYTES = 4_000_000;
const MAX_KEY_COLORS = 32;
const TIMEOUT_MS = 300_000;
const PNG_URL = "data:image/png;base64,";

const USAGE = "usage: node render_gif.mjs SCENE.html OUT.gif [--max-bytes N]\n";

const CHROME_APPS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];
const CHROME_NAMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "brave-browser",
  "microsoft-edge",
];

class Failure extends Error {}

function findChrome() {
  if (process.env.CHROME) {
    if (!fs.existsSync(process.env.CHROME)) throw new Failure(`CHROME points at ${process.env.CHROME}, which does not exist`);
    return process.env.CHROME;
  }
  for (const app of CHROME_APPS) {
    if (fs.existsSync(app)) return app;
  }
  for (const name of CHROME_NAMES) {
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  throw new Failure("no Chrome or Chromium found; set CHROME to its executable");
}

/** Newline-free JSON messages, NUL-terminated, over the pair of pipes --remote-debugging-pipe opens. */
class Devtools {
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();
  #buffer = "";
  #stderr = "";
  #exited = null;
  #spawnError = null;
  #waiters = new Set();

  constructor(child) {
    this.child = child;
    this.deadline = new Promise((resolve) => {
      this.timer = setTimeout(() => resolve({ error: "timeout" }), TIMEOUT_MS);
    });

    child.stdio[3].on("error", () => {
      /* Chrome is gone; the exit handler reports it */
    });
    child.stdio[4].setEncoding("utf8");
    child.stdio[4].on("data", (chunk) => {
      this.#buffer += chunk;
      let end;
      while ((end = this.#buffer.indexOf("\0")) !== -1) {
        const raw = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 1);
        if (raw) this.#dispatch(raw);
      }
    });

    child.stdio[2].setEncoding("utf8");
    child.stdio[2].on("data", (chunk) => {
      for (const line of chunk.split("\n")) {
        if (line.trim()) this.#stderr = line.trim();
      }
    });

    const gone = () => {
      for (const resolve of this.#pending.values()) resolve({ error: "exited" });
      this.#pending.clear();
      for (const resolve of this.#waiters) resolve({ error: "exited" });
      this.#waiters.clear();
    };
    child.on("exit", (code) => {
      this.#exited = code ?? "a signal";
      gone();
    });
    child.on("error", (err) => {
      this.#spawnError = err.message;
      gone();
    });
  }

  #dispatch(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const resolve = this.#pending.get(message.id);
      if (!resolve) return;
      this.#pending.delete(message.id);
      resolve(message);
    } else if (message.method) {
      for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params ?? {});
    }
  }

  /** Subscribes to a DevTools event; returns the unsubscribe function. */
  on(method, listener) {
    const set = this.#listeners.get(method) ?? new Set();
    set.add(listener);
    this.#listeners.set(method, set);
    return () => set.delete(listener);
  }

  /** Resolves on the next `method` event, or with { error } if Chrome exits or time runs out. Never rejects. */
  next(method) {
    if (this.#exited !== null || this.#spawnError) return Promise.resolve({ error: "exited" });
    return Promise.race([
      new Promise((resolve) => {
        const off = this.on(method, (params) => {
          off();
          this.#waiters.delete(resolve);
          resolve(params);
        });
        this.#waiters.add(resolve);
      }),
      this.deadline,
    ]);
  }

  /** Returns the result of next(), or throws the Failure when it is { error } because Chrome exited or time ran out. */
  settled(result) {
    if (result.error === "timeout") throw new Failure(`timed out after ${TIMEOUT_MS / 1000} s`);
    if (result.error === "exited") throw new Failure(this.#goneMessage());
    return result;
  }

  #goneMessage() {
    if (this.#spawnError) return `could not run chrome: ${this.#spawnError}`;
    return `chrome exited with code ${this.#exited}${this.#stderr ? `: ${this.#stderr}` : ""}`;
  }

  /** Sends a command and returns its result; throws a Failure for a protocol error, an exit or the timeout. */
  async call(method, params = {}, sessionId) {
    if (this.#exited !== null || this.#spawnError) throw new Failure(this.#goneMessage());
    const id = this.#nextId++;
    const reply = new Promise((resolve) => this.#pending.set(id, resolve));
    this.child.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
    const message = await Promise.race([reply, this.deadline]);
    if (message.error === "timeout") throw new Failure(`timed out after ${TIMEOUT_MS / 1000} s`);
    if (message.error === "exited") throw new Failure(this.#goneMessage());
    if (message.error) throw new Failure(`${method} failed: ${message.error.message ?? JSON.stringify(message.error)}`);
    return message.result;
  }

  stop() {
    clearTimeout(this.timer);
    try {
      this.child.kill();
    } catch {
      /* already gone */
    }
  }
}

const describe = (details) => details.exception?.description ?? details.exception?.value ?? details.text;

function removeProfile(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* Chrome may still be flushing its profile; a stray temp dir is not worth failing over */
  }
}

// Registered before the page loads. It does two things.
//
// It watches for window.scene to be assigned and, the moment its `ready` promise resolves (a microtask
// later, before any font download can finish), records the status of every font face. A face that is
// only loaded after that point was not awaited by the scene. Looking later is too late: drawing with a
// face starts loading it, and by the time the renderer asks, it has usually arrived.
//
// It also wraps fillText and strokeText and records every text drawn while its font had not loaded,
// which is the harm itself: a static layer drawn in a fallback font and then kept, even if the scene
// awaits the font afterwards. (check() is true for a family the page never declared, so a font that
// never arrived is the job of the meta.fonts check, not this one.)
const WATCH_PAGE = `(() => {
  let current;
  Object.defineProperty(window, "scene", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (value) => {
      current = value;
      const ready = value && value.ready;
      if (ready && typeof ready.then === "function") {
        ready.then(
          () => { window.__flowGifFaces = new Map([...document.fonts].map((face) => [face, face.status])); },
          () => {},
        );
      }
    },
  });

  const early = (window.__flowGifEarly = []);
  const seen = new Set();
  const watch = (prototype, name) => {
    const draw = prototype[name];
    prototype[name] = function (text, ...rest) {
      const key = this.font + "\u0000" + text;
      if (!seen.has(key)) {
        seen.add(key);
        try {
          if (!document.fonts.check(this.font, String(text)) && early.length < 10) early.push({ font: this.font, text: String(text) });
        } catch (error) {
          /* a font string check() cannot parse is not ours to report */
        }
      }
      return draw.call(this, text, ...rest);
    };
  };
  for (const prototype of [window.CanvasRenderingContext2D?.prototype, window.OffscreenCanvasRenderingContext2D?.prototype]) {
    if (prototype) for (const name of ["fillText", "strokeText"]) watch(prototype, name);
  }
})()`;

// FontFaceSet.check() is true for a family the set does not contain, so it cannot tell "loaded" from
// "never arrived" offline; load() resolves to the matching faces, and none means the face is missing.
const AFTER_READY = `(async () => {
  const scene = window.scene;
  try {
    await scene.ready;
  } catch (error) {
    return { rejected: String((error && error.stack) || error) };
  }
  const before = window.__flowGifFaces || new Map([...document.fonts].map((face) => [face, face.status]));
  const meta = scene.meta;
  const listed = meta && Array.isArray(meta.fonts) ? meta.fonts.filter((font) => typeof font === "string") : [];
  const fonts = [];
  for (const font of listed) {
    let faces = [];
    try {
      faces = await document.fonts.load(font);
    } catch (error) {
      /* a face whose file cannot be fetched rejects; it is simply not loaded */
    }
    fonts.push({
      font,
      loaded: faces.some((face) => face.status === "loaded"),
      late: faces.some((face) => face.status === "loaded" && before.get(face) !== "loaded"),
    });
  }
  return {
    meta,
    fonts,
    stats: scene.stats,
    problems: typeof scene.problems === "function" ? scene.problems() : null,
    missing: ["frame", "problems"].filter((key) => typeof scene[key] !== "function").concat(meta ? [] : ["meta"]),
  };
})()`;

const show = (value) => (value === undefined ? "undefined" : JSON.stringify(value));

function metaProblems(meta) {
  if (!meta || typeof meta !== "object") return [`window.scene.meta must be an object, got ${show(meta)}`];
  const out = [];
  const whole = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  if (!whole(meta.width, 65535) || !whole(meta.height, 65535)) {
    out.push(`meta.width and meta.height must be whole pixels from 1 to 65535, got ${show(meta.width)} by ${show(meta.height)}`);
  }
  if (!whole(meta.frames, Number.MAX_SAFE_INTEGER)) out.push(`meta.frames must be a whole number of at least 1, got ${show(meta.frames)}`);
  const centiseconds = 100 / meta.fps;
  if (typeof meta.fps !== "number" || Math.abs(centiseconds - Math.round(centiseconds)) > 1e-9 || Math.round(centiseconds) < 2) {
    out.push(
      `meta.fps ${show(meta.fps)} is not a frame time the GIF can store: it must be a whole number of centiseconds, at least 2 (use 50, 25, 20, 12.5 or 10)`,
    );
  }
  if (!Array.isArray(meta.fonts) || !meta.fonts.every((font) => typeof font === "string")) {
    out.push(`meta.fonts must be a list of CSS font strings (an empty list for system fonts), got ${show(meta.fonts)}`);
  }
  const keys = meta.keyColors;
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > MAX_KEY_COLORS) {
    out.push(`meta.keyColors needs 1 to ${MAX_KEY_COLORS} colors, got ${show(keys)}`);
  } else {
    for (const key of keys) {
      if (typeof key !== "string" || !/^#[0-9a-f]{6}$/.test(key)) out.push(`meta.keyColors entry ${show(key)} is not a lowercase #rrggbb color`);
    }
    if (new Set(keys).size !== keys.length) out.push(`meta.keyColors has duplicates: ${show(keys)}`);
  }
  return out;
}

/** Loads the scene in Chrome, runs its checks and returns { meta, stats, pngs } with one PNG buffer per frame. */
async function capture(chrome, sceneUrl) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "flow-gif-"));
  const args = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--enable-automation",
    "--disable-gpu",
    "--force-device-scale-factor=1",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    "about:blank",
  ];
  if (process.getuid?.() === 0) args.splice(1, 0, "--no-sandbox"); // Chrome refuses to start as root otherwise (containers)
  const devtools = new Devtools(spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] }));
  try {
    const { targetId } = await devtools.call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await devtools.call("Target.attachToTarget", { targetId, flatten: true });
    const run = (expression) => evaluate(devtools, sessionId, expression);

    const thrown = [];
    devtools.on("Runtime.exceptionThrown", (event) => thrown.push(describe(event.exceptionDetails)));
    await devtools.call("Page.enable", {}, sessionId);
    await devtools.call("Page.addScriptToEvaluateOnNewDocument", { source: WATCH_PAGE }, sessionId);
    await devtools.call("Runtime.enable", {}, sessionId);
    const loaded = devtools.next("Page.loadEventFired");
    const navigation = await devtools.call("Page.navigate", { url: sceneUrl }, sessionId);
    if (navigation.errorText) throw new Failure(`could not open the scene: ${navigation.errorText}`);
    devtools.settled(await loaded);

    if (!(await run('Boolean(window.scene) && typeof window.scene === "object"'))) {
      const why = thrown.length ? `; the page threw:\n  ${thrown.join("\n  ")}` : "";
      throw new Failure(`the page defines no window.scene${why}`);
    }

    const state = await run(AFTER_READY);
    if (state.rejected) {
      const offline = /NetworkError/.test(state.rejected) ? "\n  (a font or other file could not be fetched: is the network up?)" : "";
      throw new Failure(`scene.ready rejected: ${state.rejected}${offline}`);
    }
    if (state.missing.length) throw new Failure(`window.scene has no ${state.missing.join(", ")}`);
    const { meta, stats } = state;

    const bad = metaProblems(meta);
    if (bad.length) throw new Failure(`the scene's meta is not usable:\n  ${bad.join("\n  ")}`);

    const fonts = [];
    for (const { font, loaded: ok, late } of state.fonts) {
      if (!ok) fonts.push(`font ${show(font)} did not load: no web font face matches it or its file could not be fetched (offline?); meta.fonts lists web fonts declared with @font-face or a stylesheet, never system fonts`);
      else if (late) fonts.push(`font ${show(font)} loaded late: it was not ready when scene.ready resolved, so anything drawn before then used a fallback font; await document.fonts.load() for it inside ready`);
    }
    fonts.push(...(await drawnEarly(run)));
    if (fonts.length) throw new Failure(fonts.join("\n"));

    if (!Array.isArray(state.problems)) throw new Failure("scene.problems() must return a list of strings");
    if (state.problems.length) throw new Failure(`the scene reports problems:\n  ${state.problems.join("\n  ")}`);

    const pngs = [];
    for (let i = 0; i < meta.frames; i++) {
      const url = await run(`window.scene.frame(${i})`);
      if (typeof url !== "string" || !url.startsWith(PNG_URL)) throw new Failure(`scene.frame(${i}) did not return a PNG data URL`);
      pngs.push(Buffer.from(url.slice(PNG_URL.length), "base64"));
    }
    const early = await drawnEarly(run);
    if (early.length) throw new Failure(early.join("\n"));
    return { meta, stats, pngs };
  } finally {
    devtools.stop();
    removeProfile(profile);
  }
}

/** One message per text the scene drew before its font loaded (see WATCH_PAGE). */
async function drawnEarly(run) {
  const early = await run("window.__flowGifEarly");
  return early.map(
    ({ font, text }) =>
      `the scene drew ${show(text)} in ${font} before that font loaded, so the text is in a fallback font; await document.fonts.load() for every font inside ready, before drawing anything`,
  );
}

async function evaluate(devtools, sessionId, expression) {
  const result = await devtools.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (result.exceptionDetails) throw new Failure(`the scene threw: ${describe(result.exceptionDetails)}`);
  return result.result?.value;
}

function decodeFrame(png, i, meta) {
  let frame;
  try {
    frame = decodePng(png);
  } catch (err) {
    throw new Failure(`frame ${i} is not a PNG this renderer can read: ${err.message}`);
  }
  if (frame.width !== meta.width || frame.height !== meta.height) {
    throw new Failure(`frame ${i} is ${frame.width}x${frame.height}, but meta says ${meta.width}x${meta.height}`);
  }
  if (frame.channels === 4) {
    for (let at = 3; at < frame.data.length; at += 4) {
      if (frame.data[at] !== 255) throw new Failure(`frame ${i} has transparent pixels; paint an opaque background every frame`);
    }
  }
  return frame;
}

function encode({ meta, pngs }) {
  const counts = newHistogram();
  for (let i = 0; i < pngs.length; i++) {
    const { data, channels } = decodeFrame(pngs[i], i, meta);
    countColors(counts, data, channels);
  }
  const keys = meta.keyColors.map((hex) => parseInt(hex.slice(1), 16));
  const { palette, used } = fitPalette(counts, keys);
  const gif = new GifEncoder({ width: meta.width, height: meta.height, palette, delayCs: Math.round(100 / meta.fps) });
  const map = nearestIndex(palette, used);
  const indices = new Uint8Array(meta.width * meta.height);
  for (const png of pngs) {
    const { data, channels } = decodePng(png);
    map(data, channels, indices);
    gif.add(indices);
  }
  return gif.finish();
}

async function main() {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: { "max-bytes": { type: "string" }, help: { type: "boolean", short: "h" } },
    }));
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const maxBytes = values["max-bytes"] === undefined ? DEFAULT_MAX_BYTES : Number(values["max-bytes"]);
  if (positionals.length !== 2 || !Number.isInteger(maxBytes) || maxBytes < 1) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const [scenePath, outPath] = positionals;

  try {
    if (!fs.existsSync(scenePath)) throw new Failure(`cannot read ${scenePath}`);
    const captured = await capture(findChrome(), pathToFileURL(path.resolve(scenePath)).href);
    const gif = encode(captured);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, gif);
    const { meta, stats } = captured;
    process.stdout.write(
      `${outPath}: ${meta.frames} frames at ${meta.fps} fps, ${meta.width}x${meta.height}, ${gif.length.toLocaleString("en-US")} bytes, stats ${JSON.stringify(stats ?? {})}\n`,
    );
    if (gif.length > maxBytes) {
      throw new Failure(`${gif.length.toLocaleString("en-US")} bytes is over the ${maxBytes.toLocaleString("en-US")} byte limit`);
    }
  } catch (err) {
    if (!(err instanceof Failure)) throw err;
    process.stderr.write(`render_gif: ${err.message}\n`);
    process.exit(1);
  }
}

await main();
