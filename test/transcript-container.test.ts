import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Component, Container } from "@earendil-works/pi-tui";

const HOOKED = Symbol.for("pi-galley.hooked.v1");
const MATERIALIZE_HOOKED = Symbol.for("pi-galley.materialize-hooked.v1");
const STATE = Symbol.for("pi-galley.state.v1");

class Line implements Component {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  render(_width: number): string[] {
    return [this.text];
  }
  invalidate(): void {}
}

type DeferredRow = { id: number; build: () => Component };

/** Minimal stand-in for Pi-Bolt's virtualized TranscriptContainer. */
class VirtualTranscript extends Container {
  readonly resident: Component[] = [];
  readonly deferred: DeferredRow[] = [];
  completeNowCalls = 0;
  materializeCalls = 0;

  constructor() {
    super();
    Object.defineProperty(this, "children", {
      configurable: true,
      get: () => {
        this.completeNowCalls += 1;
        while (this.deferred.length > 0) {
          const row = this.deferred.shift();
          if (row) this.materialize(row);
        }
        return this.resident;
      },
    });
  }

  get residentChildren(): Iterable<Component> {
    return this.resident;
  }

  addResident(comp: Component): void {
    this.resident.push(comp);
  }

  addDeferred(row: DeferredRow): void {
    this.deferred.push(row);
  }

  materialize(row: DeferredRow): Component {
    this.materializeCalls += 1;
    const idx = this.deferred.indexOf(row);
    if (idx >= 0) this.deferred.splice(idx, 1);
    const comp = row.build();
    this.resident.push(comp);
    return comp;
  }

  override render(width: number): string[] {
    const out: string[] = [];
    for (const child of this.resident) out.push(...child.render(width));
    return out;
  }
}

class FakeTui extends Container {
  requestRenderCount = 0;
  requestRender(_full?: boolean): void {
    this.requestRenderCount += 1;
  }
}

const agentDir = mkdtempSync(join(tmpdir(), "pi-galley-unit-"));
const prevEnv = {
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  PI_GALLEY_MEASURE: process.env.PI_GALLEY_MEASURE,
  PI_GALLEY_ALIGN: process.env.PI_GALLEY_ALIGN,
};
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_GALLEY_MEASURE = "80";
process.env.PI_GALLEY_ALIGN = "center";

const { default: galley } = await import("../extension.ts");

after(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(agentDir, { recursive: true, force: true });
});

async function startSession(tui: FakeTui, above: Container, below: Container) {
  const handlers = new Map<
    string,
    (event: unknown, ctx: unknown) => Promise<void>
  >();
  const pi = {
    on(event: string, fn: (event: unknown, ctx: unknown) => Promise<void>) {
      handlers.set(event, fn);
    },
    registerCommand() {},
  } as unknown as ExtensionAPI;
  galley(pi);

  let currentProbe: Component | undefined;
  const ctx = {
    mode: "tui",
    ui: {
      notify() {},
      setWidget(
        _key: string,
        factory: ((t: FakeTui) => Component) | undefined,
        opts?: { placement?: "aboveEditor" | "belowEditor" },
      ) {
        if (currentProbe) {
          above.removeChild(currentProbe);
          below.removeChild(currentProbe);
          currentProbe = undefined;
        }
        if (!factory) return;
        currentProbe = factory(tui);
        const host = opts?.placement === "belowEditor" ? below : above;
        host.addChild(currentProbe);
      },
    },
  };

  const onStart = handlers.get("session_start");
  assert.ok(onStart, "session_start handler registered");
  await onStart({}, ctx);
  return {
    shutdown: () => handlers.get("session_shutdown")?.({}, ctx),
  };
}

describe("virtualized TranscriptContainer support", () => {
  it("avoids completeNow during startup/render and adopts materialized rows before first render", async () => {
    const tui = new FakeTui();
    const transcript = new VirtualTranscript();
    const above = new Container();
    const below = new Container();
    tui.addChild(transcript);
    tui.addChild(above);
    tui.addChild(below);

    transcript.addResident(new Line("RESIDENT"));
    const deferred: DeferredRow = {
      id: 1,
      build: () => new Line("DEFERRED"),
    };
    transcript.addDeferred(deferred);

    const { shutdown } = await startSession(tui, above, below);
    try {
      assert.equal(
        transcript.completeNowCalls,
        0,
        "startup scans must not read .children",
      );

      const rendered = tui.render(160);
      assert.equal(
        transcript.completeNowCalls,
        0,
        "render traversal must not read .children",
      );
      assert.deepEqual(rendered, [`${" ".repeat(40)}RESIDENT`]);

      // Lazily materialize a deferred row and render it immediately (before transcript.render runs again).
      const child = transcript.materialize(deferred);
      assert.deepEqual(
        child.render(160),
        [`${" ".repeat(40)}DEFERRED`],
        "newly materialized row must be adopted before its first render",
      );
      assert.equal(transcript.completeNowCalls, 0);
    } finally {
      await shutdown();
    }
  });

  it("installs the materialize wrapper on /reload over a previously hooked transcript without double-wrapping", async () => {
    const tui = new FakeTui();
    const transcript = new VirtualTranscript();
    const above = new Container();
    const below = new Container();
    tui.addChild(transcript);
    tui.addChild(above);
    tui.addChild(below);

    // Simulate a transcript already hooked by an older pi-galley load before /reload:
    // HOOKED is set and render delegates to state.impl, while materialize is unwrapped.
    const state = (
      globalThis as Record<
        symbol,
        {
          impl?: {
            render: (
              comp: Component,
              width: number,
              render: (w: number) => readonly string[],
            ) => readonly string[];
          };
        }
      >
    )[STATE];
    const origRender = transcript.render.bind(transcript);
    (transcript as unknown as Record<symbol, unknown>)[HOOKED] = true;
    transcript.render = (width: number) =>
      (state?.impl
        ? state.impl.render(transcript, width, origRender)
        : origRender(width)) as string[];

    const deferred1: DeferredRow = {
      id: 1,
      build: () => new Line("AFTER_RELOAD_1"),
    };
    const deferred2: DeferredRow = {
      id: 2,
      build: () => new Line("AFTER_RELOAD_2"),
    };
    transcript.addDeferred(deferred1);
    transcript.addDeferred(deferred2);

    const first = await startSession(tui, above, below);
    try {
      assert.equal(
        (transcript as unknown as Record<symbol, unknown>)[MATERIALIZE_HOOKED],
        true,
        "materialize wrapper installed despite pre-existing HOOKED marker",
      );
      const wrappedOnce = transcript.materialize;

      const child1 = transcript.materialize(deferred1);
      assert.deepEqual(child1.render(160), [`${" ".repeat(40)}AFTER_RELOAD_1`]);
      assert.equal(transcript.materializeCalls, 1);

      // A second reload must not wrap materialize a second time.
      const second = await startSession(tui, above, below);
      try {
        assert.equal(
          transcript.materialize,
          wrappedOnce,
          "materialize must not be double-wrapped across reloads",
        );
        const child2 = transcript.materialize(deferred2);
        assert.deepEqual(child2.render(160), [
          `${" ".repeat(40)}AFTER_RELOAD_2`,
        ]);
        assert.equal(transcript.materializeCalls, 2);
        assert.equal(transcript.completeNowCalls, 0);
      } finally {
        await second.shutdown();
      }
    } finally {
      await first.shutdown();
    }
  });
});
