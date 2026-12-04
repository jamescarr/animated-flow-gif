// Writes frames of a GIF as PNG stills, to look at what a render actually produced.
//
//     node gif_stills.mjs FILE.gif [FRAMES] [--dir DIR] [--crop X,Y,W,H] [--zoom N]
//
// FRAMES is a comma list of frame numbers, 0 based; a negative number counts from the end, so
// "0,58,-1" is the first frame, frame 58 and the last. The default is "0,-1". The file is decoded
// from its own bytes, not from the encoder's buffers, so what you see is what a browser will draw.
// --crop cuts a region out of each still and --zoom enlarges it by a whole factor with nearest
// neighbor, so single pixels stay single squares (two items sharing a cell, a clipped label).
// Stills go to DIR (default: a new temporary directory) as f000.png style files.
//
// Prints the size, frame count, frame time and loop count, then one line per still.
// Exit codes: 0 written, 1 failed, 2 usage. Stdlib only (Node >= 22).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { decodeGif } from "./gif.mjs";
import { encodePng } from "./png.mjs";

const USAGE = "usage: node gif_stills.mjs FILE.gif [FRAMES] [--dir DIR] [--crop X,Y,W,H] [--zoom N]\n";

function usage(message) {
  process.stderr.write(`${message ? `${message}\n` : ""}${USAGE}`);
  process.exit(2);
}

function fail(message) {
  process.stderr.write(`gif_stills: ${message}\n`);
  process.exit(1);
}

// a FRAMES list that starts with a minus sign ("-1", "-3,-1") would otherwise read as an option
const argv = process.argv.slice(2);
const negativeFrames = argv.filter((a) => /^-\d/.test(a));
let args;
try {
  args = parseArgs({
    args: argv.filter((a) => !negativeFrames.includes(a)),
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      crop: { type: "string" },
      zoom: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
} catch (err) {
  usage(err.message);
}
const { values } = args;
const positionals = [...args.positionals, ...negativeFrames];
if (values.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (positionals.length < 1 || positionals.length > 2) usage();
const [file, framesArg = "0,-1"] = positionals;

const numbers = framesArg.split(",");
if (!numbers.every((n) => /^-?\d+$/.test(n))) usage(`FRAMES must be comma separated whole numbers, got ${JSON.stringify(framesArg)}`);

let crop = null;
if (values.crop !== undefined) {
  const parts = values.crop.split(",");
  if (parts.length !== 4 || !parts.every((n) => /^\d+$/.test(n))) usage("--crop takes X,Y,W,H as whole numbers");
  crop = parts.map(Number);
  if (crop[2] < 1 || crop[3] < 1) usage("--crop needs a width and height of at least 1");
}
const zoom = values.zoom === undefined ? 1 : Number(values.zoom);
if (!Number.isInteger(zoom) || zoom < 1) usage("--zoom takes a whole number of at least 1");

let buf;
try {
  buf = fs.readFileSync(file);
} catch (err) {
  fail(`cannot read ${file}: ${err.message}`);
}

let gif;
try {
  // the first pass only counts frames, so that negative numbers can be resolved before any is kept
  const { delays } = decodeGif(buf, () => false);
  const wanted = new Set(
    numbers.map((n) => {
      const frame = Number(n) < 0 ? delays.length + Number(n) : Number(n);
      if (frame < 0 || frame >= delays.length) throw new Error(`frame ${n} is out of range: the GIF has ${delays.length} frames (0 to ${delays.length - 1})`);
      return frame;
    }),
  );
  gif = decodeGif(buf, (i) => wanted.has(i));
} catch (err) {
  fail(`${file}: ${err.message}`);
}

const { width, height, loop, delays, stills } = gif;
if (crop && (crop[0] + crop[2] > width || crop[1] + crop[3] > height)) {
  fail(`--crop ${values.crop} reaches outside the ${width}x${height} picture`);
}

const slowest = Math.max(...delays);
const fastest = Math.min(...delays);
const frameTime = fastest === slowest ? `${fastest} cs a frame (${+(100 / fastest).toFixed(2)} fps)` : `${fastest} to ${slowest} cs a frame`;
const repeats = loop === 0 ? "loops forever" : loop === null ? "plays once" : `repeats ${loop} times`;
process.stdout.write(`${file}: ${width}x${height}, ${delays.length} frames, ${frameTime}, ${repeats}, ${buf.length.toLocaleString("en-US")} bytes\n`);

const dir = values.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "stills-"));
fs.mkdirSync(dir, { recursive: true });

const [cx, cy, cw, ch] = crop ?? [0, 0, width, height];
for (const frame of [...stills.keys()].sort((a, b) => a - b)) {
  const rgb = stills.get(frame);
  const out = new Uint8Array(cw * zoom * ch * zoom * 3);
  for (let y = 0; y < ch * zoom; y++) {
    const row = ((cy + Math.floor(y / zoom)) * width + cx) * 3;
    for (let x = 0, o = y * cw * zoom * 3; x < cw * zoom; x++, o += 3) {
      const from = row + Math.floor(x / zoom) * 3;
      out[o] = rgb[from];
      out[o + 1] = rgb[from + 1];
      out[o + 2] = rgb[from + 2];
    }
  }
  const name = path.join(dir, `f${String(frame).padStart(3, "0")}.png`);
  fs.writeFileSync(name, encodePng(cw * zoom, ch * zoom, out));
  process.stdout.write(`frame ${frame}: ${name} (${cw * zoom}x${ch * zoom})\n`);
}
