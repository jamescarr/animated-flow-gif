// A GIF codec sized for this skill: one shared palette fitted to the frames, frames stored as the
// pixels that changed, and a decoder for looking at the result. Stdlib only.
//
// The palette has 256 entries. The first hold the scene's key colors, exactly, so the colors that
// carry meaning cannot be muddied by the fit. The next are fitted to every other color the frames
// use. The last, index 255, is never a color: every frame after the first uses it for "same as the
// frame before", which is what keeps a busy 240-frame loop under a few megabytes.

export const TRANSPARENT = 255;
const PALETTE_BYTES = 256 * 3;

/** A count per 0xRRGGBB color. */
export const newHistogram = () => new Uint32Array(1 << 24);

/** Adds the pixels of one frame (`channels` bytes each, red first) to a histogram. */
export function countColors(counts, data, channels) {
  for (let i = 0; i < data.length; i += channels) {
    counts[(data[i] << 16) | (data[i + 1] << 8) | data[i + 2]]++;
  }
}

/**
 * Splits the box with the largest squared error along its widest channel, at the mean, until there
 * are `room` boxes. Splitting by error rather than by population gives a rare saturated color its
 * own entry instead of averaging it into a neighbor.
 */
function cut(list, counts, room) {
  const measure = (lo, hi) => {
    let weight = 0;
    const sum = [0, 0, 0];
    const squares = [0, 0, 0];
    for (let i = lo; i < hi; i++) {
      const c = list[i];
      const k = counts[c];
      const rgb = [c >> 16, (c >> 8) & 255, c & 255];
      weight += k;
      for (let ch = 0; ch < 3; ch++) {
        sum[ch] += k * rgb[ch];
        squares[ch] += k * rgb[ch] * rgb[ch];
      }
    }
    const mean = sum.map((s) => s / weight);
    const spread = squares.map((s, ch) => s - weight * mean[ch] * mean[ch]);
    const axis = spread.indexOf(Math.max(...spread));
    const error = hi - lo === 1 ? 0 : spread[0] + spread[1] + spread[2];
    return { lo, hi, mean, axis, error };
  };

  const boxes = [measure(0, list.length)];
  while (boxes.length < room) {
    let worst = 0;
    for (let i = 1; i < boxes.length; i++) {
      if (boxes[i].error > boxes[worst].error) worst = i;
    }
    const box = boxes[worst];
    if (box.hi - box.lo < 2) break;
    const shift = 16 - 8 * box.axis;
    const part = list.subarray(box.lo, box.hi).sort((a, b) => ((a >> shift) & 255) - ((b >> shift) & 255));
    let mid = 1;
    while (mid < part.length - 1 && ((part[mid] >> shift) & 255) <= box.mean[box.axis]) mid++;
    boxes.splice(worst, 1, measure(box.lo, box.lo + mid), measure(box.lo + mid, box.hi));
  }
  return boxes.map((box) => (Math.round(box.mean[0]) << 16) | (Math.round(box.mean[1]) << 8) | Math.round(box.mean[2]));
}

/**
 * Builds the shared palette: `keys` (0xRRGGBB numbers) first, then colors fitted to the histogram.
 * When the frames use few enough colors they are all kept exactly.
 * Returns { palette, used }: 768 bytes, and how many leading entries are colors.
 */
export function fitPalette(counts, keys) {
  const room = TRANSPARENT - keys.length;
  const isKey = new Set(keys);
  const colors = [];
  for (let c = 0; c < counts.length; c++) {
    if (counts[c] && !isKey.has(c)) colors.push(c);
  }
  const fitted = colors.length <= room ? colors : cut(Uint32Array.from(colors), counts, room);
  const palette = new Uint8Array(PALETTE_BYTES);
  [...keys, ...fitted].forEach((c, i) => {
    palette[i * 3] = c >> 16;
    palette[i * 3 + 1] = (c >> 8) & 255;
    palette[i * 3 + 2] = c & 255;
  });
  return { palette, used: keys.length + fitted.length };
}

/**
 * Returns map(data, channels, out): writes the index of the nearest of the palette's first `used`
 * colors for each pixel. No dithering: flat shapes stay flat, and unchanged pixels stay unchanged.
 */
export function nearestIndex(palette, used) {
  const cache = new Int16Array(1 << 24).fill(-1);
  return (data, channels, out) => {
    for (let i = 0, p = 0; i < data.length; i += channels, p++) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const c = (r << 16) | (g << 8) | b;
      let index = cache[c];
      if (index < 0) {
        let best = Infinity;
        for (let k = 0; k < used; k++) {
          const dr = r - palette[k * 3];
          const dg = g - palette[k * 3 + 1];
          const db = b - palette[k * 3 + 2];
          const d = dr * dr + dg * dg + db * db;
          if (d < best) {
            best = d;
            index = k;
          }
        }
        cache[c] = index;
      }
      out[p] = index;
    }
  };
}

class Bytes {
  constructor() {
    this.buf = new Uint8Array(1 << 16);
    this.length = 0;
  }

