// The GIF and PNG codecs, with no browser involved.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import zlib from "node:zlib";
import { countColors, decodeGif, fitPalette, GifEncoder, nearestIndex, newHistogram, TRANSPARENT } from "../skills/animated-flow-gif/scripts/gif.mjs";
import { decodePng, encodePng } from "../skills/animated-flow-gif/scripts/png.mjs";

function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 256 distinct colors, so a wrong index always shows up as a wrong pixel. */
function distinctPalette() {
  const palette = new Uint8Array(768);
  for (let i = 0; i < 256; i++) palette.set([i, 255 - i, (i * 7) & 255], i * 3);
  return palette;
}

const noise = (rand, n) => Uint8Array.from({ length: n }, () => Math.floor(rand() * 255));

function expectedRgb(palette, indices) {
  const rgb = new Uint8Array(indices.length * 3);
  indices.forEach((index, i) => rgb.set(palette.subarray(index * 3, index * 3 + 3), i * 3));
  return rgb;
}

function encodeAll(width, height, frames, delayCs = 5, palette = distinctPalette()) {
  const gif = new GifEncoder({ width, height, palette, delayCs });
  for (const frame of frames) gif.add(frame);
  return gif.finish();
}

describe("gif", () => {
  test("frames survive a round trip: unchanged regions, a repeated frame, noise that forces table resets", () => {
    const width = 200;
    const height = 150;
    const rand = prng(7);
    const palette = distinctPalette();

    const flat = new Uint8Array(width * height).fill(3);
    const block = Uint8Array.from(flat);
    for (let y = 40; y < 44; y++) for (let x = 90; x < 95; x++) block[y * width + x] = 200;
    const same = Uint8Array.from(block);
    const loud = noise(rand, width * height);
    const loudMoved = Uint8Array.from(loud);
    for (let y = 100; y < 110; y++) for (let x = 10; x < 30; x++) loudMoved[y * width + x] = 254;
    const frames = [flat, block, same, loud, loudMoved, flat];

    const decoded = decodeGif(encodeAll(width, height, frames, 8, palette));
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.equal(decoded.loop, 0);
    assert.deepEqual(decoded.delays, frames.map(() => 8));
    frames.forEach((frame, i) => {
      assert.deepEqual(Buffer.from(decoded.stills.get(i)), Buffer.from(expectedRgb(palette, frame)), `frame ${i}`);
    });
  });

  test("a frame that changed one pixel costs a few bytes, not a picture", () => {
    const width = 200;
    const height = 150;
    const picture = noise(prng(11), width * height);
    const nudged = Uint8Array.from(picture);
    nudged[75 * width + 100] = (nudged[75 * width + 100] + 1) % 255;

    const one = encodeAll(width, height, [picture]).length;
    const nudge = encodeAll(width, height, [picture, nudged]).length - one;
    const repeat = encodeAll(width, height, [picture, picture]).length - one;
    assert.ok(nudge < 60, `a one pixel change took ${nudge} bytes`);
    assert.ok(repeat < 40, `a repeated frame took ${repeat} bytes`);
  });

  test("the last code is written at the right width around every width boundary", () => {
    // Each noise pixel is about one LZW code, so these sweeps land the end of the stream on the points
    // where the decoder widens its codes (512, 1024, 2048 entries) and where the table fills (4096).
    const palette = distinctPalette();
    const rand = prng(3);
    const source = noise(rand, 4600);
    for (const [from, to] of [[200, 320], [720, 820], [1740, 1840], [3780, 3900], [4000, 4600]]) {
      for (let n = from; n <= to; n++) {
        const pixels = source.subarray(0, n);
        const decoded = decodeGif(encodeAll(n, 1, [pixels], 5, palette));
        assert.deepEqual(Buffer.from(decoded.stills.get(0)), Buffer.from(expectedRgb(palette, pixels)), `${n} noise pixels`);
      }
    }
    // a run of one color adds an entry per code, so its codes cover 1, 2, 3 ... pixels: the 255th code
    // ends a run of 32385 to 32640 pixels, which puts the end of stream at the 512 entry boundary
    for (let n = 32380; n <= 32650; n++) {
      const pixels = new Uint8Array(n).fill(9);
      const decoded = decodeGif(encodeAll(n, 1, [pixels], 5, palette));
      assert.deepEqual(Buffer.from(decoded.stills.get(0)), Buffer.from(expectedRgb(palette, pixels)), `a run of ${n}`);
    }
  });

  test("a one pixel picture and a one pixel table survive", () => {
    const palette = distinctPalette();
    const decoded = decodeGif(encodeAll(1, 1, [Uint8Array.of(77), Uint8Array.of(78)], 5, palette));
    assert.deepEqual([...decoded.stills.get(0)], [...palette.subarray(77 * 3, 77 * 3 + 3)]);
    assert.deepEqual([...decoded.stills.get(1)], [...palette.subarray(78 * 3, 78 * 3 + 3)]);
  });

  test("decoding keeps only the frames asked for, and rejects what is not a GIF", () => {
    const frames = [0, 1, 2, 3].map((v) => new Uint8Array(16).fill(v));
    const decoded = decodeGif(encodeAll(4, 4, frames), (i) => i === 1 || i === 3);
    assert.deepEqual([...decoded.stills.keys()], [1, 3]);
    assert.equal(decoded.delays.length, 4);
    assert.throws(() => decodeGif(Buffer.from("not a gif at all")), /not a GIF/);
    assert.throws(() => decodeGif(encodeAll(4, 4, frames).subarray(0, 60)), /GIF/);
  });
});

