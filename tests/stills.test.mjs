// gif_stills.mjs on a GIF built in the test, so no browser is needed.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { GifEncoder } from "../skills/animated-flow-gif/scripts/gif.mjs";
import { decodePng } from "../skills/animated-flow-gif/scripts/png.mjs";
import { run } from "./helpers.mjs";

const W = 40;
const H = 30;
const DARK = [16, 32, 48];
const ORANGE = [255, 128, 0];

let dir;
let gif;

// frame i has an 8 by 8 orange square at x = 4 * i, y = 10
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "stills-test-"));
  const palette = new Uint8Array(768);
  palette.set(DARK, 0);
  palette.set(ORANGE, 3);
  const encoder = new GifEncoder({ width: W, height: H, palette, delayCs: 5 });
  for (let i = 0; i < 6; i++) {
    const frame = new Uint8Array(W * H);
    for (let y = 10; y < 18; y++) for (let x = 4 * i; x < 4 * i + 8; x++) frame[y * W + x] = 1;
    encoder.add(frame);
  }
  gif = path.join(dir, "squares.gif");
  fs.writeFileSync(gif, encoder.finish());
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

const pixel = ({ width, data, channels }, x, y) => [...data.subarray((y * width + x) * channels, (y * width + x) * channels + 3)];
const readPng = (file) => decodePng(fs.readFileSync(file));

describe("gif_stills", () => {
  test("writes the first and last frame by default and describes the file", async () => {
    const out = path.join(dir, "default");
    const { status, stdout } = await run("gif_stills.mjs", [gif, "--dir", out]);
    assert.equal(status, 0);
    assert.match(stdout, /40x30, 6 frames, 5 cs a frame \(20 fps\), loops forever/);
    assert.deepEqual(fs.readdirSync(out).sort(), ["f000.png", "f005.png"]);
    const first = readPng(path.join(out, "f000.png"));
    assert.deepEqual([first.width, first.height], [W, H]);
    assert.deepEqual(pixel(first, 3, 12), ORANGE);
    assert.deepEqual(pixel(first, 8, 12), DARK);
    assert.deepEqual(pixel(readPng(path.join(out, "f005.png")), 3, 12), DARK);
  });

  test("counts negative frame numbers from the end, even when one stands alone", async () => {
    const out = path.join(dir, "negative");
    const { status } = await run("gif_stills.mjs", [gif, "-2", "--dir", out]);
    assert.equal(status, 0);
    assert.deepEqual(fs.readdirSync(out), ["f004.png"]);
    assert.deepEqual(pixel(readPng(path.join(out, "f004.png")), 16, 12), ORANGE);
    assert.deepEqual(pixel(readPng(path.join(out, "f004.png")), 15, 12), DARK);
  });

  test("crops and enlarges with nearest neighbor, so a square stays a square", async () => {
    const out = path.join(dir, "zoom");
    const { status } = await run("gif_stills.mjs", [gif, "1,-1", "--dir", out, "--crop", "2,8,14,12", "--zoom", "4"]);
    assert.equal(status, 0);
    const still = readPng(path.join(out, "f001.png"));
    assert.deepEqual([still.width, still.height], [56, 48]);
    // frame 1 has the square at x 4 to 11, y 10 to 17: in the crop that is x 2 to 9, y 2 to 9, times 4
    assert.deepEqual(pixel(still, 8, 8), ORANGE);
    assert.deepEqual(pixel(still, 39, 39), ORANGE);
    assert.deepEqual(pixel(still, 7, 8), DARK);
    assert.deepEqual(pixel(still, 40, 8), DARK);
    assert.deepEqual(pixel(still, 8, 7), DARK);
    assert.deepEqual(pixel(still, 8, 40), DARK);
  });

  test("says what is wrong with a frame, crop or file it cannot use", async () => {
    const out = path.join(dir, "errors");
    let r = await run("gif_stills.mjs", [gif, "6", "--dir", out]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /frame 6 is out of range: the GIF has 6 frames \(0 to 5\)/);
    r = await run("gif_stills.mjs", [gif, "-7", "--dir", out]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /out of range/);
    r = await run("gif_stills.mjs", [gif, "0", "--dir", out, "--crop", "30,0,20,10"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /reaches outside the 40x30 picture/);
    r = await run("gif_stills.mjs", [path.join(dir, "missing.gif"), "0"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read/);
    fs.writeFileSync(path.join(dir, "fake.gif"), "not a gif");
    r = await run("gif_stills.mjs", [path.join(dir, "fake.gif"), "0"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not a GIF/);
    assert.equal(fs.existsSync(out), false, "a failed run writes nothing");
  });

  test("exits 2 for a command line it cannot parse", async () => {
    for (const args of [[], [gif, "a,b"], [gif, "0", "--zoom", "0"], [gif, "0", "--zoom", "1.5"], [gif, "0", "--crop", "1,2,3"], [gif, "0", "--nope"], [gif, "0", "1"]]) {
      const { status, stderr } = await run("gif_stills.mjs", args);
      assert.equal(status, 2, args.join(" "));
      assert.match(stderr, /usage: node gif_stills.mjs/);
    }
  });
});
