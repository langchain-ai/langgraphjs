import { describe, it, expect, beforeAll } from "vitest";
import { MemorySaver } from "@langchain/langgraph-checkpoint";
import {
  Annotation,
  Command,
  END,
  GraphDrained,
  LangGraphRunnableConfig,
  RunControl,
  START,
  StateGraph,
  interrupt,
} from "../web.js";
import { task, entrypoint } from "../func/index.js";
import { initializeAsyncLocalStorageSingleton } from "../node.js";

beforeAll(() => {
  initializeAsyncLocalStorageSingleton();
});

const State = Annotation.Root({
  first: Annotation<string>,
  second: Annotation<string>,
  value: Annotation<string>,
});

const LogState = Annotation.Root({
  log: Annotation<string[]>({
    reducer: (a, b) => [...a, ...b],
    default: () => [],
  }),
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("RunControl", () => {
  it("requestDrain sets drainRequested/drainReason", () => {
    const control = new RunControl();
    expect(control.drainRequested).toBe(false);
    expect(control.drainReason).toBeUndefined();

    control.requestDrain();
    expect(control.drainRequested).toBe(true);
    expect(control.drainReason).toBe("shutdown");

    const other = new RunControl();
    other.requestDrain("sigterm");
    expect(other.drainReason).toBe("sigterm");
  });
});

describe("Graph draining", () => {
  it("drain requested in a node stops future steps (sync-style node)", async () => {
    const control = new RunControl();

    const graph = new StateGraph(State)
      .addNode("stepA", () => {
        control.requestDrain();
        return { first: "done" };
      })
      .addNode("stepB", () => ({ second: "should-not-run" }))
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    await expect(graph.invoke({}, { control })).rejects.toThrow(
      /Graph drained: shutdown/
    );
  });

  it("drain requested in a node stops future steps (async node)", async () => {
    const control = new RunControl();

    const graph = new StateGraph(State)
      .addNode("stepA", async () => {
        control.requestDrain();
        return { first: "done" };
      })
      .addNode("stepB", async () => ({ second: "should-not-run" }))
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    let captured: unknown;
    try {
      await graph.invoke({}, { control });
    } catch (e) {
      captured = e;
    }
    expect(captured).toBeInstanceOf(GraphDrained);
    expect((captured as GraphDrained).reason).toBe("shutdown");
  });

  it("drain requested in the terminal step finishes normally", async () => {
    const control = new RunControl();

    const graph = new StateGraph(State)
      .addNode("only", () => {
        control.requestDrain();
        return { value: "done" };
      })
      .addEdge(START, "only")
      .addEdge("only", END)
      .compile();

    const result = await graph.invoke({}, { control });
    expect(result).toEqual({ value: "done" });
    expect(control.drainRequested).toBe(true);
  });

  it("a node can request drain via runtime.control", async () => {
    const control = new RunControl();
    let sawControl = false;

    const graph = new StateGraph(State)
      .addNode("stepA", (_state, runtime: LangGraphRunnableConfig) => {
        // Nodes receive the run control on their runtime/config.
        sawControl = runtime.control === control;
        runtime.control?.requestDrain("from-node");
        return { first: "done" };
      })
      .addNode("stepB", () => ({ second: "should-not-run" }))
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    await expect(graph.invoke({}, { control })).rejects.toThrow(
      /Graph drained: from-node/
    );
    expect(sawControl).toBe(true);
  });

  it("a fresh RunControl is provided to nodes when none is passed", async () => {
    let controlSeen: RunControl | undefined;

    const graph = new StateGraph(State)
      .addNode("only", (_state, runtime: LangGraphRunnableConfig) => {
        controlSeen = runtime.control;
        return { value: "done" };
      })
      .addEdge(START, "only")
      .addEdge("only", END)
      .compile();

    await graph.invoke({});
    expect(controlSeen).toBeInstanceOf(RunControl);
    expect(controlSeen!.drainRequested).toBe(false);
  });

  it("pre-drained control stops before executing the first task", async () => {
    let ran = false;
    const control = new RunControl();
    control.requestDrain("pre-drained");

    const graph = new StateGraph(State)
      .addNode("only", () => {
        ran = true;
        return { value: "done" };
      })
      .addEdge(START, "only")
      .addEdge("only", END)
      .compile();

    await expect(graph.invoke({}, { control })).rejects.toThrow(
      /Graph drained: pre-drained/
    );
    expect(ran).toBe(false);
  });

  it("drain persists a resumable checkpoint (exit durability)", async () => {
    const control = new RunControl();

    const graph = new StateGraph(State)
      .addNode("stepA", () => {
        control.requestDrain("sigterm");
        return { first: "done" };
      })
      .addNode("stepB", () => ({ second: "done" }))
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile({ checkpointer: new MemorySaver() });

    const config = { configurable: { thread_id: "drain-exit" } };

    await expect(
      graph.invoke({}, { ...config, durability: "exit", control })
    ).rejects.toThrow(/Graph drained: sigterm/);

    // Resume without a control: the run finishes from the saved checkpoint.
    const resumed = await graph.invoke(null, { ...config, durability: "exit" });
    expect(resumed).toEqual({ first: "done", second: "done" });
  });

  it("drain persists a resumable checkpoint (default durability)", async () => {
    const control = new RunControl();

    const graph = new StateGraph(State)
      .addNode("stepA", () => {
        control.requestDrain("sigterm");
        return { first: "done" };
      })
      .addNode("stepB", () => ({ second: "done" }))
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile({ checkpointer: new MemorySaver() });

    const config = { configurable: { thread_id: "drain-default" } };

    await expect(graph.invoke({}, { ...config, control })).rejects.toThrow(
      /Graph drained: sigterm/
    );

    const resumed = await graph.invoke(null, config);
    expect(resumed).toEqual({ first: "done", second: "done" });
  });

  it("drain from a subgraph bubbles up and the parent can resume", async () => {
    const control = new RunControl();

    const childBuilder = new StateGraph(State)
      .addNode("childFirst", () => {
        control.requestDrain("sigterm");
        return { first: "done" };
      })
      .addNode("childSecond", () => ({ second: "done" }))
      .addEdge(START, "childFirst")
      .addEdge("childFirst", "childSecond")
      .addEdge("childSecond", END);
    const childGraph = childBuilder.compile({ checkpointer: true });

    const parentBuilder = new StateGraph(State)
      .addNode("child", childGraph)
      .addNode("parentSecond", () => ({ value: "parent-done" }))
      .addEdge(START, "child")
      .addEdge("child", "parentSecond")
      .addEdge("parentSecond", END);
    const parentGraph = parentBuilder.compile({
      checkpointer: new MemorySaver(),
    });

    const config = { configurable: { thread_id: "drain-subgraph" } };

    await expect(parentGraph.invoke({}, { ...config, control })).rejects.toThrow(
      GraphDrained
    );

    const resumed = await parentGraph.invoke(null, config);
    expect(resumed).toEqual({
      first: "done",
      second: "done",
      value: "parent-done",
    });
  });

  it("an external concurrent drain stops the graph at the next boundary", async () => {
    const control = new RunControl();
    let started = false;
    let secondRan = false;

    const graph = new StateGraph(State)
      .addNode("stepA", async () => {
        started = true;
        await sleep(50);
        return { first: "done" };
      })
      .addNode("stepB", async () => {
        secondRan = true;
        return { second: "should-not-run" };
      })
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    const runPromise = graph.invoke({}, { control });

    // Wait until the first node is mid-flight, then request drain externally.
    while (!started) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(5);
    }
    control.requestDrain("sigterm");

    let captured: unknown;
    try {
      await runPromise;
    } catch (e) {
      captured = e;
    }
    expect(captured).toBeInstanceOf(GraphDrained);
    expect((captured as GraphDrained).reason).toBe("sigterm");
    expect(secondRan).toBe(false);
  });

  it("drain then cancel via AbortSignal after a graceful timeout", async () => {
    const control = new RunControl();
    const abortController = new AbortController();

    let nodeStarted = false;
    let nodeCancelled = false;
    let nodeFinished = false;
    let secondRan = false;

    const graph = new StateGraph(State)
      .addNode("stepA", async (_state, runtime: LangGraphRunnableConfig) => {
        nodeStarted = true;
        const { signal } = runtime;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            nodeFinished = true;
            resolve();
          }, 30_000);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              nodeCancelled = true;
              reject(new Error("Aborted"));
            },
            { once: true }
          );
        });
        return { first: "done" };
      })
      .addNode("stepB", async () => {
        secondRan = true;
        return { second: "should-not-run" };
      })
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    const runPromise = graph.invoke(
      {},
      { control, signal: abortController.signal }
    );
    // Surface the rejection lazily; attach a catch so it isn't unhandled.
    const settled = runPromise.then(
      () => ({ ok: true as const }),
      (e) => ({ ok: false as const, error: e })
    );

    while (!nodeStarted) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(5);
    }
    // Drain is requested, but the long-running node hasn't yielded yet.
    control.requestDrain("sigterm");
    await sleep(50);
    expect(nodeFinished).toBe(false);
    expect(nodeCancelled).toBe(false);

    // Hard cancel after the graceful window.
    abortController.abort();

    const result = await settled;
    expect(result.ok).toBe(false);
    expect(nodeCancelled).toBe(true);
    expect(nodeFinished).toBe(false);
    expect(secondRan).toBe(false);
  });

  it("control is accepted by stream() and raises GraphDrained", async () => {
    const control = new RunControl();
    let secondRan = false;

    const graph = new StateGraph(State)
      .addNode("stepA", () => {
        control.requestDrain("sigterm");
        return { value: "done" };
      })
      .addNode("stepB", () => {
        secondRan = true;
        return { second: "nope" };
      })
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END)
      .compile();

    const drain = async () => {
      const stream = await graph.stream({}, { control });
      // eslint-disable-next-line no-empty, @typescript-eslint/no-unused-vars
      for await (const _ of stream) {
        // drain the stream
      }
    };

    await expect(drain()).rejects.toThrow(/Graph drained: sigterm/);
    expect(secondRan).toBe(false);
  });

  it("a resume that drains streams none of the writes it reapplies", async () => {
    const graph = new StateGraph(State)
      .addNode("stepA", () => ({ first: "done" }))
      .addNode("stepB", () => ({ second: interrupt("question") as string }))
      .addEdge(START, "stepA")
      .addEdge(START, "stepB")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "drain-cached-writes" } };

    const streamUpdates = async (
      input: Parameters<typeof graph.stream>[0],
      control?: RunControl
    ) => {
      const chunks: unknown[] = [];
      try {
        const stream = await graph.stream(input, {
          ...config,
          ...(control ? { control } : {}),
          streamMode: "updates",
        });
        for await (const chunk of stream) chunks.push(chunk);
      } catch (e) {
        if (!(e instanceof GraphDrained)) throw e;
        chunks.push("drained");
      }
      return chunks;
    };

    // stepA finishes and stepB interrupts, so the resumes reapply stepA's
    // writes.
    await streamUpdates({});
    const control = new RunControl();
    control.requestDrain("rollout");
    expect(
      await streamUpdates(new Command({ resume: "yes" }), control)
    ).toEqual(["drained"]);

    // The next resume streams stepA's writes once.
    expect(await streamUpdates(new Command({ resume: "yes" }))).toEqual([
      { stepA: { first: "done" }, __metadata__: { cached: true } },
      { stepB: { second: "yes" } },
    ]);
  });
});

