---
name: animated-flow-gif
description: >-
  Use when a page, README, blog post or doc explains a mechanism over time (batching,
  group commit, queues, fan-out, backpressure, retries) and a looping GIF would show it
  better than a static diagram: colored items stream in, fill a batch or queue, get
  processed and ship out, with live counters. Builds one HTML canvas scene from a themed
  template and renders it to a GIF with scripts/render_gif.mjs (Node and Chrome, no
  dependencies). Not for static diagrams, interactive simulations, or video.
license: MIT
compatibility: "needs node >= 22 and Chrome, Chromium, Brave or Edge (CHROME overrides the lookup); the bundled scenes also need network access to Google Fonts"
metadata:
  author: jamescarr
  version: "1.1.0"
---
# Animated flow GIF

A scene is one HTML page that draws a canvas as a pure function of time. `scripts/render_gif.mjs` loads it in headless Chrome, captures every frame and writes a looping GIF. Commit the GIF next to the content that embeds it: a build that only runs a static site generator will not render it.

`<skill-dir>` below is the directory this skill is installed in, for example `~/.claude/skills/animated-flow-gif`, `~/.omp/agent/skills/animated-flow-gif` or `.agents/skills/animated-flow-gif`, and `skills/animated-flow-gif` in the https://github.com/jamescarr/animated-flow-gif repo.

Read a finished scene before writing one: the example whose mechanism is closest to yours.

| Example | Mechanism | Read it for |
| --- | --- | --- |
| `examples/software-factory.html` | A worker pool with one shared lock, a gate with a retry, a return path that releases the next item | A schedule written as a table, blocks that move between stations, a `problems()` that checks a mutex and that the loop closes |
| `examples/group-commit-flow.html` | Batching into one commit, replies on a return rail, load shedding | Three copies of the loop for buffers and groups that cross the wrap |
| `examples/parcel-sort.html` | Routing by key, then batches released by size | A schedule built from the far end and fitted to one shared belt |
| `examples/kitchen-pass.html` | Scatter and gather: a split, work of different lengths, a join that waits | Slots and tickets handed out first-free across the wrap |

## Files

| Path | What |
| --- | --- |
| `assets/template.html` | Starter scene: three sources, a batch box that flushes every 3 s, a pipe. One `THEME` block holds every color and font. Renders as it stands. |
| `examples/*.html` | Four finished scenes, listed above. As GIFs they run from 0.34 MB to 2.7 MB. |
| `scripts/render_gif.mjs` | Scene to GIF. Checks meta, fonts, the scene's `problems()` and every frame, shares one palette, enforces a size budget. |
| `scripts/gif_stills.mjs` | GIF to PNG stills, to look at what was written. |
| `scripts/gif.mjs`, `scripts/png.mjs` | The codec both scripts use. No need to read them. |

```bash
node <skill-dir>/scripts/render_gif.mjs SCENE.html OUT.gif [--max-bytes N]
node <skill-dir>/scripts/gif_stills.mjs OUT.gif [FRAMES] [--dir DIR] [--crop X,Y,W,H] [--zoom N]
```

Both exit 0 on success, 1 on failure with the reason on stderr, 2 on a bad command line. Opening a scene in a browser plays the loop live, with no rendering.

## Workflow

1. **Find the beat.** Read the text the figure will sit under. Write one sentence: "many X come in, one Y happens, many Z go out". List the sources, the stages, what accumulates, what releases it (size, timer, ack), what gets refused, and what travels back to the source. Anything the text does not state is either left out or drawn as plainly illustrative (invented source names, box capacities), and the pull request or commit message says so.
2. **Settle the style.** If the user has not said, ask once: look, placement, palette, HUD. Defaults: flat 2D neon, inline under the heading that explains the mechanism, colors matched to the site (see Theme), full HUD. The template draws flat 2D only; an isometric look needs new drawing code and has to survive the 255-color limit.
3. **Storyboard on 800 by 450.** Stages run left to right in the order data flows. A return path (an ack, a 201) runs on a rail above them. HUD tiles sit at y=390. Write each sprite phase as a table row (interval, position, easing) in the scene's header comment before coding it.
4. **Write the scene.** Copy `assets/template.html` next to the content, set the `THEME`, replace the mechanism, keep the rules below.
5. **Render and verify** (below), then embed.

## Theme

The template draws every color and font from one `THEME` block. Tints, the grid, translucent rules, `meta.keyColors` and `meta.fonts` are derived from it, so they cannot drift from it.

```js
const THEME = {
  paper, panel, ink, text, muted,   // ground and type
  accent,                           // title, rules, grid
  batch, out, fail,                 // the accumulating stage, the shipping stage, refusals only
  sources: [...],                   // one per source
  mono: '"JetBrains Mono"', caps: '"Share Tech Mono"',
};
```

