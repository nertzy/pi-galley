import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  AssistantMessageComponent,
  BashExecutionComponent,
  CustomEditor,
  FooterComponent,
  getAgentDir,
  ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Container,
  getCellDimensions,
  getPngDimensions,
  type ImageDimensions,
  Markdown,
  type MarkdownOptions,
  Marked,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";

// Sets Pi's transcript in a galley: a column of at most `measure` cells, flush left,
// flush right, or centered. Mermaid diagrams wider than the measure "break out" to the width they need
// (capped at the terminal) so Pi can still render them; surrounding text stays in the
// galley. Tool output, the input editor, the footer, and extension widgets each run full
// width or sit in the galley. A tool's renderer can hint how wide the tool's images are drawn.
//
//   /galley 120        set the measure (saved)
//   /galley off        full width (saved)
//   /galley left       flush left (saved)
//   /galley right      flush right (saved)
//   /galley center     centered (saved)
//   /galley tools|input|footer|widgets full|column   that region full width or in the galley (saved)
//   /galley            show current
//
// Each setting: env var > saved value (<agent dir>/pi-galley.json) > default.
//   measure  PI_GALLEY_MEASURE  default 120
//   align    PI_GALLEY_ALIGN    default left
//   tools    PI_GALLEY_TOOLS    default full
//   input    PI_GALLEY_INPUT    default full
//   footer   PI_GALLEY_FOOTER   default full
//   widgets  PI_GALLEY_WIDGETS  default full

const DEFAULT_MEASURE = 120;
const MIN_WIDTH = 20;
const CONFIG = join(getAgentDir(), "pi-galley.json");

/** 0 means off. Returns undefined for anything that is not 0 or an integer >= MIN_WIDTH. */
function parseMeasure(value: unknown): number | undefined {
  const n =
    value === "off"
      ? 0
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : value;
  return typeof n === "number" &&
    Number.isInteger(n) &&
    (n === 0 || n >= MIN_WIDTH)
    ? n
    : undefined;
}

type Align = "center" | "left" | "right";

function parseAlign(value: unknown): Align | undefined {
  return value === "center" || value === "left" || value === "right"
    ? value
    : undefined;
}

/** Where a region of the screen sits: at the terminal width, or in the galley. */
type Placement = "column" | "full";

function parsePlacement(value: unknown): Placement | undefined {
  return value === "column" || value === "full" ? value : undefined;
}

/** Regions that can run full width: tool calls and `!` output, the input editor, the footer, extension widgets. */
const REGIONS = ["tools", "input", "footer", "widgets"] as const;
type Region = (typeof REGIONS)[number];

type Config = { measure: number; align: Align } & Record<Region, Placement>;

const placement = (region: string) => ({
  env: `PI_GALLEY_${region.toUpperCase()}`,
  parse: parsePlacement,
  hint: "column or full",
});

const SETTINGS: {
  [K in keyof Config]: {
    env: string;
    parse: (value: unknown) => Config[K] | undefined;
    hint: string;
  };
} = {
  measure: {
    env: "PI_GALLEY_MEASURE",
    parse: parseMeasure,
    hint: `0 or a whole number >= ${MIN_WIDTH}`,
  },
  align: {
    env: "PI_GALLEY_ALIGN",
    parse: parseAlign,
    hint: "left, center, or right",
  },
  tools: placement("tools"),
  input: placement("input"),
  footer: placement("footer"),
  widgets: placement("widgets"),
};

const DEFAULTS: Config = {
  measure: DEFAULT_MEASURE,
  align: "left",
  tools: "full",
  input: "full",
  footer: "full",
  widgets: "full",
};
const config: Config = { ...DEFAULTS };

const REGION_NAMES: Record<Region, string> = {
  tools: "tool output",
  input: "input",
  footer: "footer",
  widgets: "widgets",
};

const label = () =>
  [
    config.measure ? `Measure: ${config.measure}` : "Measure: off",
    config.align === "center" ? "centered" : `flush ${config.align}`,
    ...REGIONS.map(
      (region) =>
        `${REGION_NAMES[region]} ${config[region] === "full" ? "full width" : "in galley"}`,
    ),
  ].join(", ");

