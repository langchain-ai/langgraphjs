import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { expect, it } from "vitest";
import { START } from "../constants.js";
import type { StateSnapshot } from "../pregel/types.js";
import { Annotation, StateGraph } from "../graph/index.js";

it("getState honors bound thread and checkpoint ids and per-call overrides", async () => {
  const graph = new StateGraph(Annotation.Root({ value: Annotation<number>() }))
    .addNode("double", ({ value }) => ({ value: value * 2 }))
    .addEdge(START, "double")
    .compile({ checkpointer: new MemorySaver() });
  const config = { configurable: { thread_id: "bound" } };
  const other = { configurable: { thread_id: "other" } };
  await graph.invoke({ value: 2 }, config);
  const first = await graph.getState(config);
  await graph.invoke({ value: 3 }, config);
  await graph.invoke({ value: 5 }, other);

  const bound = graph.withConfig(config);
  expect((await bound.getState({})).values).toEqual({ value: 6 });
  expect((await bound.getState(other)).values).toEqual({ value: 10 });

  const pinned = bound.withConfig(first.config);
  expect((await pinned.getState({})).values).toEqual({ value: 4 });
});

it("resolves a bound subgraph checkpoint against the child schema", async () => {
  const child = new StateGraph(Annotation.Root({
    value: Annotation<number>(),
    detail: Annotation<string>(),
  }))
    .addNode("prepare", () => ({ detail: "child state" }))
    .addNode("wait", () => ({}))
    .addEdge(START, "prepare")
    .addEdge("prepare", "wait")
    .compile({ interruptBefore: ["wait"] });
  const parent = new StateGraph(Annotation.Root({ value: Annotation<number>() }))
    .addNode("child", child)
    .addEdge(START, "child")
    .compile({ checkpointer: new MemorySaver() });
  const thread = { configurable: { thread_id: "nested" } };
  await parent.invoke({ value: 1 }, thread);
  const head = await parent.getState(thread, { subgraphs: true });
  const childConfig = (head.tasks[0].state as StateSnapshot).config;
  const bound = parent.withConfig(childConfig);

  expect((await bound.getState({})).values).toEqual({ value: 1, detail: "child state" });
});
