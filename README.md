# animated-flow-gif

Looping flow GIFs for posts, READMEs and docs: colored items stream in, fill a batch or queue, get processed and ship out, with live counters. You write one HTML page that draws a canvas as a function of time. A dependency-free Node script runs it in headless Chrome and writes the GIF, with a shared palette, frame differencing and checks that stop a bad render before it ships. It is packaged as the Agent Skill `animated-flow-gif`, so a coding agent can build one to match your site, render it and look at the result on its own.

![Hooks from six providers fill four batcher partitions, hop into the writer's open group, slide into the write-ahead log as one group, take one fsync and ship out through four sinks while each provider gets its 201 back along a rail; midway a burst sheds some hooks with a 503](docs/group-commit-flow.gif)

That is [`examples/group-commit-flow.html`](skills/animated-flow-gif/examples/group-commit-flow.html), a 12 second loop of the group commit in [Ankusa](https://github.com/jamescarr/ankusa), 2.7 MB. The starter the skill copies is much smaller:

![Items from three sources fill a batch box that flushes every three seconds into a pipe](docs/template.gif)

One `THEME` block in the starter holds every color and font, so matching your site is a matter of editing it. [`SKILL.md`](skills/animated-flow-gif/SKILL.md) has a light preset.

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

The codec and command line tests need nothing. The render tests drive Chrome over small offline scenes and skip without one; the two that render the bundled scenes need the network (`FLOW_GIF_OFFLINE=1` skips them). CI validates the skill with the Agent Skills reference validator:

```sh
uvx --from skills-ref==0.1.1 agentskills validate skills/animated-flow-gif
```

```
.claude-plugin/        plugin and marketplace manifests
docs/                  the GIFs above, kept out of the skill so they do not install into every agent
skills/animated-flow-gif/
  SKILL.md             the skill
  assets/template.html starter scene with the THEME block
  examples/            the group commit scene
  scripts/             render_gif.mjs, gif_stills.mjs and the GIF and PNG codec
tests/
```

## License

MIT
