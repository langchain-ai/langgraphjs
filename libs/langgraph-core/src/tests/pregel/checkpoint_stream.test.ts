import { expect, it } from "vitest";
import {
  Annotation,
  END,
  GraphRecursionError,
  MemorySaver,
  START,
  StateGraph,
  type StateSnapshot,
} from "../../index.js";

const state = Annotation.Root({ text: Annotation<string>() });

it.each(["async", "sync", "exit"] as const)(
  "resumes from the streamed interruptAfter checkpoint (%s)",
  async (durability) => {
    const calls: string[] = [];
    const graph = new StateGraph(state)
      .addNode("draft", ({ text }) => {
        calls.push("draft");
        return { text: text.trim() };
      })
      .addNode("review", ({ text }) => {
        calls.push("review");
        return { text: text.toUpperCase() };
      })
      .addEdge(START, "draft")
      .addEdge("draft", "review")
      .addEdge("review", END)
      .compile({ checkpointer: new MemorySaver(), interruptAfter: ["draft"] });
    const config = { configurable: { thread_id: "handoff" } };
    const stream = await graph.stream(
      { text: " ready " },
      { ...config, durability, streamMode: "checkpoints" }
    );
    const checkpoints = [];
    for await (const checkpoint of stream) checkpoints.push(checkpoint);

    const last = checkpoints[checkpoints.length - 1];
    expect(last.config.configurable).toEqual(
      (await graph.getState(config)).config.configurable
    );
    expect(last.next).toEqual(["review"]);
    expect(await graph.invoke(null, last.config)).toEqual({ text: "READY" });
    expect(calls).toEqual(["draft", "review"]);
  }
);

it("streams the final debug checkpoint before raising GraphRecursionError", async () => {
  const graph = new StateGraph(state)
    .addNode("loop", ({ text }) => ({ text: text + "." }))
    .addEdge(START, "loop")
    .addEdge("loop", "loop")
    .compile({ checkpointer: new MemorySaver() });
  const config = { configurable: { thread_id: "limit" } };
  const checkpoints: StateSnapshot[] = [];
  const stream = await graph.stream(
    { text: "" },
    { ...config, recursionLimit: 3, streamMode: "debug" }
  );
  await expect(async () => {
    for await (const event of stream) {
      if (event.type === "checkpoint") checkpoints.push(event.payload);
    }
  }).rejects.toThrow(GraphRecursionError);
  const last = checkpoints[checkpoints.length - 1];
  expect(last.config.configurable).toEqual(
    (await graph.getState(config)).config.configurable
  );
  expect(last.next).toEqual(["loop"]);
});
