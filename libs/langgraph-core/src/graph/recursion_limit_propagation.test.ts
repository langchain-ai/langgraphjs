import { describe, it, expect } from "vitest";
import { Annotation } from "./annotation.js";
import { StateGraph } from "./state.js";
import { END, START } from "../constants.js";

function recursionLimit(config: unknown): number | undefined {
  return (config as { recursionLimit?: number } | undefined)?.recursionLimit;
}

describe("recursionLimit propagation", () => {
  it("gives a conditional edge path the same recursionLimit as nodes", async () => {
    const State = Annotation.Root({ x: Annotation<number>() });
    const seen: Array<[string, number | undefined]> = [];
    const graph = new StateGraph(State)
      .addNode("a", async (_state, config) => {
        seen.push(["a", recursionLimit(config)]);
        return {};
      })
      .addNode("b", async (_state, config) => {
        seen.push(["b", recursionLimit(config)]);
        return {};
      })
      .addEdge(START, "a")
      .addConditionalEdges("a", (_state, config) => {
        seen.push(["path", recursionLimit(config)]);
        return "b";
      })
      .addEdge("b", END)
      .compile();

    await graph.invoke({ x: 1 }, { recursionLimit: 25 });

    expect(seen.map(([, limit]) => limit)).toEqual([25, 25, 25]);
  });

  it("keeps the requested recursionLimit when it is not the default", async () => {
    const State = Annotation.Root({ x: Annotation<number>() });
    const seen: Array<[string, number | undefined]> = [];
    const graph = new StateGraph(State)
      .addNode("a", async (_state, config) => {
        seen.push(["a", recursionLimit(config)]);
        return {};
      })
      .addNode("b", async (_state, config) => {
        seen.push(["b", recursionLimit(config)]);
        return {};
      })
      .addEdge(START, "a")
      .addConditionalEdges("a", (_state, config) => {
        seen.push(["path", recursionLimit(config)]);
        return "b";
      })
      .addEdge("b", END)
      .compile();

    await graph.invoke({ x: 1 }, { recursionLimit: 7 });

    expect(seen.map(([, limit]) => limit)).toEqual([7, 7, 7]);
  });
});
