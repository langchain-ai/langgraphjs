/* eslint-disable no-process-env */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { AIMessage, BaseMessage, HumanMessage } from "@langchain/core/messages";
import {
  DeltaChannelPruneError,
  PostgresSaver,
} from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { DeltaChannel } from "../channels/delta.js";
import {
  messagesDeltaReducer,
  messagesStateReducer,
  type Messages,
} from "../graph/messages_reducer.js";
import { Annotation } from "../graph/index.js";
import { StateGraph } from "../graph/state.js";
import { START, END, Command } from "../constants.js";
import { interrupt } from "../interrupt.js";
import { initializeAsyncLocalStorageSingleton } from "../node.js";

const { Pool } = pg;

const { TEST_POSTGRES_URL } = process.env;
if (!TEST_POSTGRES_URL) {
  throw new Error("TEST_POSTGRES_URL environment variable is required");
}

/**
 * Graph-level twins of `libs/checkpoint-postgres/src/tests/prune.int.test.ts`,
 * ported from langgraph (Python)'s `tests/test_prune_postgres.py`. The saver
 * tests write the metadata `prune` looks for by hand; these run real graphs, so
 * they fail if the runtime stops writing it.
 */

const human = (i: number) => new HumanMessage({ id: `hi-${i}`, content: `hi ${i}` });
const contents = (values: unknown) =>
  (values as { messages: BaseMessage[] }).messages.map((m) => m.content);