function loadSaved(): Record<string, unknown> {
  try {
    const saved = JSON.parse(readFileSync(CONFIG, "utf8"));
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

/** Env var > saved value > default. Records the env value, or a warning when it is invalid. */
function resolve<K extends keyof Config>(
  key: K,
  saved: Record<string, unknown>,
  env: Partial<Config>,
  warnings: string[],
) {
  const { env: name, parse, hint } = SETTINGS[key];
  const raw = process.env[name];
  const fromEnv = raw === undefined ? undefined : parse(raw.trim());
  if (fromEnv !== undefined) env[key] = fromEnv;
  else if (raw !== undefined)
    warnings.push(`${name}="${raw}" ignored: use ${hint}`);
  config[key] = fromEnv ?? parse(saved[key]) ?? DEFAULTS[key];
}

/** Parse `/galley` arguments into the settings they change. */
function parseCommand(value: string): Partial<Config> | undefined {
  const measure = parseMeasure(value);
  if (measure !== undefined) return { measure };
  const align = parseAlign(value);
  if (align) return { align };
  const [name, arg, ...rest] = value.split(/\s+/);
  const region = REGIONS.find((candidate) => candidate === name);
  const where = region && !rest.length ? parsePlacement(arg) : undefined;
  return region && where ? { [region]: where } : undefined;
}

// ---------- Hooks (installed once per component, survive /reload) ----------
//
// Each Pi component gets thin trampolines that call whatever `state.impl` currently is.
// Every extension load installs its own impl, and session_shutdown removes it, so
// editing or removing this file takes effect on /reload.

type Render = Component["render"];
type Lines = ReturnType<Render>;
type HandleMouse = (event: TuiMouseEvent) => TuiMouseEventResult | undefined;
interface Impl {
  render(comp: Hooked, width: number, render: Render): Lines;
  handleMouse(
    comp: Hooked,
    event: TuiMouseEvent,
    handleMouse: HandleMouse,
  ): TuiMouseEventResult | undefined;
  adopt(parent: Hooked, child: Hooked): void;
}

const STATE: unique symbol = Symbol.for("pi-galley.state.v1");
const HOOKED: unique symbol = Symbol.for("pi-galley.hooked.v1");
const MATERIALIZE_HOOKED: unique symbol = Symbol.for(
  "pi-galley.materialize-hooked.v1",
);
const PARTS: unique symbol = Symbol.for("pi-galley.parts.v1");
/** Set on the editor, footer, and widget containers; children inherit it as REGION. */
const REGION_ROOT: unique symbol = Symbol.for("pi-galley.region-root.v1");
const REGION: unique symbol = Symbol.for("pi-galley.region.v1");

// Public contract for other extensions (see README, "For extension authors").
/** Set to true on a rendered component to keep its transcript block full width. */
const FULL_WIDTH: unique symbol = Symbol.for("pi-galley.full-width");
/** A function on globalThis returning the measure in cells, or 0 when the galley is off. */
const MEASURE: unique symbol = Symbol.for("pi-galley.measure");
/** Set to "natural" or a positive cell count on a tool's rendered component to size its images. */
const IMAGE_WIDTH: unique symbol = Symbol.for("pi-galley.image-width");

/** A Pi component plus the bookkeeping this extension attaches to it. */
interface Hooked extends Component {
  children?: Hooked[];
  /** Virtualized transcript container (e.g. Pi-Bolt's TranscriptContainer): resident children without forcing deferred rows to materialize. */
  residentChildren?: Iterable<Hooked>;
  materialize?: (row: unknown) => Hooked;
  child?: Hooked;
  [HOOKED]?: true;
  [MATERIALIZE_HOOKED]?: true;
  [PARTS]?: { key: string; parts: Part[] | null };
  [REGION_ROOT]?: Region;
  [REGION]?: Region;
  [FULL_WIDTH]?: boolean;
  [IMAGE_WIDTH]?: unknown;
}

const published = globalThis as { [MEASURE]?: () => number };

const shared = globalThis as { [STATE]?: { impl?: Impl; tui?: TUI } };
shared[STATE] ??= {};
const state = shared[STATE];

function hook(comp: Hooked) {
  if (!comp || typeof comp.render !== "function") return;
  if (!comp[HOOKED]) {
    comp[HOOKED] = true;
    const render: Render = comp.render.bind(comp);
    comp.render = (width: number) =>
      state.impl ? state.impl.render(comp, width, render) : render(width);
    if (typeof comp.handleMouse === "function") {
      const handleMouse: HandleMouse = comp.handleMouse.bind(comp);
      comp.handleMouse = (event: TuiMouseEvent) =>
        state.impl
          ? state.impl.handleMouse(comp, event, handleMouse)
          : handleMouse(event);
    }
    if (typeof comp.invalidate === "function") {
      const invalidate = comp.invalidate.bind(comp);
      comp.invalidate = () => {
        delete comp[PARTS]; // theme or mermaid-mode change: rebuild split parts
        invalidate();
      };
    }
  }
  if (!comp[MATERIALIZE_HOOKED] && typeof comp.materialize === "function") {
    comp[MATERIALIZE_HOOKED] = true;
    const materialize = comp.materialize.bind(comp);
    comp.materialize = (row: unknown) => {
      const child = materialize(row);
      if (child) state.impl?.adopt?.(comp, child);
      return child;
    };
  }
}

// ---------- Column geometry ----------

/** Column for content that needs `need` cells (0 = normal text). */
function column(width: number, need = 0): { w: number; pad: number } {
  const { measure, align } = config;
  if (!measure || width <= measure) return { w: width, pad: 0 };
  const w = Math.min(width, Math.max(measure, need));
  if (align === "right") return { w, pad: width - w };
  const left = align === "left" ? 0 : Math.floor((width - measure) / 2);
  // Wide blocks keep the column's left edge when they fit, else shift left.
  return { w, pad: Math.min(left, width - w) };
}

/** Prompt-zone markers (OSC 133) that Pi puts at the start of a line. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: OSC 133 markers are escape sequences.
const OSC_PREFIX = /^(?:\x1b\]133;[A-Z]\x07)*/;

function indent(lines: Lines, pad: number): Lines {
  if (!pad) return lines;
  const spaces = " ".repeat(pad);
  return lines.map((line) => {
    const osc = OSC_PREFIX.exec(line)?.[0] ?? ""; // prompt-zone markers stay at column 0
    return osc + spaces + line.slice(osc.length);
  });
}

// ---------- Mermaid breakout ----------

/** Same test Pi uses (components/mermaid.js). */
function isMermaid(token: {
  type: string;
  lang?: string;
}): token is { type: "code"; lang: string; text: string; raw: string } {
  return (
    token.type === "code" &&
    token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() === "mermaid"
  );
}

/** Markdown's private fields, read to rebuild a block in parts with the same settings. */
interface MarkdownFields {
  text: unknown;
  paddingX?: number;
  paddingY?: number;
  theme: ConstructorParameters<typeof Markdown>[3];
  defaultTextStyle?: ConstructorParameters<typeof Markdown>[4];
  options?: MarkdownOptions;
}

const fieldsOf = (md: Markdown) => md as unknown as MarkdownFields;

type Transform = NonNullable<MarkdownOptions["transform"]>;

/** Ask Pi's own transform pipeline to draw a Mermaid block at `width`; null when Pi leaves it as source. */
function drawMermaid(
  transform: Transform,
  raw: string,
  width: number,
): string | null {
  try {
    const out = transform(raw, width);
    return typeof out === "string" && !out.startsWith(raw.trimEnd())
      ? out
      : null;
  } catch {
    return null;
  }
}

/**
 * Width in cells that Pi needs to draw `raw`, up to `maxWidth`; 0 when Pi will not draw it.
 * Measured through Pi's own transform pipeline so compiled builds (without node_modules on
 * disk) and renderer package renames work without resolving Pi's dependencies.
 */
function diagramWidth(
  md: MarkdownFields,
  transform: Transform,
  raw: string,
  maxWidth: number,
): number {
  const out = drawMermaid(transform, raw, maxWidth);
  if (!out) return 0;
  // Render without transform or padding; Markdown pads each row with ASCII spaces to maxWidth.
  const lines = new Markdown(out, 0, 0, md.theme, undefined, {
    ...md.options,
    transform: undefined,
  }).render(maxWidth);
  let width = 0;
  for (const line of lines) {
    const w = visibleWidth(line.replace(/ +$/, ""));
    if (w > width) width = w;
  }
  if (!width || width >= maxWidth) return width;
  // If Pi's renderer counts a grapheme wider than pi-tui's visibleWidth, find the least width Pi accepts.
  if (drawMermaid(transform, raw, width)) return width;
  let lo = width + 1;
  let hi = maxWidth;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (drawMermaid(transform, raw, mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

type Part = { md: Markdown; need: number }; // need 0 = column width

const lexer = new Marked();

/** Split a Markdown block into text parts and wide-diagram parts; null = render normally. */
function buildParts(md: MarkdownFields, width: number): Part[] | null {
  const text = md.text;
  const { measure } = config;
  const transform = md.options?.transform;
  if (
    !measure ||
    width <= measure ||
    md.paddingY !== 0 ||
    typeof text !== "string" ||
    typeof transform !== "function"
  )
    return null;
  const padX = md.paddingX ?? 0;
  const maxWidth = width - padX * 2;
  if (maxWidth <= 0) return null;
  const pieces: { src: string; need: number }[] = [];
  let cursor = 0;
  // Top-level tokens only, like Pi: diagrams nested in lists, quotes or longer fences stay put.
  for (const token of lexer.lexer(text)) {
    if (!isMermaid(token)) continue;
    const art = diagramWidth(md, transform, token.raw, maxWidth);
    const need = art + padX * 2;
    if (!art || need <= measure) continue;
    const at = text.indexOf(token.raw, cursor);
    if (at < 0) return null;
    pieces.push(
      { src: text.slice(cursor, at), need: 0 },
      { src: token.raw, need },
    );
    cursor = at + token.raw.length;
  }
  if (!pieces.length) return null;
  pieces.push({ src: text.slice(cursor), need: 0 });
  return pieces
    .map((piece) => ({ ...piece, src: piece.src.replace(/^\n+|\n+$/g, "") }))
    .filter((piece) => piece.src.trim())
    .map((piece) => ({
      md: new Markdown(
        piece.src,
        padX,
        0,
        md.theme,
        md.defaultTextStyle,
        md.options,
      ),
      need: piece.need,
    }));
}

function renderSplit(comp: Hooked & Markdown, width: number): string[] | null {
  const md = fieldsOf(comp);
  const key = `${config.measure}\0${width}\0${md.text}`;
  if (comp[PARTS]?.key !== key)
    comp[PARTS] = { key, parts: buildParts(md, width) };
  const parts = comp[PARTS]?.parts;
  if (!parts) return null;
  const lines: string[] = [];
  for (const part of parts) {
    const { w, pad } = column(width, part.need);
    if (lines.at(-1)?.trim()) lines.push("");
    lines.push(...indent(part.md.render(w), pad));
  }
  return lines;
}

// ---------- Impl ----------

/** Containers we descend into; everything else is set in the galley as one block. */
function isWalked(comp: Hooked): boolean {
  return (
    Object.getPrototypeOf(comp) === Container.prototype ||
    (comp.residentChildren !== undefined && comp instanceof Container) ||
    comp instanceof AssistantMessageComponent
  );
}

/** Direct children of a walked container; avoids triggering TranscriptContainer's completeNow(). */
const walkedChildren = (comp: Hooked): Iterable<Hooked> =>
  comp.residentChildren ?? comp.children ?? [];

function hasChild(root: Hooked, test: (child: Hooked) => boolean): boolean {
  for (const child of walkedChildren(root)) if (test(child)) return true;
  return false;
}

/** The region a component belongs to, if it can run full width. */
function regionOf(comp: Hooked): Region | undefined {
  if (
    comp instanceof ToolExecutionComponent ||
    comp instanceof BashExecutionComponent
  )
    return "tools";
  return comp[REGION];
}

/**
 * How deep to look for a mark. A tool renderer's output sits four levels down: tool
 * component, render container, MouseRegion, then the renderer's root.
 */
const MARK_DEPTH = 6;

/** Containers hold `children`; single-child wrappers such as MouseRegion hold a private `child`. */
const innerOf = (comp: Hooked): Iterable<Hooked> =>
  comp.child ? [comp.child] : walkedChildren(comp);

/** The first mark `read` finds on a component or, depth first, on those it holds. */
function findMark<T>(
  comp: Hooked,
  read: (comp: Hooked) => T | undefined,
  depth = MARK_DEPTH,
): T | undefined {
  const mark = read(comp);
  if (mark !== undefined || depth <= 0) return mark;
  for (const inner of innerOf(comp)) {
    const found = findMark(inner, read, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

const isMarkedFullWidth = (comp: Hooked): boolean =>
  findMark(comp, (inner) => inner[FULL_WIDTH] === true || undefined) === true;

function isFullWidth(comp: Hooked): boolean {
  const region = regionOf(comp);
  return (
    (region !== undefined && config[region] === "full") ||
    isMarkedFullWidth(comp)
  );
}

// ---------- Tool image width ----------

type ImageWidth = "natural" | number;

/** A component's IMAGE_WIDTH mark; anything but "natural" or a positive number is no hint. */
function imageWidthOf(comp: Hooked): ImageWidth | undefined {
  const hint = comp[IMAGE_WIDTH];
  return hint === "natural" || (typeof hint === "number" && hint > 0)
    ? hint
    : undefined;
}

/** The limits Pi's Image scales to fit. Pi sets the width and leaves the height to a default. */
type ImageSize = { maxWidthCells?: number; maxHeightCells?: number };

/** Private fields of Pi's Image, and of the tool block that draws its images, read to size each one. */
interface ImageFields {
  dimensions?: ImageDimensions;
  /** The PNG Pi converted the image to for a Kitty terminal, base64, once it has drawn it. */
  pngData?: string;
  options?: ImageSize;
  invalidate(): void;
}
interface ToolFields {
  imageComponents?: ImageFields[];
}

/** The limits Pi gave each image that now follows a hint, put back when the hint goes. */
const piSizes = new WeakMap<ImageFields, ImageSize>();

/**
 * One image pixel per terminal pixel, rounded down to whole cells so the image shrinks
 * rather than grows. Only an image narrower than one cell grows, to the one cell that is
 * the least Pi draws. The height limit rises to fit: Pi's default would shrink a tall
 * image into a box as high as it is wide.
 */
function naturalSize({ widthPx, heightPx }: ImageDimensions): ImageSize {
  const cell = getCellDimensions();
  return {
    maxWidthCells: Math.max(1, Math.floor(widthPx / cell.widthPx)),
    maxHeightCells: Math.max(1, Math.ceil(heightPx / cell.heightPx)),
  };
}

/** A PNG's size is in its first 24 bytes, 32 characters of base64: enough to read, cheap to decode. */
const PNG_HEADER = 32;

/**
 * The pixel size Pi draws an image at. Converting an image to PNG applies its EXIF
 * rotation, so a photo stored on its side is drawn with width and height swapped.
 */
const drawnSize = ({ dimensions, pngData }: ImageFields) =>
  (pngData && getPngDimensions(pngData.slice(0, PNG_HEADER))) || dimensions;

/**
 * Size a tool's images as its renderer hints, and say whether any size changed. Each
 * image is sized on its own: the one width Pi keeps per tool would scale a small image
 * up to match a wide one. Pi's Image then stops two cells short of the width its block
 * renders at, as it always does.
 */
function sizeImages(comp: Hooked): boolean {
  const images = (comp as ToolFields).imageComponents;
  if (!Array.isArray(images) || !images.length) return false;
  const hint = findMark(comp, imageWidthOf);
  let changed = false;
  for (const image of images) {
    const dimensions = drawnSize(image);
    const { options } = image;
    const saved = piSizes.get(image);
    if (!dimensions || !options || (hint === undefined && !saved)) continue;
    const { maxWidthCells, maxHeightCells } = options;
    const pi = saved ?? { maxWidthCells, maxHeightCells };
    const size =
      hint === undefined
        ? pi
        : hint === "natural"
          ? naturalSize(dimensions)
          : { ...pi, maxWidthCells: hint };
    if (hint === undefined) piSizes.delete(image);
    else piSizes.set(image, pi);
    if (
      size.maxWidthCells === maxWidthCells &&
      size.maxHeightCells === maxHeightCells
    )
      continue;
    options.maxWidthCells = size.maxWidthCells;
    options.maxHeightCells = size.maxHeightCells;
    image.invalidate(); // drop the lines cached for the old size
    changed = true;
  }
  return changed;
}

/**
 * Render a tool block with its images sized. Pi converts an image as it draws it, so
 * the size an image is drawn at can first show during the render: size again, and
 * render again when that resized an image.
 */
function renderSized(comp: Hooked, render: () => Lines): Lines {
  sizeImages(comp);
  const lines = render();
  return sizeImages(comp) ? render() : lines;
}

/** Pi's renderers expose the focused component; the TUI interface does not declare it. */
type Focusing = TUI & { getFocusedComponent?(): Component | null };

/**
 * Tag the containers that hold the input editor, the footer, and extension widgets.
 * Pi swaps their children (selectors and dialogs replace the editor, extensions
 * replace the footer and widgets), so the region travels from the container to
 * whatever child it holds at render time.
 */
function tagRegions(tui: TUI | undefined, widgets: Hooked[]) {
  const roots: Hooked[] = tui?.children ?? [];
  const holding = (test: (child: Component) => boolean) =>
    roots.find((root) => hasChild(root, test));
  const focused = (tui as Focusing | undefined)?.getFocusedComponent?.();
  const editor = holding(
    (child) => child instanceof CustomEditor || child === focused,
  );
  const footer =
    holding((child) => child instanceof FooterComponent) ?? roots.at(-1);
  if (editor) editor[REGION_ROOT] = "input";
  if (footer && footer !== editor) footer[REGION_ROOT] = "footer";
  for (const container of widgets) {
    if (container !== editor && container !== footer) {
      container[REGION_ROOT] = "widgets";
    }
  }
}

const impl: Impl = {
  adopt(parent, child) {
    hook(child);
    child[REGION] = parent[REGION_ROOT] ?? parent[REGION];
  },
  render(comp, width, render) {
    if (isWalked(comp)) {
      for (const child of walkedChildren(comp)) this.adopt(comp, child);
      return render(width);
    }
    if (comp instanceof Markdown && !isFullWidth(comp)) {
      const lines = renderSplit(comp, width);
      if (lines) return lines;
    }
    const sized =
      comp instanceof ToolExecutionComponent
        ? (w: number) => renderSized(comp, () => render(w))
        : render;
    if (isFullWidth(comp)) return sized(width);
    const { w, pad } = column(width);
    return indent(sized(w), pad);
  },
  handleMouse(comp, event, handleMouse) {
    if (isWalked(comp) || isFullWidth(comp)) return handleMouse(event);
    const { w, pad } = column(event.width);
    if (event.x < pad || event.x >= pad + w) return undefined;
    return handleMouse({ ...event, x: event.x - pad, width: w });
  },
};

const measure = () => config.measure;

// ---------- Extension ----------

export default function (pi: ExtensionAPI) {
  const saved = loadSaved();
  const env: Partial<Config> = {};
  const badEnv: string[] = [];
  for (const key of Object.keys(SETTINGS) as (keyof Config)[])
    resolve(key, saved, env, badEnv);

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    for (const warning of badEnv) ctx.ui.notify(warning, "warning");
    // Borrow the TUI and locate both widget containers via a throwaway widget
    // (its factory runs synchronously), then remove it.
    const probe: Hooked = { render: () => [], invalidate() {} };
    const widgets: Hooked[] = [];
    for (const placement of ["aboveEditor", "belowEditor"] as const) {
      ctx.ui.setWidget(
        "__pi-galley",
        (tui) => {
          state.tui = tui as TUI;
          return probe;
        },
        { placement },
      );
      const roots: Hooked[] = state.tui?.children ?? [];
      const container = roots.find((root) =>
        hasChild(root, (child) => child === probe),
      );
      if (container) widgets.push(container);
    }
    ctx.ui.setWidget("__pi-galley", undefined);
    tagRegions(state.tui, widgets);
    state.impl = impl;
    published[MEASURE] = measure;
    for (const child of state.tui?.children ?? []) hook(child);
    state.tui?.requestRender(true);
  });

  pi.on("session_shutdown", async () => {
    if (state.impl !== impl) return; // a newer load already took over
    state.impl = undefined;
    if (published[MEASURE] === measure) delete published[MEASURE];
    try {
      state.tui?.requestRender(true);
    } catch {}
  });

  const regionList = REGIONS.join("|");
  const usage = `Usage: /galley <whole number >= ${MIN_WIDTH}> | off | left | center | right | ${regionList} full|column`;

  pi.registerCommand("galley", {
    description: `Set the measure, alignment, or which regions run full width: /galley <n >= ${MIN_WIDTH}> | off | left | center | right | ${regionList} full|column (saved). No arg shows current.`,
    handler: async (arg, ctx) => {
      const value = (arg ?? "").trim();
      if (!value) {
        ctx.ui.notify(label(), "info");
        return;
      }
      const change = parseCommand(value);
      if (!change) {
        ctx.ui.notify(usage, "error");
        return;
      }
      let saved = true;
      try {
        writeFileSync(
          CONFIG,
          `${JSON.stringify({ ...loadSaved(), ...change }, null, 2)}\n`,
        );
      } catch (error) {
        saved = false;
        ctx.ui.notify(
          `Could not save ${CONFIG}: ${(error as Error).message}`,
          "error",
        );
      }
      Object.assign(config, change);
      state.tui?.requestRender(true);
      const overridden = (Object.keys(change) as (keyof Config)[])
        .filter((key) => env[key] !== undefined)
        .map((key) => `${SETTINGS[key].env}=${env[key]}`);
      const note = !saved
        ? " (this session only)"
        : overridden.length
          ? ` (saved; ${overridden.join(", ")} still wins on next launch)`
          : " (saved)";
      ctx.ui.notify(label() + note, "info");
    },
  });
}
