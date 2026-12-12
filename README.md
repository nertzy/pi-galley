# pi-galley

[![CI](https://github.com/nertzy/pi-galley/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nertzy/pi-galley/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pi-galley)](https://www.npmjs.com/package/pi-galley)

Set [Pi](https://github.com/earendil-works/pi)'s chat in a readable measure on
wide terminals, with tool output, input, footer, and widgets free to run full
width.

A galley is a long single column of set type. pi-galley keeps the transcript's
prose to a comfortable line length (the measure) while the parts of the screen
that read better wide, such as logs, diffs, and the status footer, keep the
whole terminal.

## Layout examples

Each screenshot uses `/galley 54` so you can compare the same conversation at
one measure. Alignment moves the column, not the text within it.

**Flush left** — `/galley left` with `/galley input column` keeps both the
conversation and the editor against the left edge.

![Conversation and input editor in a narrow column at the left edge](docs/screenshots/left-column.png)

**Flush right** — `/galley right` places the column and editor against the right
edge. Text still reads from left to right.

![Conversation and input editor in a narrow column at the right edge](docs/screenshots/right-column.png)

**Centered** — `/galley center` moves the same column and editor to the middle.

![The same conversation and input editor centered between equal margins](docs/screenshots/center-column.png)

**Full-width input** — `/galley input full` extends the editor to both edges
without moving the centered conversation. Use `/galley input column` to bring
the editor back inside the measure.

![Centered conversation above an input editor spanning the terminal](docs/screenshots/center-full.png)

## Install

```sh
pi install npm:pi-galley
```

Restart Pi, or run `/reload` in existing sessions.

## Settings

| Command                | Effect                                                                    |
| ---------------------- | ------------------------------------------------------------------------- |
| `/galley 100`          | Set the measure in cells (20 or more).                                    |
| `/galley off`          | Turn the galley off; everything runs full width.                          |
| `/galley left`         | Set the galley flush left (ragged right).                                 |
| `/galley right`        | Place the galley against the right edge.                                  |
| `/galley center`       | Center the galley.                                                        |
| `/galley tools full`   | Run tool calls and `!` command output full width.                         |
| `/galley input full`   | Run the input editor full width.                                          |
| `/galley footer full`  | Run the footer full width.                                                |
| `/galley widgets full` | Run extension widgets above and below the editor full width.              |
| `/galley tools column` | Set tool output in the galley. Same for `input`, `footer`, and `widgets`. |
| `/galley`              | Show the current settings.                                                |

Defaults: a 120-cell measure, flush left, with tool output, input, footer, and
widgets full width. Commands save to `pi-galley.json` in Pi's agent directory
(`~/.pi/agent` unless `PI_CODING_AGENT_DIR` points elsewhere).

Environment variables override the saved settings for one launch:

| Variable            | Values                                    |
| ------------------- | ----------------------------------------- |
| `PI_GALLEY_MEASURE` | `0` (off) or a whole number of 20 or more |
| `PI_GALLEY_ALIGN`   | `left`, `center`, or `right`              |
| `PI_GALLEY_TOOLS`   | `full` or `column`                        |
| `PI_GALLEY_INPUT`   | `full` or `column`                        |
| `PI_GALLEY_FOOTER`  | `full` or `column`                        |
| `PI_GALLEY_WIDGETS` | `full` or `column`                        |

## Wide diagrams

Mermaid diagrams wider than the measure break out to the width they need, so
Pi can still draw them. The prose around them stays in the galley.

## For extension authors

Extensions can cooperate with pi-galley without depending on it. The hooks
use global symbols, so they do nothing when pi-galley is not installed.

- Set `component[Symbol.for("pi-galley.full-width")] = true` on a component
  your message or tool renderer returns. pi-galley leaves the transcript block
  that contains it at the full terminal width.
- Call `globalThis[Symbol.for("pi-galley.measure")]?.()` at render time for the
  current measure in cells. It returns `0` when the galley is off, and the
  function is absent when pi-galley is not loaded.
- Set `component[Symbol.for("pi-galley.image-width")]` on a component your
  tool's `renderCall` or `renderResult` returns, to size the images Pi draws
  below that tool's block:
  - `"natural"` draws each image at its own size: one image pixel per terminal
    pixel, from the cell size the terminal reports. Pi places images on whole
    cells, so the image shrinks to fit a whole number of them rather than
    growing. The exception is an image narrower than one cell, which is drawn
    one cell wide. The image shrinks further only to fit its block.
  - A positive number caps the width at that many cells, with Pi's usual
    scaling.

  An image never runs wider than its tool's block. Under `/galley tools column`
  the block sits in the galley, so add the full-width mark to give the images
  the whole terminal. Without the hint, Pi's `terminal.imageWidthCells` setting
  applies.

A chat-style extension can combine the first two: run its block full width, cap
its bubbles at the measure, and put them against the left and right edges.

## Scope and limitations

- Terminals lay text out on a grid of equal-width cells, so pi-galley controls
  line length and placement, not fonts.
- The input setting covers the whole editor slot, including selectors and
  dialogs that replace the editor. Extension widgets above and below the editor
  follow the `widgets` setting.
- pi-galley wraps Pi's interactive components at render time. A Pi release
  that restructures those components can break it until pi-galley catches up.

## Credits

pi-galley began as a fork of Adam Chmara's
[pi-centered](https://github.com/ChmaraX/pi-centered), which contributed the
column rendering and the Mermaid breakout.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
