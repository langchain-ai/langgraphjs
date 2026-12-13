import { MemorySaver } from "@langchain/langgraph-checkpoint";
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
});
