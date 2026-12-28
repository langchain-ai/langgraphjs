/* eslint-disable @typescript-eslint/no-unused-vars */
import { afterEach, describe, it, expect } from "vitest";
import { StateGraph } from "../graph/state.js";
import { END, Graph, START } from "../web.js";
import { Annotation } from "../graph/annotation.js";

describe("State", () => {
  it("should validate a new node key correctly ", () => {
    const stateGraph = new StateGraph<{
      existingStateAttributeKey: string;
    }>({
      channels: { existingStateAttributeKey: null },
    });
    expect(() => {
      stateGraph.addNode("existingStateAttributeKey", (_) => ({}));
    }).toThrow("existingStateAttributeKey");

    expect(() => {
      stateGraph.addNode("newNodeKey", (_) => ({}));
    }).not.toThrow();
  });

  it("should allow reducers with different argument types", async () => {
    const StateAnnotation = Annotation.Root({
      val: Annotation<number>,
      testval: Annotation<string[], string | string[]>({
        reducer: (left, right) => {
          if (typeof right === "string") {
            return right ? left.concat([right.toString()]) : left;
          }
          return right.length ? left.concat(right) : left;
        },
      }),
    });
    const stateGraph = new StateGraph(StateAnnotation);

    const graph = stateGraph
      .addNode("testnode", (state: typeof StateAnnotation.State) => {
        // Should properly be typed as string
        state.testval.concat(["stringval"]);
        // @ts-expect-error Should be typed as a number
        const valValue: string | undefined | null = state.val;
        return { testval: "hi!", val: 3 };
      })
      .addEdge(START, "testnode")
      .addEdge("testnode", END)
      .compile();

    expect(await graph.invoke({ testval: ["hello"] })).toEqual({
      testval: ["hello", "hi!"],
      val: 3,
    });
  });

  it("should allow reducers with different argument types", async () => {
    const stateGraph = new StateGraph<
      unknown,
      { testval: string[] },
      { testval: string | string[] }
    >({
      channels: {
        testval: {
          reducer: (left, right) => {
            if (typeof right === "string") {
              return right ? left.concat([right.toString()]) : left;
            }
            return right.length ? left.concat(right) : left;
          },
        },
      },
    });

    const graph = stateGraph
      .addNode("testnode", (_) => ({ testval: "hi!" }))
      .addEdge(START, "testnode")
      .addEdge("testnode", END)
      .compile();
    expect(await graph.invoke({ testval: ["hello"] })).toEqual({
      testval: ["hello", "hi!"],
    });
  });

  it("should support addSequence", async () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    const graph = stateGraph
      .addSequence({
        node1: () => ({ messages: ["from node1"] }),
        node2: () => ({ messages: ["from node2"] }),
        node3: () => ({ messages: ["from node3"] }),
      })
      .addEdge(START, "node1")
      .compile();

    const result = await graph.invoke({ messages: [] });
    expect(result.messages).toEqual(["from node1", "from node2", "from node3"]);
  });

  it("should add multiple nodes in parallel using array syntax", async () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    const graph = stateGraph
      .addNode([
        ["node1", () => ({ messages: ["from node1"] })],
        ["node2", () => ({ messages: ["from node2"] })],
        ["node3", () => ({ messages: ["from node3"] })],
      ])
      .addEdge(START, "node1")
      .addEdge("node1", "node2")
      .addEdge("node2", "node3")
      .addEdge("node3", END)
      .compile();

    const result = await graph.invoke({ messages: [] });
    expect(result.messages).toEqual(["from node1", "from node2", "from node3"]);
  });

  it("should add multiple nodes in parallel using record syntax", async () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    const graph = stateGraph
      .addNode({
        node1: () => ({ messages: ["from node1"] }),
        node2: () => ({ messages: ["from node2"] }),
        node3: () => ({ messages: ["from node3"] }),
      })
      .addEdge(START, "node1")
      .addEdge("node1", "node2")
      .addEdge("node2", "node3")
      .addEdge("node3", END)
      .compile();

    const result = await graph.invoke({ messages: [] });
    expect(result.messages).toEqual(["from node1", "from node2", "from node3"]);
  });

  it("should throw error when adding duplicate nodes in parallel", () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    // Test duplicate nodes in array syntax
    expect(() => {
      stateGraph.addNode([
        ["duplicate", () => ({ messages: ["from node1"] })],
        ["duplicate", () => ({ messages: ["from node2"] })],
      ]);
    }).toThrow();
  });

  it("should throw error when adding empty node list", () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    // Test empty array syntax
    expect(() => stateGraph.addNode([])).toThrow(
      "No nodes provided in `addNode`"
    );

    // Test empty object syntax
    expect(() => stateGraph.addNode({})).toThrow(
      "No nodes provided in `addNode`"
    );
  });

  it("should support metadata and subgraphs in parallel node addition", async () => {
    const stateGraph = new StateGraph(
      Annotation.Root({
        messages: Annotation<string[]>({
          default: () => [],
          reducer: (left, right) => [...left, ...right],
        }),
      })
    );

    const subgraph = new StateGraph<{ messages: string[] }>({
      channels: { messages: null },
    })
      .addNode("subnode", () => ({ messages: ["from subgraph"] }))
      .addEdge(START, "subnode")
      .addEdge("subnode", END)
      .compile();

    const graph = stateGraph
      .addNode([
        [
          "node1",
          () => ({ messages: ["from node1"] }),
          { metadata: { description: "node1" }, subgraphs: [subgraph] },
        ],
        [
          "node2",
          () => ({ messages: ["from node2"] }),
          { metadata: { description: "node2" } },
        ],
      ])
      .addEdge(START, "node1")
      .addEdge("node1", "node2")
      .addEdge("node2", END)
      .compile();

    const result = await graph.invoke({ messages: [] });
    expect(result.messages).toEqual(["from node1", "from node2"]);
  });
});

const ProtoState = Annotation.Root({ value: Annotation<string> });

const INHERITED_KEYS = ["__proto__", "constructor", "toString"];

const isPolluted = () =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ({} as any).condition !== undefined ||
  Object.hasOwn(Object.prototype, "condition");

const makeBuilders = () => ({
  Graph: new Graph()
    .addNode("a", (x: unknown) => x)
    .addEdge(START, "a")
    .addEdge("a", END),
  StateGraph: new StateGraph(ProtoState)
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
    const graph = new StateGraph(ProtoState)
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
