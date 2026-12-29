/* eslint-disable no-process-env */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  RemoveMessage,
} from "@langchain/core/messages";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { DeltaChannel } from "../channels/delta.js";
import {
  messagesDeltaReducer,
  messagesStateReducer,
  type Messages,
} from "../graph/messages_reducer.js";
import { Annotation } from "../graph/index.js";
import { StateGraph } from "../graph/state.js";
import { START, END, Command, Overwrite } from "../constants.js";
import { interrupt } from "../interrupt.js";
import type { StateSnapshot } from "../pregel/types.js";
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

/** `State` with DeltaChannels that snapshot after so many updates. */
const deltaState = (messages: number, notes: number) =>
  Annotation.Root({
    messages: new DeltaChannel<BaseMessage[], Messages>(messagesDeltaReducer, {
      snapshotFrequency: messages,
    }),
    notes: new DeltaChannel<string[], string[]>(
      (state, writes) => state.concat(...writes),
      { snapshotFrequency: notes }
    ),
  }) as unknown as typeof State;

/** left and right in parallel, then a reply that asks for approval if `ask`. */
function chatGraph(
  saver: PostgresSaver,
  state: typeof State,
  { ask = false } = {}
) {
  const note = (name: string) => () => ({ notes: [name] });
  return new StateGraph(state)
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

/** A parent that runs a subgraph, which asks for approval if `ask`. */
function parentGraph(
  saver: PostgresSaver,
  state: typeof State,
  { ask = false, persistent = false } = {}
) {
  const sub = new StateGraph(state)
    .addNode("count", ({ notes, messages }) => {
      const answer = ask ? interrupt<string, string>("approve?") : "ok";
      return {
        notes: [`${answer} call ${notes.length + 1} of ${messages.length}`],
      };
    })
    .addEdge(START, "count")
    .addEdge("count", END)
    .compile(persistent ? { checkpointer: true } : {});
  return new StateGraph(state)
    .addNode("child", sub)
    .addEdge(START, "child")
    .addEdge("child", END)
    .compile({ checkpointer: saver });
}

describe.each([
  { kind: "plain reducers", state: State, headOnly: true },
  { kind: "DeltaChannels", state: deltaState(6, 3), headOnly: false },
  // With exit durability, nothing in such a thread names its DeltaChannels.
  { kind: "a snapshot at every write", state: deltaState(1, 1), headOnly: true },
])("PostgresSaver.prune with real graphs ($kind)", ({ state, headOnly }) => {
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

  /** A snapshot without what a prune changes: its parent and zero counters. */
  const comparable = (snapshot: StateSnapshot) => ({
    ...snapshot,
    parentConfig: undefined,
    metadata: {
      ...snapshot.metadata,
      counters_since_delta_snapshot: undefined,
    },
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
      // Without FORCE it waits for the connections still closing.
      await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    } finally {
      await admin.end();
    }
  }, 60_000);

  for (const durability of ["sync", "async", "exit"] as const) {
    it(`keeps the state, and the thread runs on like its twin (durability=${durability})`, async () => {
      const graph = chatGraph(saver, state);
      const [pruned, twin] = [`pruned-${durability}`, `twin-${durability}`];
      const edits: Record<number, unknown> = {
        2: [new AIMessage({ id: "edit", content: "edit" })],
        3: [new RemoveMessage({ id: "hi-0" })],
        4: new Overwrite([human(100)]),
      };
      for (let i = 0; i < 7; i += 1) {
        for (const threadId of [pruned, twin]) {
          await graph.invoke(
            { messages: [human(i)] },
            config(threadId, durability)
          );
          if (i in edits) {
            await graph.updateState(
              config(threadId),
              { messages: edits[i] },
              "reply"
            );
          }
        }
        const before = await graph.getState(config(pruned));
        expect(before.values).toEqual(
          (await graph.getState(config(twin))).values
        );

        await saver.prune([pruned]);

        expect(comparable(await graph.getState(config(pruned)))).toEqual(
          comparable(before)
        );
        if (headOnly) {
          expect(await checkpointIds(pruned)).toEqual([
            before.config.configurable?.checkpoint_id,
          ]);
        }
      }
      expect((await checkpointIds(pruned)).length).toBeLessThan(
        (await checkpointIds(twin)).length
      );
    });
  }

  it.each(["async", "exit"] as const)(
    "keeps a pending interrupt resumable (durability=%s)",
    async (durability) => {
      const graph = chatGraph(saver, state, { ask: true });
      const threads = ["ask-pruned", "ask-twin"].map((name) =>
        config(`${name}-${durability}`, durability)
      );
      for (const thread of threads) {
        for (let i = 0; i < 2; i += 1) {
          await graph.invoke({ messages: [human(i)] }, thread);
          await graph.invoke(new Command({ resume: `yes ${i}` }), thread);
        }
        await graph.invoke({ messages: [human(2)] }, thread);
      }
      const [pruned, twin] = threads;
      const before = await graph.getState(pruned);
      expect(before.tasks.some((task) => task.interrupts.length > 0)).toBe(true);

      await saver.prune([pruned.configurable.thread_id]);

      expect(comparable(await graph.getState(pruned))).toEqual(
        comparable(before)
      );
      for (const thread of threads) {
        await graph.invoke(new Command({ resume: "yes 2" }), thread);
      }
      const { values } = await graph.getState(pruned);
      expect(values).toEqual((await graph.getState(twin)).values);
      expect(contents(values)).toContain("yes 2 5");
    }
  );

  it("keeps an interrupted subgraph resumable", async () => {
    const graph = parentGraph(saver, state, { ask: true });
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
    expect(prunedState.values.notes).toEqual(["yes call 1 of 1"]);
  });

  it("deletes finished subgraph calls but keeps a checkpointer: true subgraph", async () => {
    const graph = parentGraph(saver, state);
    const persistent = parentGraph(saver, state, { persistent: true });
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
    if (headOnly) {
      expect(await checkpointIds("persistent", "child")).toHaveLength(1);
    }
    // The state is intact and the thread keeps running like its twin.
    for (const threadId of ["persistent", "persistent-twin"]) {
      await persistent.invoke({ messages: [human(3)] }, config(threadId));
    }
    expect((await persistent.getState(config("persistent"))).values).toEqual(
      (await persistent.getState(config("persistent-twin"))).values
    );
  });

  // The latest checkpoint then has no counters and no value for the messages:
  // only older ones tell that they were a DeltaChannel.
  it.each(["became a plain reducer", "left the graph"])(
    "keeps a field that %s",
    async (change) => {
      const graph = chatGraph(saver, state);
      const { notes } = State.spec;
      const changed = new StateGraph(
        change === "left the graph"
          ? (Annotation.Root({ notes }) as unknown as typeof State)
          : State
      )
        .addNode("left", () => ({ notes: ["left"] }))
        .addEdge(START, "left")
        .compile({ checkpointer: saver });
      const threads = ["pruned", "twin"].map((name) =>
        config(`${name} ${change}`)
      );
      for (const thread of threads) {
        for (let i = 0; i < 3; i += 1) {
          await graph.invoke({ messages: [human(i)] }, thread);
        }
        // Its write goes on the checkpoint that just stored the messages, which
        // has no counter for them.
        await graph.updateState(thread, { messages: [human(3)] }, "reply");
        await changed.invoke({ notes: ["edit"] }, thread);
      }
      const [pruned, twin] = threads;

      await saver.prune([pruned.configurable.thread_id]);
      await saver.prune([pruned.configurable.thread_id]);

      for (const reader of [changed, graph]) {
        expect((await reader.getState(pruned)).values).toEqual(
          (await reader.getState(twin)).values
        );
      }
      for (const thread of threads) {
        await graph.invoke({ messages: [human(4)] }, thread);
      }
      const { values } = await graph.getState(pruned);
      expect(values).toEqual((await graph.getState(twin)).values);
      expect(contents(values)).toHaveLength(9);
    }
  );
});