To match a site, read its CSS (background, text and link colors, custom properties, `font-family`) and fill the block from it:

* `paper` is the surface directly behind the GIF, so the figure has no visible box. That is often not the page background: a site may put posts in a card or panel. In the browser, walk up from the `<img>` through its parents to the first opaque `getComputedStyle(el).backgroundColor`, and use that. Use a deliberately different color only if the site draws figures as cards.
* `ink`, `text` and `muted` are the heading, body and caption colors. `panel` is the site's next layer up from `paper` (a raised panel color if it has one), or a step toward `ink`. `muted` may be lighter than the site's dimmest text color: 11 px canvas text needs 4.5:1 against `paper`.
* `accent` is the site's link or brand color.
* One color per source, apart in hue and each readable against `paper`. `batch` and `out` are the two stage colors, different from each other.
* `fail` is for refusals and errors only. Never give it to a source.
* Colors are lowercase `#rrggbb`. Only the colors in `meta.keyColors` stay exact in the GIF; the template lists the ones it draws. A scene that draws more must add them, at most 32 in all.
* When `mono` or `caps` change, swap the `<link>` in the page head for the same families. The renderer refuses to draw in a fallback font, so a family that cannot be fetched fails the render.

The default is neon on near-black, the sprawl theme of jamescarr.github.io. A light preset, rendered and checked at the same size and speed:

```js
const THEME = {
  paper: '#f7f5ef', panel: '#ffffff', ink: '#14141a', text: '#2b2b36', muted: '#6a6a78',
  accent: '#0b5fff', batch: '#a86a00', out: '#c4128f', fail: '#d62839',
  sources: ['#0b5fff', '#c4128f', '#0b8a5f'],
  mono: '"JetBrains Mono"', caps: '"Share Tech Mono"',
};
```

## The scene contract

```js
window.scene = {
  meta: { width, height, fps, frames, fonts, keyColors },
  ready,        // promise: fonts loaded, schedule precomputed
  frame(i),     // draws frame i, returns canvas.toDataURL('image/png')
  stats,        // JSON, echoed in the summary line
  problems(),   // strings; non-empty fails the render
};
```

`render_gif.mjs` stops, with the reason, when:

* `meta` is malformed: sizes are not whole pixels, `frames` is not a whole number of at least 1, `fps` is not a whole number of centiseconds of at least 2 (50, 25, 20, 12.5 and 10 work), `fonts` is not a list of CSS font strings, or `keyColors` is not 1 to 32 distinct lowercase `#rrggbb` strings. All of these are reported at once.
* A font in `meta.fonts` did not load: no web font face matches it, or its file could not be fetched. Offline renders would otherwise fall back silently.
* A font in `meta.fonts` was not loaded yet when `ready` resolved: the scene never awaited it.
* The scene drew text (`fillText` or `strokeText`) with a font that had not loaded. That text is in a fallback font, and a static layer drawn once keeps it even if the font is awaited afterwards. Await `document.fonts.load()` for every font inside `ready`, before drawing anything.
* `problems()` returns anything.
* A frame is not the size `meta` says, or has a transparent pixel. Paint an opaque background every frame.

Under automation `navigator.webdriver` is true: that is how a scene knows not to start its live preview loop. `meta.fonts` lists only web fonts, the ones a stylesheet or `@font-face` declares. A system font such as `12px Arial` has no face to load, so listing it fails the render; a scene that uses only system fonts leaves the list empty.

## Rules for a scene

* **A frame is a pure function of `t`.** Randomness is a seeded PRNG (`mulberry32`) used once in `precompute()`. No state carries between frames.
* **Every item's life is shorter than the loop `T`.** Draw it at local time `tau = t0 + mod(t - t0, T)`. That handles items that start before `t=0` and finish after the wrap.
* **State that crosses the wrap needs three copies.** A capped buffer, shedding, or a group that merges batches depends on neighbors. Simulate the loop at offsets -T, 0, +T, keep the middle copy for drawing. If nothing is coupled, put the flush times on the loop boundary and skip this.
* **A cell is owned by one item at a time.** The next batch may land only after the last one has left. The template encodes this as `LEAVE_AT + LEAVE_SPREAD < LAND_GAP` and fails the render if it breaks.
* **Every number on screen is a count of sprites on screen.** Counters, meters and banners are derived from the same state that draws the squares. Never show a rate or total the animation did not earn. Capacities and cadences are animation values, so say so where you ship the figure.
* **Put scene sanity checks in `problems()`.** A batch bigger than its grid, a burst that sheds nothing. A failing check stops the render with the reason.
* **List every web font in `meta.fonts` and every meaningful color in `meta.keyColors`.** Draw with the same font strings you list. System fonts are never listed.

## Look