const dbName = `lg_prune_graph_db_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
const baseUrl = TEST_POSTGRES_URL.split("/").slice(0, -1).join("/");
const dbUrl = `${baseUrl}/${dbName}`;

const State = Annotation.Root({
  messages: Annotation<BaseMessage[], Messages>({
    reducer: messagesStateReducer,
    default: () => [],
  }),
  notes: Annotation<string[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
});

/** left and right in parallel, then a reply that asks for approval if `ask`. */
function chatGraph(saver: PostgresSaver, { ask = false } = {}) {
  const note = (name: string) => () => ({ notes: [name] });
  return new StateGraph(State)
    .addNode("left", note("left"))
    .addNode("right", note("right"))
    .addNode("reply", (state) => {
      const n = state.messages.length;
      const answer = ask ? interrupt<string, string>("approve?") : "ok";
      return {
        messages: [new AIMessage({ id: `reply-${n}`, content: `${answer} ${n}` })],
      };
    })
    .addEdge(START, "left")
    .addEdge(START, "right")
    .addEdge(["left", "right"], "reply")
    .addEdge("reply", END)
    .compile({ checkpointer: saver });
}

/** A graph whose only state is a messages `DeltaChannel`. */
function deltaGraph(saver: PostgresSaver, snapshotFrequency?: number) {
  const DeltaState = Annotation.Root({
    messages: new DeltaChannel<BaseMessage[], Messages>(messagesDeltaReducer, {
      snapshotFrequency,
    }),
  });
  return new StateGraph(DeltaState)
    .addNode("reply", (state) => ({
      messages: [
        new AIMessage({
          id: `reply-${state.messages.length}`,
          content: `ok ${state.messages.length}`,
        }),
      ],
    }))
    .addEdge(START, "reply")
    .addEdge("reply", END)
    .compile({ checkpointer: saver });
}

/** A parent that runs a subgraph, which asks for approval if `ask`. */
function parentGraph(
  saver: PostgresSaver,
  { ask = false, persistent = false } = {}
) {
  const sub = new StateGraph(State)
    .addNode("count", (state) => {
      const answer = ask ? interrupt<string, string>("approve?") : "ok";
      return {
        notes: [`${answer} call ${state.notes.length + 1}`],
      };
    })
    .addEdge(START, "count")
    .addEdge("count", END)
    .compile(persistent ? { checkpointer: true } : {});
  return new StateGraph(State)
    .addNode("child", sub)
    .addEdge(START, "child")
    .addEdge("child", END)
    .compile({ checkpointer: saver });
}

describe("PostgresSaver.prune with real graphs", () => {
  let saver: PostgresSaver;
  let pool: pg.Pool;

  const config = (threadId: string, durability?: "sync" | "async" | "exit") => ({
    configurable: { thread_id: threadId },
    ...(durability && { durability }),
  });

  const checkpointIds = async (threadId: string, ns = "") =>
    (
      await pool.query<{ checkpoint_id: string }>(
        "SELECT checkpoint_id FROM checkpoints WHERE thread_id = $1 AND checkpoint_ns = $2 ORDER BY checkpoint_id",
        [threadId, ns]
      )
    ).rows.map((row) => row.checkpoint_id);

  const namespaces = async (threadId: string) =>
    (
      await pool.query<{ checkpoint_ns: string }>(
        "SELECT DISTINCT checkpoint_ns FROM checkpoints WHERE thread_id = $1 ORDER BY 1",
        [threadId]
      )
    ).rows.map((row) => row.checkpoint_ns);

  /** The snapshot as it reads once the pruned parent links are gone. */
  const parentless = <T extends { parentConfig?: unknown }>(snapshot: T) => ({
    ...snapshot,
    parentConfig: undefined,
  });

  beforeAll(async () => {
    // The `int` vitest mode does not load the unit setup file, so the
    // AsyncLocalStorage singleton that `interrupt()` relies on must be
    // initialized explicitly.
    initializeAsyncLocalStorageSingleton();
    const admin = new Pool({ connectionString: TEST_POSTGRES_URL });
    try {
      await admin.query(`CREATE DATABASE ${dbName}`);
    } finally {
      await admin.end();
    }
    saver = PostgresSaver.fromConnString(dbUrl);
    await saver.setup();
    pool = new Pool({ connectionString: dbUrl });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await saver?.end();
    const admin = new Pool({ connectionString: TEST_POSTGRES_URL });
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }, 60_000);

  for (const durability of ["sync", "async", "exit"] as const) {
    it(`keeps the state, and the thread runs on like its twin (durability=${durability})`, async () => {
      const graph = chatGraph(saver);
      const [pruned, twin] = [`pruned-${durability}`, `twin-${durability}`];
      for (let i = 0; i < 3; i += 1) {
        for (const threadId of [pruned, twin]) {
          await graph.invoke(
            { messages: [human(i)] },
            config(threadId, durability)
          );
        }
      }
      const before = await graph.getState(config(pruned));
      expect((await checkpointIds(pruned)).length).toBeGreaterThan(1);

      await saver.prune([pruned]);

      expect(await checkpointIds(pruned)).toEqual([
        before.config.configurable?.checkpoint_id,
      ]);
      expect(await graph.getState(config(pruned))).toEqual(parentless(before));
      for (const threadId of [pruned, twin]) {
        await graph.invoke(
          { messages: [human(3)] },
          config(threadId, durability)
        );
      }
      expect((await graph.getState(config(pruned))).values).toEqual(
        (await graph.getState(config(twin))).values
      );
    });
  }

  it("keeps a pending interrupt resumable", async () => {
    const graph = chatGraph(saver, { ask: true });
    for (const threadId of ["ask-pruned", "ask-twin"]) {
      for (let i = 0; i < 2; i += 1) {
        await graph.invoke({ messages: [human(i)] }, config(threadId));
        await graph.invoke(new Command({ resume: `yes ${i}` }), config(threadId));
      }
      await graph.invoke({ messages: [human(2)] }, config(threadId));
    }
    const before = await graph.getState(config("ask-pruned"));
    expect(before.tasks.some((task) => task.interrupts.length > 0)).toBe(true);

    await saver.prune(["ask-pruned"]);

    expect(await graph.getState(config("ask-pruned"))).toEqual(
      parentless(before)
    );
    for (const threadId of ["ask-pruned", "ask-twin"]) {
      await graph.invoke(new Command({ resume: "yes 2" }), config(threadId));
    }
    expect(
      (await graph.getState(config("ask-pruned"))).values
    ).toEqual((await graph.getState(config("ask-twin"))).values);
    expect(contents((await graph.getState(config("ask-pruned"))).values)).toContain(
      "yes 2 5"
    );
  });

  it("keeps an interrupted subgraph resumable", async () => {
    const graph = parentGraph(saver, { ask: true });
    for (const threadId of ["sub-pruned", "sub-twin"]) {
      await graph.invoke({ messages: [human(0)] }, config(threadId));
    }
    expect(
      (await namespaces("sub-pruned")).some((ns) => ns.startsWith("child:"))
    ).toBe(true);

    await saver.prune(["sub-pruned"]);

    expect(
      (await namespaces("sub-pruned")).some((ns) => ns.startsWith("child:"))
    ).toBe(true);
    for (const threadId of ["sub-pruned", "sub-twin"]) {
      await graph.invoke(new Command({ resume: "yes" }), config(threadId));
    }
    const prunedState = await graph.getState(config("sub-pruned"));
    expect(prunedState.values).toEqual(
      (await graph.getState(config("sub-twin"))).values
    );
    expect(prunedState.values.notes).toEqual(["yes call 1"]);
  });

  it("deletes finished subgraph calls but keeps a checkpointer: true subgraph", async () => {
    const graph = parentGraph(saver);
    const persistent = parentGraph(saver, { persistent: true });
    for (let i = 0; i < 3; i += 1) {
      await graph.invoke({ messages: [human(i)] }, config("calls"));
      await persistent.invoke({ messages: [human(i)] }, config("persistent"));
      await persistent.invoke({ messages: [human(i)] }, config("persistent-twin"));
    }
    expect((await namespaces("calls")).length).toBeGreaterThan(1);
    expect(await namespaces("persistent")).toContain("child");

    await saver.prune(["calls", "persistent"]);

    expect(await namespaces("calls")).toEqual([""]);
    expect(await namespaces("persistent")).toContain("child");
    expect((await checkpointIds("persistent", "child")).length).toBe(1);
    // The state is intact and the thread keeps running like its twin.
    for (const threadId of ["persistent", "persistent-twin"]) {
      await persistent.invoke({ messages: [human(3)] }, config(threadId));
    }
    expect((await persistent.getState(config("persistent"))).values).toEqual(
      (await persistent.getState(config("persistent-twin"))).values
    );
  });

  // The saver tests write the metadata by hand. These ones check that what the
  // runtime writes for a real DeltaChannel is enough to refuse it, after one
  // turn as well as after several, and after a snapshot.
  for (const [turns, snapshotFrequency] of [
    [1, undefined],
    [3, undefined],
    [6, 2],
  ] as const) {
    it(`refuses a batch with a DeltaChannel thread (${turns} turns, snapshots every ${snapshotFrequency ?? "default"})`, async () => {
      const ordinaryId = `ordinary-${turns}`;
      const deltaId = `delta-${turns}`;
      const ordinary = chatGraph(saver);
      const delta = deltaGraph(saver, snapshotFrequency);
      for (let i = 0; i < turns; i += 1) {
        await ordinary.invoke({ messages: [human(i)] }, config(ordinaryId));
        await delta.invoke({ messages: [human(i)] }, config(deltaId));
      }
      const before = [await checkpointIds(ordinaryId), await checkpointIds(deltaId)];
      const deltaBefore = await delta.getState(config(deltaId));

      const error = await saver.prune([ordinaryId, deltaId]).catch((e) => e);

      expect(error).toBeInstanceOf(DeltaChannelPruneError);
      expect(error.threadIds).toEqual([deltaId]);
      expect([await checkpointIds(ordinaryId), await checkpointIds(deltaId)]).toEqual(
        before
      );
      expect(await delta.getState(config(deltaId))).toEqual(deltaBefore);
    });
  }
});