describe("A drained subgraph never reruns a step", () => {
  // A resume reruns the parent's unfinished node. A subgraph that doesn't
  // save as it goes (`checkpointer: false`, or `durability: "exit"`) would
  // repeat its finished steps, so it finishes and its parent drains instead.
  it.each([
    // saves as it goes: drains after a, resumes at b
    ["durability: async", undefined, "async", ["a"]],
    // doesn't save as it goes: finishes, and its parent drains instead
    ["durability: exit", undefined, "exit", ["a", "b", "c"]],
    ["checkpointer: false", false, "async", ["a", "b", "c"]],
  ] as const)(
    "%s",
    async (_name, childCheckpointer, durability, ranBeforeDrain) => {
      const control = new RunControl();
      const runs: Record<string, number> = {};
      const step = (name: string) => () => {
        runs[name] = (runs[name] ?? 0) + 1;
        if (name === "a") control.requestDrain("sigterm");
        return { log: [name] };
      };

      const child = new StateGraph(LogState)
        .addNode("a", step("a"))
        .addNode("b", step("b"))
        .addNode("c", step("c"))
        .addEdge(START, "a")
        .addEdge("a", "b")
        .addEdge("b", "c")
        .addEdge("c", END)
        .compile({ checkpointer: childCheckpointer });
      const parent = new StateGraph(LogState)
        .addNode("child", child)
        .addNode("after", step("after"))
        .addEdge(START, "child")
        .addEdge("child", "after")
        .addEdge("after", END)
        .compile({ checkpointer: new MemorySaver() });
      const config = {
        configurable: { thread_id: "drain-subgraph-no-rerun" },
        durability,
      };

      await expect(parent.invoke({}, { ...config, control })).rejects.toThrow(
        /Graph drained: sigterm/
      );
      expect(runs).toEqual(
        Object.fromEntries(ranBeforeDrain.map((name) => [name, 1]))
      );

      await parent.invoke(null, config);
      expect(runs).toEqual({ a: 1, b: 1, c: 1, after: 1 });
    }
  );

  // A node calls x, then y. A drain during y must not make the resume run x
  // again: under "exit" x saved nothing, so y finishes before the drain.
  it.each(["async", "exit"] as const)(
    "nor an earlier subgraph in the same node (durability: %s)",
    async (durability) => {
      const control = new RunControl();
      const runs: Record<string, number> = {};
      const subgraph = (prefix: string) => {
        const step = (name: string) => () => {
          runs[name] = (runs[name] ?? 0) + 1;
          if (name === "y1") control.requestDrain("sigterm");
          return { log: [name] };
        };
        return new StateGraph(LogState)
          .addNode(`${prefix}1`, step(`${prefix}1`))
          .addNode(`${prefix}2`, step(`${prefix}2`))
          .addEdge(START, `${prefix}1`)
          .addEdge(`${prefix}1`, `${prefix}2`)
          .addEdge(`${prefix}2`, END)
          .compile();
      };
      const x = subgraph("x");
      const y = subgraph("y");

      const graph = new StateGraph(LogState)
        .addNode("both", async () => ({
          log: [...(await x.invoke({})).log, ...(await y.invoke({})).log],
        }))
        .addNode("after", () => ({ log: ["after"] }))
        .addEdge(START, "both")
        .addEdge("both", "after")
        .addEdge("after", END)
        .compile({ checkpointer: new MemorySaver() });
      const config = {
        configurable: { thread_id: "drain-two-subgraphs" },
        durability,
      };

      await expect(graph.invoke({}, { ...config, control })).rejects.toThrow(
        /Graph drained: sigterm/
      );
      await graph.invoke(null, config);

      expect(runs).toEqual({ x1: 1, x2: 1, y1: 1, y2: 1 });
    }
  );
});

