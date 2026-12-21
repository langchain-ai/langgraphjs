import { afterEach, describe, expect, it } from "vitest";
import { Annotation, END, Graph, START, StateGraph } from "../web.js";

const State = Annotation.Root({ value: Annotation<string> });

const INHERITED_KEYS = ["__proto__", "constructor", "toString"];

const isPolluted = () =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ({} as any).condition !== undefined ||
  Object.prototype.hasOwnProperty.call(Object.prototype, "condition");

const makeBuilders = () => ({
  Graph: new Graph()
    .addNode("a", (x: unknown) => x)
    .addEdge(START, "a")
    .addEdge("a", END),
  StateGraph: new StateGraph(State)
    .addNode("a", () => ({}))
    .addEdge(START, "a")
    .addEdge("a", END),
});

describe("addConditionalEdges with inherited key names", () => {
  afterEach(() => {
    // Clean up in case a regression pollutes the prototype, so it does not
    // leak into other tests.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (Object.prototype as any).condition;
  });

  for (const builderName of ["Graph", "StateGraph"] as const) {
    for (const key of INHERITED_KEYS) {
      it(`${builderName}: source \`${key}\` does not pollute Object.prototype and fails compile`, () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const builder = makeBuilders()[builderName] as any;

        builder.addConditionalEdges(key, () => END);

        expect(isPolluted()).toBe(false);
        // Stored as an own entry on the graph's own record.
        expect(Object.keys(builder.branches)).toContain(key);
        expect(() => builder.compile()).toThrow(
          `Found edge starting at unknown node \`${key}\``
        );
        expect(isPolluted()).toBe(false);
      });
    }

    it(`${builderName}: edge ending at an inherited key fails compile`, () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const builder = makeBuilders()[builderName] as any;
      builder.addConditionalEdges("a", () => "constructor", ["constructor"]);
      expect(() => builder.compile()).toThrow(
        "Found edge ending at unknown node `constructor`"
      );
    });

    it(`${builderName}: interrupt on an inherited key fails compile`, () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const builder = makeBuilders()[builderName] as any;
      expect(() =>
        builder.compile({ interruptBefore: ["constructor"] })
      ).toThrow("Interrupt node `constructor` is not present");
    });
  }

  it("still rejects a duplicate condition on the same source", () => {
    const builder = makeBuilders().StateGraph.addConditionalEdges(
      "a",
      () => END
    );
    expect(() => builder.addConditionalEdges("a", () => END)).toThrow(
      "Condition `condition` already present for node `a`"
    );
  });

  it("normal conditional edges still compile and run", async () => {
    const graph = new StateGraph(State)
      .addNode("a", () => ({ value: "a" }))
      .addNode("b", () => ({ value: "b" }))
      .addEdge(START, "a")
      .addConditionalEdges("a", () => "b", ["b"])
      .addEdge("b", END)
      .compile();
    expect(await graph.invoke({ value: "" })).toEqual({ value: "b" });
    expect(isPolluted()).toBe(false);
  });
});