describe("palette", () => {
  const hex = (palette, i) => [...palette.subarray(i * 3, i * 3 + 3)];
  const num = (r, g, b) => (r << 16) | (g << 8) | b;

  test("key colors come first and stay exact however crowded the frames are", () => {
    const rand = prng(5);
    const counts = newHistogram();
    for (let i = 0; i < 3000; i++) counts[num(Math.floor(rand() * 256), Math.floor(rand() * 256), Math.floor(rand() * 256))] += 1 + Math.floor(rand() * 50);
    const keys = [num(10, 10, 15), num(255, 230, 0), num(0, 240, 255)];
    const { palette, used } = fitPalette(counts, keys);
    keys.forEach((key, i) => assert.deepEqual(hex(palette, i), [key >> 16, (key >> 8) & 255, key & 255]));
    assert.equal(used, 255);
  });

  test("few colors are kept losslessly", () => {
    const colors = [num(1, 2, 3), num(200, 100, 50), num(7, 7, 7), num(250, 250, 0), num(0, 0, 90)];
    const counts = newHistogram();
    colors.forEach((c, i) => (counts[c] = i + 1));
    const keys = [num(250, 250, 0)];
    const { palette, used } = fitPalette(counts, keys);
    assert.equal(used, colors.length); // the key is one of the five, so it is not listed twice
    const map = nearestIndex(palette, used);
    for (const c of colors) {
      const out = new Uint8Array(1);
      map(Uint8Array.of(c >> 16, (c >> 8) & 255, c & 255), 3, out);
      assert.deepEqual(hex(palette, out[0]), [c >> 16, (c >> 8) & 255, c & 255]);
    }
  });

  test("a rare bright color among thousands of dark ones still gets a close entry", () => {
    const rand = prng(9);
    const counts = newHistogram();
    for (let i = 0; i < 4000; i++) counts[num(Math.floor(rand() * 40), Math.floor(rand() * 40), Math.floor(rand() * 40))] += 300 + Math.floor(rand() * 400);
    const bright = [255, 40, 70];
    counts[num(...bright)] = 25;
    const { palette, used } = fitPalette(counts, [num(10, 10, 15)]);
    const map = nearestIndex(palette, used);
    const out = new Uint8Array(1);
    map(Uint8Array.from(bright), 3, out);
    const got = hex(palette, out[0]);
    const distance = Math.max(...got.map((v, i) => Math.abs(v - bright[i])));
    assert.ok(distance <= 24, `the nearest entry to ${bright} is ${got}`);
  });

  test("index 255 never holds a color and no pixel maps to it", () => {
    const rand = prng(13);
    const counts = newHistogram();
    const data = new Uint8Array(3 * 20000);
    for (let i = 0; i < data.length; i++) data[i] = Math.floor(rand() * 256);
    countColors(counts, data, 3);
    const { palette, used } = fitPalette(counts, [num(0, 0, 0)]);
    assert.ok(used <= TRANSPARENT);
    assert.deepEqual(hex(palette, TRANSPARENT), [0, 0, 0]);
    const out = new Uint8Array(20000);
    nearestIndex(palette, used)(data, 3, out);
    assert.ok(out.every((index) => index < TRANSPARENT));
  });

  test("a four channel frame is counted by its color, not its alpha", () => {
    const counts = newHistogram();
    countColors(counts, Uint8Array.of(1, 2, 3, 255, 1, 2, 3, 255, 9, 9, 9, 255), 4);
    assert.equal(counts[num(1, 2, 3)], 2);
    assert.equal(counts[num(9, 9, 9)], 1);
  });
});