* 800 by 450 canvas. A page column narrower than 800 px scales the GIF down, so text drawn at 11 px shows smaller. Draw nothing below 11 px, and prefer 12 px when the column is under 700 px.
* Items are 6 by 6 squares on an 8 px pitch. Moving items get a 10 by 10 halo at alpha 0.22 and ghosts 0.05, 0.10 and 0.15 s behind at alpha 0.45, 0.25, 0.12. Resting cells get neither.
* Effects last half a second or less: a stroke flash, a sweep line, an expanding ring. A result banner holds for about 1.2 s so it reads at GIF speed.
* No gradients, `shadowBlur`, scanlines or vignette. They band in 255 colors and bloat the file.
* No more than 3 flashes per second (WCAG 2.3.1). The alt text carries the meaning for anyone who cannot watch it.

## Budget

12 s, 20 fps, 240 frames. The renderer fails over 4,000,000 bytes, after writing the file so it can be inspected; `--max-bytes` sets another limit. The template is 0.69 MB and the group commit scene, which is busy, is 2.7 MB. If a scene is too big, cut ghosts from three to one, then drop to 12.5 fps (`frames: 150`), and never shrink the canvas. GIF stores whole centiseconds, so `fps` must give a multiple of 10 ms: 10, 12.5, 20, 25 or 50.

The palette is shared by all frames: the key colors first and exact, the rest fitted. One index stays free, and every frame after the first stores only the pixels that changed, so a scene where little moves is small.

## Verify

Run after the last edit, not between edits.

1. Render. Exit 0, and read the summary line: frame count, bytes, your `stats`.
2. Dump stills at the beats that matter and look at each:

   ```bash
   node <skill-dir>/scripts/gif_stills.mjs OUT.gif 0,58,74,-1 --dir /tmp/stills
   ```

   It decodes the file that was written, prints its size, frame count, frame time and loop count, and writes `f000.png` style files; a negative number counts from the end. Pick frames from the storyboard, not by guess. When squares overlap, or two items might share a cell, crop and enlarge: `--crop 330,170,96,100 --zoom 6`.
3. Check: labels intact and not overlapping; counts agree (a banner's N equals the batch that just flushed); no two items in one cell; source colors are the exact key colors; the last frame is one step before the first.
4. `grep -o -E '[0-9]+px' SCENE.html | sort -n | head -1` is 11px or more.
5. Open the page that embeds the GIF in a browser: it sits where intended, animates, loops without a jump, and stays inside its column.

## Embed

* One image line under the heading that explains the mechanism, with alt text that narrates the loop in order and describes only what is drawn: `![alt](images/flow.gif)`.
* For visitors who ask their system to reduce motion, serve a still instead. Dump the frame that shows the whole mechanism (step 2 of Verify) and use `<picture>`:

  ```html
  <picture>
    <source srcset="images/flow-still.png" media="(prefers-reduced-motion: reduce)">
    <img src="images/flow.gif" alt="the same narration">
  </picture>
  ```

* Commit the scene and the GIF together.

## Pitfalls

| Symptom | Cause | Fix |
| --- | --- | --- |
| Render fails with "did not load" | The font's stylesheet or file could not be fetched, the `<link>` does not match `THEME`, or a system font was listed | Check the network and that the families in `<link>` are the ones in `THEME`. List only web fonts. Do not weaken the check. |
| Render fails with "loaded late" | `ready` did not await a font listed in `meta.fonts` | `await document.fonts.load(font, text)` for every font in `meta.fonts` before drawing the static layer |
| Render fails with "drew ... before that font loaded" | Text was drawn, usually the static layer, before the font was awaited | Move the drawing after the `await`. Awaiting afterwards does not redraw what is already on the canvas. |
| Render fails with "rejected ... NetworkError" | A font file could not be fetched | Same as "did not load" |
| Seam jump at the loop point | State straddles the wrap | Three copies, or align the cut times with the boundary |
| Item doubled or missing near the wrap | Local time computed as `t + T` | Use `t0 + mod(t - t0, T)` and keep every life under `T` |
| Count in a box exceeds the flushed batch | New batch landed before the old one left | `LAND_GAP` greater than the leave window |
| Muddy source colors | Color not in `meta.keyColors` | Add it, at most 32 |
| Render rejects `fps` | Delay is not whole centiseconds | Use 10, 12.5, 20, 25 or 50 |
| Render rejects a frame | Transparent pixels, or a canvas of another size than `meta` | Paint the background every frame; keep the canvas at `meta.width` by `meta.height` |
| GIF over budget | Too many colors or too much moving at once | Fewer ghosts, then 12.5 fps. Never a smaller canvas. |
| A sprite blinks, or a count is off, for one frame | An event time falls exactly on a frame time and float rounding flips an "at or after" | Nudge the sprite's local time forward by a tiny amount, as `examples/software-factory.html` does |