  #room(n) {
    if (this.length + n <= this.buf.length) return;
    const grown = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
    grown.set(this.buf.subarray(0, this.length));
    this.buf = grown;
  }

  byte(v) {
    this.#room(1);
    this.buf[this.length++] = v;
  }

  u16(v) {
    this.#room(2);
    this.buf[this.length++] = v & 255;
    this.buf[this.length++] = v >> 8;
  }

  bytes(arr) {
    this.#room(arr.length);
    this.buf.set(arr, this.length);
    this.length += arr.length;
  }
}

const CLEAR = 256;
const END = 257;
const FIRST_CODE = 258;
const MAX_CODES = 4096;

// (prefix code << 8 | next index) -> code. 0 means empty: real codes start at 258.
const TABLE = new Uint16Array(MAX_CODES << 8);

/** Writes `pixels` as GIF image data: the code size, LZW codes in sub-blocks of up to 255 bytes, a terminator. */
function lzw(pixels, out) {
  const taken = [];
  const block = new Uint8Array(255);
  let fill = 0;
  let acc = 0;
  let bits = 0;
  let next = FIRST_CODE;
  let width = 9;

  const emit = (code) => {
    acc |= code << bits;
    bits += width;
    while (bits >= 8) {
      block[fill++] = acc & 255;
      acc >>>= 8;
      bits -= 8;
      if (fill === 255) {
        out.byte(255);
        out.bytes(block);
        fill = 0;
      }
    }
  };

  out.byte(8);
  emit(CLEAR);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const k = pixels[i];
    const key = (prefix << 8) | k;
    const code = TABLE[key];
    if (code) {
      prefix = code;
      continue;
    }
    emit(prefix);
    if (next === MAX_CODES) {
      emit(CLEAR);
      for (const t of taken) TABLE[t] = 0;
      taken.length = 0;
      next = FIRST_CODE;
      width = 9;
    } else {
      if (next >= 1 << width) width++;
      TABLE[key] = next++;
      taken.push(key);
    }
    prefix = k;
  }
  emit(prefix);
  // a decoder adds one more entry on reading that code, and widens when its table reaches this size
  if (next === 1 << width && width < 12) width++;
  emit(END);
  if (bits) block[fill++] = acc & 255;
  if (fill) {
    out.byte(fill);
    out.bytes(block.subarray(0, fill));
  }
  out.byte(0);
  for (const t of taken) TABLE[t] = 0;
}

/**
 * Streams frames of palette indices into a looping GIF.
 * `palette` is 768 bytes whose index 255 is unused; `delayCs` is the frame time in centiseconds.
 */
export class GifEncoder {
  #out = new Bytes();
  #prev = null;

  constructor({ width, height, palette, delayCs }) {
    this.width = width;
    this.height = height;
    this.delayCs = delayCs;
    const out = this.#out;
    out.bytes(Buffer.from("GIF89a", "latin1"));
    out.u16(width);
    out.u16(height);
    out.bytes([0xf7, 0, 0]); // a 256-entry global color table
    out.bytes(palette);
    out.bytes([0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0", "latin1"), 3, 1, 0, 0, 0]); // loop forever
  }

  /** Adds one frame: width * height indices, none of them 255. */
  add(indices) {
    const { width, height } = this;
    if (!this.#prev) {
      this.#image(0, 0, width, height, indices, false);
      this.#prev = Uint8Array.from(indices);
      return;
    }
    const prev = this.#prev;
    let top = -1;
    let bottom = -1;
    let left = width;
    let right = -1;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (indices[i] === prev[i]) continue;
        if (top < 0) top = y;
        bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    if (top < 0) {
      this.#image(0, 0, 1, 1, [TRANSPARENT], true); // nothing moved: hold the picture for one frame
      return;
    }
    const w = right - left + 1;
    const h = bottom - top + 1;
    const patch = new Uint8Array(w * h);
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0, i = (top + y) * width + left; x < w; x++, i++, p++) {
        patch[p] = indices[i] === prev[i] ? TRANSPARENT : indices[i];
      }
    }
    this.#image(left, top, w, h, patch, true);
    prev.set(indices);
  }

  #image(x, y, w, h, pixels, transparent) {
    const out = this.#out;
    // graphic control: keep this frame in place when the next one draws over it
    out.bytes([0x21, 0xf9, 4, (1 << 2) | (transparent ? 1 : 0)]);
    out.u16(this.delayCs);
    out.bytes([transparent ? TRANSPARENT : 0, 0]);
    out.byte(0x2c);
    out.u16(x);
    out.u16(y);
    out.u16(w);
    out.u16(h);
    out.byte(0);
    lzw(pixels, out);
  }

  finish() {
    this.#out.byte(0x3b);
    return Buffer.from(this.#out.buf.buffer, 0, this.#out.length);
  }
}