describe("Draining before an interruptBefore breakpoint", () => {
  // A resume passes the next step's breakpoints, so a drain right before a
  // breakpoint must stop there instead, or the resumed run skips it.
  const buildGraph = () => {
    let secondRuns = 0;
    const builder = new StateGraph(State)
      .addNode("stepA", (_state, runtime: LangGraphRunnableConfig) => {
        runtime.control?.requestDrain("rollout");
        return { first: "done" };
      })
      .addNode("stepB", () => {
        secondRuns += 1;
        return { second: "done" };
      })
      .addEdge(START, "stepA")
      .addEdge("stepA", "stepB")
      .addEdge("stepB", END);
    return { builder, secondRuns: () => secondRuns };
  };

  it.each([
    ["compile-time", true],
    ["per-run", false],
  ])("stops at a %s breakpoint", async (_name, atCompile) => {
    const { builder, secondRuns } = buildGraph();
    const graph = builder.compile({
      checkpointer: new MemorySaver(),
      interruptBefore: atCompile ? ["stepB"] : undefined,
    });
    const config = {
      configurable: { thread_id: "drain-breakpoint" },
      interruptBefore: atCompile ? undefined : ["stepB" as const],
    };

    expect(
      await graph.invoke({}, { ...config, control: new RunControl() })
    ).toEqual({ first: "done", __interrupt__: [] });
    expect((await graph.getState(config)).next).toEqual(["stepB"]);
    expect(secondRuns()).toBe(0);

    expect(await graph.invoke(null, config)).toEqual({
      first: "done",
      second: "done",
    });
    expect(secondRuns()).toBe(1);
  });

  it("stops at a breakpoint inside a subgraph", async () => {
    const { builder, secondRuns } = buildGraph();
    const parent = new StateGraph(State)
      .addNode("child", builder.compile({ interruptBefore: ["stepB"] }))
      .addEdge(START, "child")
      .addEdge("child", END)
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "drain-sub-breakpoint" } };

    expect(
      await parent.invoke({}, { ...config, control: new RunControl() })
    ).toEqual({ __interrupt__: [] });
    const state = await parent.getState(config, { subgraphs: true });
    expect(state.next).toEqual(["child"]);
    expect(
      (state.tasks[0].state as { next: string[] } | undefined)?.next
    ).toEqual(["stepB"]);
    expect(secondRuns()).toBe(0);

    expect(await parent.invoke(null, config)).toEqual({
      first: "done",
      second: "done",
    });
    expect(secondRuns()).toBe(1);
  });
});

