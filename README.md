# animated-flow-gif

Looping flow GIFs for posts, READMEs and docs: colored items stream in, fill a batch or queue, get processed and ship out, with live counters. You write one HTML page that draws a canvas as a function of time. A dependency-free Node script runs it in headless Chrome and writes the GIF, with a shared palette, frame differencing and checks that stop a bad render before it ships. It is packaged as the Agent Skill `animated-flow-gif`, so a coding agent can build one to match your site, render it and look at the result on its own.

![A checklist of bullets on the left, hollow while they wait and solid when ready. Three worktrees each carry one bullet through five stations: PLAN, where hollow todo steps appear; BUILD, where the steps turn solid; CHECKS, which only one worktree is in at a time because a single lock moves between them; REVIEW, where two findings are ringed; and CI. When CI is green the steps squash into one square that joins main, and a tick travels back along a rail to make a waiting bullet ready. Once per loop CI goes red for a fix round, one worktree waits for the lock, and one bullet turns red in PLAN and parks as blocked](docs/software-factory.gif)

That is [`examples/software-factory.html`](skills/animated-flow-gif/examples/software-factory.html), a 12 second loop of a software factory: a committed checklist worked by three agents in parallel, each in its own git worktree, the way [my plan loop](https://james-carr.org/posts/2026-10-24-my-plan-loop-spinning-up-agents-to-run-a-checklist/) runs. It is 0.43 MB.

## Demos

The skill ships four finished scenes, one per kind of mechanism. An agent reads the one closest to what you ask for. All four are 12 second loops at 800 by 450.

| Scene | Mechanism | GIF |
| --- | --- | --- |
| [`software-factory.html`](skills/animated-flow-gif/examples/software-factory.html) | A worker pool with one shared lock, a gate with a retry, and a return path that releases the next item | 0.43 MB |
| [`group-commit-flow.html`](skills/animated-flow-gif/examples/group-commit-flow.html) | Batching into one commit, replies on a return rail, load shedding | 2.7 MB |
| [`parcel-sort.html`](skills/animated-flow-gif/examples/parcel-sort.html) | Routing by key, then batches released by size | 0.67 MB |
| [`kitchen-pass.html`](skills/animated-flow-gif/examples/kitchen-pass.html) | Scatter and gather: a split, work of different lengths, a join that waits | 0.34 MB |

### Databases: group commit

![Hooks from six providers fill four batcher partitions, hop into the writer's open group, slide into the write-ahead log as one group, take one fsync and ship out through four sinks while each provider gets its 201 back along a rail; midway a burst sheds some hooks with a 503](docs/group-commit-flow.gif)

The group commit in [Ankusa](https://github.com/jamescarr/ankusa): one fsync answers every caller in the group.

### Logistics: a parcel hub

![Parcels in three colors arrive in mixed order on one belt. A sorter sends each to the dock of its color, where it takes a cell in a truck of twenty. A full truck flashes and leaves along the road as one load, and the dock starts filling again. Now and then a gray parcel turns red at the scanner and drops into an exceptions bin](docs/parcel-sort.gif)

A parcel's color is its destination zone, so a mixed stream turns into three single-color loads.

### Restaurants: a kitchen pass

![Orders arrive as small groups of squares from dine-in, pickup and delivery. At the fire point each order splits: its dishes fly to free slots at the grill, the fryer and the cold station and cook there for different times. On the pass each open order has a ticket with a hollow place for every dish. Dishes from the fast stations arrive first and wait; when the last one arrives the ticket flashes and the whole order leaves together](docs/kitchen-pass.gif)

Fast dishes wait at the pass for the slow one, and the order leaves as one.

### The starter

![Items from three sources fill a batch box that flushes every three seconds into a pipe](docs/template.gif)

This is what the skill copies. One `THEME` block in it holds every color and font, so matching your site is a matter of editing it. [`SKILL.md`](skills/animated-flow-gif/SKILL.md) has a light preset.

## Install

### Any agent (npx skills)

```sh
# into the current project; prompts for which agents to install for
npx skills add jamescarr/animated-flow-gif

# globally, for one agent
npx skills add jamescarr/animated-flow-gif -g -a claude-code -y
```

`-a` also takes `codex`, `cursor`, `opencode`, `gemini-cli`, `github-copilot`, and so on, and installs into that agent's skills directory (`~/.claude/skills/`, `~/.agents/skills/`, `~/.cursor/skills/`, ...).

### Claude Code plugin

```sh
claude plugin marketplace add jamescarr/animated-flow-gif
claude plugin install animated-flow-gif@jamescarr-animated-flow-gif
```

The skill is then `/animated-flow-gif:animated-flow-gif`.

### omp

```sh
git clone https://github.com/jamescarr/animated-flow-gif ~/src/animated-flow-gif
ln -s ~/src/animated-flow-gif/skills/animated-flow-gif ~/.omp/agent/skills/animated-flow-gif
```

For one project only, `npx skills add jamescarr/animated-flow-gif` puts it in `.agents/skills/`, which omp loads.

### Manual

Clone as above, then symlink or `cp -r` `skills/animated-flow-gif` into `~/.claude/skills/`, `~/.agents/skills/` (Codex and other `.agents` based agents), or a project's `.claude/skills/` or `.agents/skills/`.

## Requirements

- Node >= 22. Nothing to install: the scripts have no dependencies.
- Chrome, Chromium, Brave or Edge. `CHROME` overrides the lookup.
- Network access to Google Fonts for the bundled scenes. The renderer refuses to draw in a fallback font, so a scene whose fonts cannot be fetched fails instead of shipping the wrong look.

## Use

Ask your agent for an animated figure of a mechanism ("show group commit as a looping GIF under this heading"). It follows `SKILL.md`: finds the beat, matches your site's colors and fonts, writes the scene, renders it and checks stills of the frames that matter.

By hand:

```sh
# copy the starter, edit THEME and the mechanism, then render
cp skills/animated-flow-gif/assets/template.html my-scene.html
node skills/animated-flow-gif/scripts/render_gif.mjs my-scene.html my-scene.gif

# look at what was written: first, one in the middle, last; --crop and --zoom for detail
node skills/animated-flow-gif/scripts/gif_stills.mjs my-scene.gif 0,120,-1 --dir stills
node skills/animated-flow-gif/scripts/gif_stills.mjs my-scene.gif 120 --dir stills --crop 330,170,96,100 --zoom 6
```

`render_gif.mjs` prints `my-scene.gif: 240 frames at 20 fps, 800x450, N bytes, stats {...}` and exits 1, with the reason, if:

- `meta` is malformed, a listed font did not load, was not awaited, or the scene drew text before it loaded, or the scene's own `problems()` reports something;
- a frame is the wrong size or has transparent pixels;
- the file is over `--max-bytes` (default 4,000,000), which it writes anyway so you can look.

All frames share one 255 color palette that starts with the scene's `meta.keyColors`, exactly, and keeps one index free so each frame after the first stores only the pixels that changed. A scene is any page that sets `window.scene`; the contract is in [`SKILL.md`](skills/animated-flow-gif/SKILL.md) and the starter.

## Develop

```sh
node --test
```

The codec and command line tests need nothing. The render tests drive Chrome over small offline scenes and skip without one; the ones that render the starter and every example need the network (`FLOW_GIF_OFFLINE=1` skips them). CI validates the skill with the Agent Skills reference validator:

```sh
uvx --from skills-ref==0.1.1 agentskills validate skills/animated-flow-gif
```

```
.claude-plugin/        plugin and marketplace manifests
docs/                  the GIFs above, outside the skill folder so `npx skills add` does not copy them into every agent
                       (a Claude Code plugin install caches the whole repository, GIFs included)
skills/animated-flow-gif/
  SKILL.md             the skill
  assets/template.html starter scene with the THEME block
  examples/            four finished scenes: software factory, group commit, parcel hub, kitchen pass
  scripts/             render_gif.mjs, gif_stills.mjs and the GIF and PNG codec
tests/
```

## License

MIT