describe("png", () => {
  const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /** Builds a PNG from rows that are already filtered, with CRCs from node's own zlib. */
  function pngFrom(width, height, colorType, rawRows) {
    const chunk = (type, body) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, "latin1");
      const tail = Buffer.alloc(4);
      tail.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])), 0);
      return Buffer.concat([head, body, tail]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = colorType;
    return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rawRows)), chunk("IEND", Buffer.alloc(0))]);
  }

  /** The PNG filters, written from the specification rather than shared with the decoder. */
  function filterRow(type, row, prior, bpp) {
    const out = Buffer.alloc(row.length + 1);
    out[0] = type;
    for (let i = 0; i < row.length; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prior ? prior[i] : 0;
      const c = i >= bpp && prior ? prior[i - bpp] : 0;
      let predicted = 0;
      if (type === 1) predicted = a;
      else if (type === 2) predicted = b;
      else if (type === 3) predicted = Math.floor((a + b) / 2);
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[i + 1] = (row[i] - predicted) & 255;
    }
    return out;
  }

  for (const [name, channels, colorType] of [["RGB", 3, 2], ["RGBA", 4, 6]]) {
    test(`decodes ${name} rows filtered with each of the five filters`, () => {
      const width = 13;
      const height = 20;
      const rand = prng(21);
      const stride = width * channels;
      // Paeth only differs between implementations when two of its distances tie, which random bytes
      // almost never do: rows 1 and 2 of every four hold values 0 to 3 so that ties are common
      const rows = Array.from({ length: height }, (_, y) =>
        Buffer.from(Array.from({ length: stride }, () => Math.floor(rand() * (y % 4 === 1 || y % 4 === 2 ? 4 : 256)))),
      );
      // four rows per filter type, each of them with a real prior row
      const raw = Buffer.concat(rows.map((row, y) => filterRow(Math.floor(y / 4) % 5, row, y ? rows[y - 1] : null, channels)));
      const decoded = decodePng(pngFrom(width, height, colorType, raw));
      assert.equal(decoded.width, width);
      assert.equal(decoded.height, height);
      assert.equal(decoded.channels, channels);
      assert.deepEqual(Buffer.from(decoded.data), Buffer.concat(rows));
    });
  }

  test("encodes a PNG other decoders can read: valid CRCs, and a round trip through decode", () => {
    const rand = prng(33);
    const rgb = Uint8Array.from({ length: 17 * 9 * 3 }, () => Math.floor(rand() * 256));
    const png = encodePng(17, 9, rgb);
    assert.deepEqual(png.subarray(0, 8), SIGNATURE);
    for (let at = 8; at < png.length; ) {
      const length = png.readUInt32BE(at);
      const body = png.subarray(at + 4, at + 8 + length);
      assert.equal(png.readUInt32BE(at + 8 + length), zlib.crc32(body), `CRC of ${png.toString("latin1", at + 4, at + 8)}`);
      at += 12 + length;
    }
    const decoded = decodePng(png);
    assert.deepEqual([decoded.width, decoded.height, decoded.channels], [17, 9, 3]);
    assert.deepEqual(Buffer.from(decoded.data), Buffer.from(rgb));
  });

  test("rejects what it cannot read instead of returning garbage", () => {
    assert.throws(() => decodePng(Buffer.from("GIF89a, not a png")), /not a PNG/);
    const sixteenBit = Buffer.from(pngFrom(2, 2, 2, Buffer.alloc(2 * (6 + 1))));
    sixteenBit[8 + 8 + 8] = 16; // IHDR bit depth
    assert.throws(() => decodePng(sixteenBit), /unsupported PNG/);
    assert.throws(() => decodePng(pngFrom(3, 3, 2, Buffer.alloc(5))), /wrong length/);
    const unknownFilter = Buffer.alloc(2 * (6 + 1));
    unknownFilter[0] = 9;
    assert.throws(() => decodePng(pngFrom(2, 2, 2, unknownFilter)), /unknown filter 9/);
  });
});