describe("A breakpoint beside a drain in the same step", () => {
  // A drained run is resumed with no input, which continues past breakpoints.
  // So when one subgraph in a step stops at a breakpoint and another drains,
  // the step ends as an interrupt whichever stops first, and the drained
  // subgraph carries on from its checkpoint when the run is resumed. A real
  // error in the same step wins over both.
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  // `gated` stops before g2 and `drainer` drains after d1, in one parent
  // step. `first` picks which of the two reaches the parent first.
  const buildGraph = (first: "breakpoint" | "drain") => {
    const runs: string[] = [];
    const gatedStarted = deferred();
    const gatedStopped = deferred();
    const drainerStopped = deferred();

    const gated = new StateGraph(LogState)
      .addNode("g1", async () => {
        runs.push("g1");
        gatedStarted.resolve();
        if (first === "drain") await drainerStopped.promise;
        return { log: ["g1"] };
      })
      .addNode("g2", () => {
        runs.push("g2");
        return { log: ["g2"] };
      })
      .addEdge(START, "g1")
      .addEdge("g1", "g2")
      .compile({ interruptBefore: ["g2"] });
    const drainer = new StateGraph(LogState)
      .addNode("d1", async (_state, runtime: LangGraphRunnableConfig) => {
        runs.push("d1");
        // Only once `gated` has started, so `gated` reaches its breakpoint
        // rather than draining before it.
        await gatedStarted.promise;
        runtime.control?.requestDrain("sigterm");
        if (first === "breakpoint") await gatedStopped.promise;
        return { log: ["d1"] };
      })
      .addNode("d2", () => {
        runs.push("d2");
        return { log: ["d2"] };
      })
      .addEdge(START, "d1")
      .addEdge("d1", "d2")
      .compile();

    const builder = new StateGraph(LogState)
      .addNode("gated", async (state, config: LangGraphRunnableConfig) => {
        try {
          return await gated.invoke(state, config);
        } finally {
          gatedStopped.resolve();
        }
      })
      .addNode("drainer", async (state, config: LangGraphRunnableConfig) => {
        try {
          return await drainer.invoke(state, config);
        } finally {
          drainerStopped.resolve();
        }
      })
      .addEdge(START, "gated")
      .addEdge(START, "drainer");
    const bothStopped = Promise.all([
      gatedStopped.promise,
      drainerStopped.promise,
    ]);
    return { builder, runs, bothStopped };
  };

  const config = { configurable: { thread_id: "breakpoint-beside-drain" } };

  it.each(["breakpoint", "drain"] as const)(
    "stops at the breakpoint when the %s comes first",
    async (first) => {
      const { builder, runs } = buildGraph(first);
      const graph = builder.compile({ checkpointer: new MemorySaver() });

      expect(
        await graph.invoke({}, { ...config, control: new RunControl() })
      ).toEqual({ __interrupt__: [] });
      expect([...(await graph.getState(config)).next].sort()).toEqual([
        "drainer",
        "gated",
      ]);
      expect([...runs].sort()).toEqual(["d1", "g1"]);

      const { log } = await graph.invoke(null, config);
      expect([...log].sort()).toEqual(["d1", "d2", "g1", "g2"]);
      expect([...runs].sort()).toEqual(["d1", "d2", "g1", "g2"]);
    }
  );

  it.each(["breakpoint", "drain"] as const)(
    "raises a real error from the same step when the %s comes first",
    async (first) => {
      const { builder, bothStopped } = buildGraph(first);
      const graph = builder
        .addNode("broken", async () => {
          await bothStopped;
          throw new Error("boom");
        })
        .addEdge(START, "broken")
        .compile({ checkpointer: new MemorySaver() });

      await expect(
        graph.invoke({}, { ...config, control: new RunControl() })
      ).rejects.toThrow("boom");
    }
  );
});

describe("Functional API draining", () => {
  it("in-flight task futures still resolve after requestDrain()", async () => {
    const checkpointer = new MemorySaver();
    const control = new RunControl();

    const child = task("child", async (x: number) => x + 1);

    const graph = entrypoint(
      { checkpointer, name: "graph" },
      async (x: number) => {
        control.requestDrain();
        const fut = child(x);
        return fut;
      }
    );

    const result = await graph.invoke(1, {
      configurable: { thread_id: "drain-call" },
      control,
    });
    expect(result).toBe(2);
    expect(control.drainRequested).toBe(true);
  });
});
