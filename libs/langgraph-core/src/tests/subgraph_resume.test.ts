import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { describe, expect, it } from "vitest";

import { Annotation, StateGraph } from "../graph/index.js";
import { Command, INTERRUPT, START, isInterrupted } from "../constants.js";
import { task } from "../func/index.js";
import { interrupt } from "../interrupt.js";
import type { StateSnapshot } from "../pregel/types.js";

const State = Annotation.Root({
  log: Annotation<string[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
});

describe("resuming a subgraph", () => {
  it.each(["sync", "async", "exit"] as const)(
    "doesn't rerun a node that already finished (durability: %s)",
    async (durability) => {
      const answered = { a: 0, b: 0 };
      const child = new StateGraph(State)
        .addNode("a", () => {
          const answer = interrupt("A");
          answered.a += 1;
          return { log: [`a:${answer}`] };
        })
        .addNode("b", () => {
          const answer = interrupt("B");
          answered.b += 1;
          return { log: [`b:${answer}`] };
        })
        .addEdge(START, "a")
        .addEdge(START, "b")
        .compile();
      const graph = new StateGraph(State)
        .addNode("child", child)
        .addEdge(START, "child")
        .compile({ checkpointer: new MemorySaver() });
      const config = { configurable: { thread_id: "1" }, durability };

      let result = await graph.invoke({ log: [] }, config);
      while (isInterrupted(result) && result[INTERRUPT].length > 0) {
        result = await graph.invoke(
          new Command({ resume: { [result[INTERRUPT][0].id!]: "yes" } }),
          config
        );
      }

      expect(answered).toEqual({ a: 1, b: 1 });
      expect([...result.log].sort()).toEqual(["a:yes", "b:yes"]);
    }
  );

  it("doesn't rerun a task() that finished before the interrupt", async () => {
    let lookups = 0;
    const lookup = task("lookup", async () => {
      lookups += 1;
      return "value";
    });
    const child = new StateGraph(State)
      .addNode("node", async () => {
        const value = await lookup();
        return { log: [`${value}:${interrupt("ok?")}`] };
      })
      .addEdge(START, "node")
      .compile();
    const graph = new StateGraph(State)
      .addNode("child", child)
      .addEdge(START, "child")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "1" } };

    await graph.invoke({ log: [] }, config);
    const result = await graph.invoke(new Command({ resume: "yes" }), config);

    expect(result.log).toEqual(["value:yes"]);
    expect(lookups).toBe(1);
  });

  it("reruns every node of a step it replays in place, finished ones included", async () => {
    const entered = { a: 0, b: 0 };
    const child = new StateGraph(State)
      .addNode("a", () => {
        entered.a += 1;
        return { log: [`a:${interrupt("A")}`] };
      })
      .addNode("b", () => {
        entered.b += 1;
        return { log: [`b:${interrupt("B")}`] };
      })
      .addEdge(START, "a")
      .addEdge(START, "b")
      .compile({ checkpointer: true });
    const graph = new StateGraph(State)
      .addNode("child", child)
      .addEdge(START, "child")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "1" } };
    const subgraphHead = async () =>
      ((await graph.getState(config, { subgraphs: true })).tasks[0]
        .state as StateSnapshot).config;

    await graph.invoke({ log: [] }, config);
    await graph.updateState(await subgraphHead(), { log: ["u"] }, "__start__");
    const paused = await graph.invoke(null, config);
    if (!isInterrupted(paused)) throw new Error("expected an interrupt");
    await graph.invoke(
      new Command({ resume: { [paused[INTERRUPT][0].id!]: "yes" } }),
      config
    );
    const before = { ...entered };

    await graph.invoke(null, await subgraphHead());

    expect({ a: entered.a - before.a, b: entered.b - before.b }).toEqual({
      a: 1,
      b: 1,
    });
  });

  it.each(["sync", "async", "exit"] as const)(
    "resumes a retried subgraph's checkpoint instead of asking again (durability: %s)",
    async (durability) => {
      let asks = 0;
      const checked: string[] = [];
      let shouldFail = true;

      const attempt = new StateGraph(State)
        .addNode("ask", () => {
          asks += 1;
          return { log: [`ask:${interrupt("How much?")}`] };
        })
        .addNode("check", (state) => {
          const answer = state.log.at(-1)!;
          checked.push(answer);
          if (shouldFail) {
            shouldFail = false;
            throw new Error("service unavailable");
          }
          return { log: [`ok:${answer}`] };
        })
        .addEdge(START, "ask")
        .addEdge("ask", "check")
        .compile();

      const graph = new StateGraph(State)
        .addNode("attempt", attempt, {
          retryPolicy: {
            maxAttempts: 2,
            initialInterval: 0,
            jitter: false,
            logWarning: false,
          },
        })
        .addEdge(START, "attempt")
        .compile({ checkpointer: new MemorySaver() });
      const config = { configurable: { thread_id: "1" }, durability };

      const paused = await graph.invoke({ log: [] }, config);
      expect(isInterrupted(paused)).toBe(true);

      const result = await graph.invoke(new Command({ resume: "5" }), config);

      expect(isInterrupted(result)).toBe(false);
      expect(asks).toBe(2);
      expect(checked).toEqual(["ask:5", "ask:5"]);
      expect(result.log).toEqual(["ask:5", "ok:ask:5"]);
    }
  );

  it("resumes each subgraph in order when a node calling several subgraphs is retried", async () => {
    const runs = { first: 0, secondAsk: 0, secondCheck: 0 };
    let shouldFail = true;

    const first = new StateGraph(State)
      .addNode("step", () => {
        runs.first += 1;
        return { log: ["first"] };
      })
      .addEdge(START, "step")
      .compile();

    const second = new StateGraph(State)
      .addNode("ask", () => {
        runs.secondAsk += 1;
        return { log: [`second:${interrupt("Confirm?")}`] };
      })
      .addNode("check", () => {
        runs.secondCheck += 1;
        if (shouldFail) {
          shouldFail = false;
          throw new Error("transient failure");
        }
        return { log: ["checked"] };
      })
      .addEdge(START, "ask")
      .addEdge("ask", "check")
      .compile();

    const graph = new StateGraph(State)
      .addNode(
        "work",
        async (state, config) => {
          const afterFirst = await first.invoke(state, config);
          return second.invoke(afterFirst, config);
        },
        {
          subgraphs: [first, second],
          retryPolicy: {
            maxAttempts: 2,
            initialInterval: 0,
            jitter: false,
            logWarning: false,
          },
        }
      )
      .addEdge(START, "work")
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: "1" } };

    const paused = await graph.invoke({ log: [] }, config);
    expect(isInterrupted(paused)).toBe(true);

    const result = await graph.invoke(new Command({ resume: "yes" }), config);

    expect(isInterrupted(result)).toBe(false);
    expect(runs).toEqual({ first: 1, secondAsk: 2, secondCheck: 2 });
    expect(result.log).toEqual(["first", "second:yes", "checked"]);
  });
});
