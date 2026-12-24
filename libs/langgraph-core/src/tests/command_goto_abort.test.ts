import { MemorySaver } from "@langchain/langgraph-checkpoint";
import type { RunnableConfig } from "@langchain/core/runnables";
import { describe, expect, it } from "vitest";

import { Annotation, StateGraph } from "../graph/index.js";
import { Command, END, START, Send } from "../constants.js";

const State = Annotation.Root({
  log: Annotation<string[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
});

// A parallel sibling that throws aborts the other tasks of the superstep. The
// abort must not land between a task's update and its goto, or the update is
// saved without the goto and resume silently skips the goto target.
describe("Command goto when a parallel sibling fails", () => {
  function build(
    run: {
      failRight: boolean;
      calls: { left: number; right: number };
      afterFrom: string[];
    },
    checkpointer: MemorySaver
  ) {
    return new StateGraph(State)
      .addNode(
        "left",
        async () => {
          run.calls.left += 1;
          // Resume after one microtask, so the sibling's error aborts the
          // signal while this task is between its node body and its writers.
          await null;
          return new Command({
            update: { log: ["left"] },
            goto: new Send("after", { from: "left" }),
          });
        },
        { ends: ["after"] }
      )
      .addNode(
        "right",
        () => {
          run.calls.right += 1;
          if (run.failRight) throw new Error("right failed");
          return new Command({
            update: { log: ["right"] },
            goto: new Send("after", { from: "right" }),
          });
        },
        { ends: ["after"] }
      )
      .addNode("after", (input: { from: string }) => {
        run.afterFrom.push(input.from);
        return { log: [`after:${input.from}`] };
      })
      .addEdge("after", END)
      .addEdge(START, "left")
      .addEdge(START, "right")
      .compile({ checkpointer });
  }

  it("saves a task's update and goto together, so resume runs the goto", async () => {
    const run = {
      failRight: true,
      calls: { left: 0, right: 0 },
      afterFrom: [] as string[],
    };
    const checkpointer = new MemorySaver();
    const graph = build(run, checkpointer);
    const config = { configurable: { thread_id: "1" } };

    await expect(graph.invoke({ log: [] }, config)).rejects.toThrow(
      "right failed"
    );

    // Whatever was saved for the aborted task, its update must not be saved
    // without its Send.
    const tuple = await checkpointer.getTuple(config);
    const channelsByTask = new Map<string, string[]>();
    for (const [taskId, channel] of tuple?.pendingWrites ?? []) {
      channelsByTask.set(taskId, [
        ...(channelsByTask.get(taskId) ?? []),
        channel,
      ]);
    }
    for (const channels of channelsByTask.values()) {
      if (channels.includes("log")) {
        expect(channels).toContain("__pregel_tasks");
      }
    }

    run.failRight = false;
    const result = await graph.invoke(null, config);

    expect([...run.afterFrom].sort()).toEqual(["left", "right"]);
    expect(result.log.filter((x: string) => x === "left")).toEqual(["left"]);
    expect([...result.log].sort()).toEqual([
      "after:left",
      "after:right",
      "left",
      "right",
    ]);
  });

  it("saves a node's update and its async conditional edge together", async () => {
    // The sibling throws while the path function of a's conditional edge is
    // awaiting, so the abort lands after a's update was written.
    let releaseRoute!: () => void;
    let routeEntered = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const run = { failRight: true, calls: { b: 0 } };
    const checkpointer = new MemorySaver();
    const graph = new StateGraph(State)
      .addNode("a", () => ({ log: ["a"] }))
      .addNode("b", () => {
        run.calls.b += 1;
        return { log: ["b"] };
      })
      .addNode("right", async () => {
        if (run.failRight) {
          await routeEntered;
          throw new Error("right failed");
        }
        return { log: ["right"] };
      })
      .addConditionalEdges("a", async (state: typeof State.State) => {
        releaseRoute();
        await new Promise((resolve) => setTimeout(resolve, 20));
        // The path still sees a's own update.
        return state.log.includes("a") ? "b" : END;
      })
      .addEdge(START, "a")
      .addEdge(START, "right")
      .addEdge("b", END)
      .addEdge("right", END)
      .compile({ checkpointer });
    const config = { configurable: { thread_id: "2" } };

    await expect(graph.invoke({ log: [] }, config)).rejects.toThrow(
      "right failed"
    );

    const tuple = await checkpointer.getTuple(config);
    const channelsByTask = new Map<string, string[]>();
    for (const [taskId, channel] of tuple?.pendingWrites ?? []) {
      channelsByTask.set(taskId, [
        ...(channelsByTask.get(taskId) ?? []),
        channel,
      ]);
    }
    for (const channels of channelsByTask.values()) {
      if (channels.includes("log")) {
        expect(channels).toContain("branch:to:b");
      }
    }

    run.failRight = false;
    routeEntered = Promise.resolve();
    const result = await graph.invoke(null, config);

    expect(run.calls.b).toBe(1);
    expect([...result.log].sort()).toEqual(["a", "b", "right"]);
  });

  // Leaving sibling failures out of the writers' signal must not hide run
  // cancellation or timeouts from work inside a conditional edge path.
  type StopOptions = {
    abort?: boolean;
    stepTimeout?: number;
    nodeTimeout?: number;
  };
  it.each([
    ["the run is aborted", { abort: true }],
    ["the step times out", { stepTimeout: 50 }],
    ["the node times out", { nodeTimeout: 50 }],
  ] as const)(
    "aborts an async conditional edge path when %s",
    async (_name, opts: StopOptions) => {
      let pathEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        pathEntered = resolve;
      });
      let pathAborted!: () => void;
      const aborted = new Promise<"aborted">((resolve) => {
        pathAborted = () => resolve("aborted");
      });
      const builder = new StateGraph(State)
        .addNode("a", () => ({ log: ["a"] }), {
          timeout: opts.nodeTimeout,
        })
        .addNode("b", () => ({ log: ["b"] }))
        .addConditionalEdges(
          "a",
          (_state: typeof State.State, config: RunnableConfig) =>
            new Promise<string>((resolve) => {
              pathEntered();
              const timer = setTimeout(() => resolve("b"), 2000);
              config.signal?.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  pathAborted();
                },
                { once: true }
              );
            })
        )
        .addEdge(START, "a")
        .addEdge("b", END);
      const graph = builder.compile();
      if (opts.stepTimeout !== undefined) graph.stepTimeout = opts.stepTimeout;

      const controller = new AbortController();
      const run = graph.invoke(
        { log: [] },
        opts.abort ? { signal: controller.signal } : undefined
      );
      const settled = run.then(
        () => "resolved",
        () => "rejected"
      );
      await entered;
      if (opts.abort) controller.abort();

      expect(await settled).toBe("rejected");
      const outcome = await Promise.race([
        aborted,
        new Promise<"still running">((resolve) => {
          setTimeout(() => resolve("still running"), 500);
        }),
      ]);
      expect(outcome).toBe("aborted");
    }
  );
});