function unlzw(codeSize, data, count) {
  const clear = 1 << codeSize;
  const end = clear + 1;
  const prefix = new Uint16Array(MAX_CODES);
  const suffix = new Uint8Array(MAX_CODES);
  const stack = new Uint8Array(MAX_CODES + 1);
  const out = new Uint8Array(count);
  let width = codeSize + 1;
  let next = end + 1;
  let prev = -1;
  let first = 0;
  let acc = 0;
  let bits = 0;
  let at = 0;
  let op = 0;
  for (;;) {
    while (bits < width) {
      if (at >= data.length) throw new Error("GIF image data ends before its end code");
      acc |= data[at++] << bits;
      bits += 8;
    }
    const code = acc & ((1 << width) - 1);
    acc >>>= width;
    bits -= width;
    if (code === clear) {
      width = codeSize + 1;
      next = end + 1;
      prev = -1;
      continue;
    }
    if (code === end) break;
    if (prev < 0) {
      if (code >= clear) throw new Error("GIF image data starts with a code that is not a color");
      out[op++] = code;
      prev = first = code;
      continue;
    }
    if (code > next) throw new Error("GIF image data uses a code before defining it");
    let sp = 0;
    let c = code;
    if (code === next) {
      stack[sp++] = first;
      c = prev;
    }
    while (c >= clear) {
      stack[sp++] = suffix[c];
      c = prefix[c];
    }
    first = c;
    stack[sp++] = c;
    if (next < MAX_CODES) {
      prefix[next] = prev;
      suffix[next] = first;
      next++;
      if (next === 1 << width && width < 12) width++;
    }
    prev = code;
    if (op + sp > count) throw new Error("GIF image data holds more pixels than its frame");
    while (sp) out[op++] = stack[--sp];
  }
  if (op !== count) throw new Error("GIF image data holds fewer pixels than its frame");
  return out;
}

/**
 * Reads a GIF and plays it forward onto an RGB canvas.
 * Returns { width, height, loop, delays, palette, stills }: `loop` is the repeat count (0 = forever,
 * null = plays once), `delays` one entry per frame in centiseconds, `palette` the global color
 * table, and `stills` a Map from frame number to the full RGB picture shown during that frame, for
 * the frames `keep(i)` accepts. Interlaced frames and "restore to previous" disposal are not handled.
 */
export function decodeGif(buf, keep = () => true) {
  const magic = buf.toString("latin1", 0, 6);
  if (magic !== "GIF89a" && magic !== "GIF87a") throw new Error("not a GIF");
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  let at = 13;
  let palette = null;
  if (buf[10] & 0x80) {
    const size = 3 << ((buf[10] & 7) + 1);
    palette = buf.subarray(at, at + size);
    at += size;
  }

  const blocks = () => {
    const parts = [];
    while (buf[at]) {
      parts.push(buf.subarray(at + 1, at + 1 + buf[at]));
      at += 1 + buf[at];
    }
    at++;
    return Buffer.concat(parts);
  };

  const canvas = new Uint8Array(width * height * 3);
  const delays = [];
  const stills = new Map();
  let loop = null;
  let control = { disposal: 0, delay: 0, transparent: -1 };
  for (;;) {
    if (at >= buf.length) throw new Error("GIF ends without a trailer");
    const marker = buf[at++];
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      const label = buf[at++];
      const body = blocks();
      if (label === 0xf9) {
        control = { disposal: (body[0] >> 2) & 7, delay: body.readUInt16LE(1), transparent: body[0] & 1 ? body[3] : -1 };
      } else if (label === 0xff && body.toString("latin1", 0, 11) === "NETSCAPE2.0") {
        loop = body.readUInt16LE(12);
      }
      continue;
    }
    if (marker !== 0x2c) throw new Error(`unexpected GIF block 0x${marker.toString(16)} at byte ${at - 1}`);
    const x = buf.readUInt16LE(at);
    const y = buf.readUInt16LE(at + 2);
    const w = buf.readUInt16LE(at + 4);
    const h = buf.readUInt16LE(at + 6);
    const flags = buf[at + 8];
    at += 9;
    if (flags & 0x40) throw new Error("interlaced GIF frames are not supported");
    if (control.disposal === 3) throw new Error('GIF frames with "restore to previous" disposal are not supported');
    let table = palette;
    if (flags & 0x80) {
      const size = 3 << ((flags & 7) + 1);
      table = buf.subarray(at, at + size);
      at += size;
    }
    if (!table) throw new Error("GIF frame has no color table");
    const codeSize = buf[at++];
    const pixels = unlzw(codeSize, blocks(), w * h);
    for (let row = 0, p = 0; row < h; row++) {
      for (let col = 0, o = ((y + row) * width + x) * 3; col < w; col++, p++, o += 3) {
        const index = pixels[p];
        if (index === control.transparent) continue;
        canvas[o] = table[index * 3];
        canvas[o + 1] = table[index * 3 + 1];
        canvas[o + 2] = table[index * 3 + 2];
      }
    }
    if (keep(delays.length)) stills.set(delays.length, canvas.slice());
    delays.push(control.delay);
    if (control.disposal === 2) {
      for (let row = 0; row < h; row++) canvas.fill(0, ((y + row) * width + x) * 3, ((y + row) * width + x + w) * 3);
    }
    control = { disposal: 0, delay: 0, transparent: -1 };
  }
  return { width, height, loop, delays, palette, stills };
}
