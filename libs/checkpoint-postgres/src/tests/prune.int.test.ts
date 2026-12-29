/* eslint-disable no-process-env */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type {
  ChannelVersions,
  CheckpointMetadata,
} from "@langchain/langgraph-checkpoint";
import {
  DeltaSnapshot,
  emptyCheckpoint,
  TASKS,
  uuid6,
} from "@langchain/langgraph-checkpoint";
import type { RunnableConfig } from "@langchain/core/runnables";
import pg from "pg";
import { PostgresSaver } from "../index.js";
import {
  getDeltaStage1SQL,
  getPruneSQLStatements,
  getTablesWithSchema,
} from "../sql.js";

const { Pool } = pg;

const { TEST_POSTGRES_URL } = process.env;
if (!TEST_POSTGRES_URL) {
  throw new Error("TEST_POSTGRES_URL environment variable is required");
}

const SQL = getPruneSQLStatements("public");

/** What a checkpoint holds for the DeltaChannels, each named by one letter. */
type DeltaStep = {
  /** Channels it stores a value of. */
  stores?: string;
  /** Channels with a write on it, which moves their version on the next one. */
  writes?: string;
  /** Channels whose version moves with no write stored. */
  moves?: string;
  /** DeltaChannels its update counters name. */
  counts?: string;
};

type Rows = {
  checkpoints: [string, string][];
  writes: [string, string][];
  blobs: [string, string, string][];
};

const EMPTY_ROWS: Rows = { checkpoints: [], writes: [], blobs: [] };

describe("PostgresSaver.prune", () => {
  const dbName = `lg_prune_db_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const baseUrl = TEST_POSTGRES_URL.split("/").slice(0, -1).join("/");
  const dbUrl = `${baseUrl}/${dbName}`;
  const savers: PostgresSaver[] = [];
  let saver: PostgresSaver;
  let pool: pg.Pool;

  const newSaver = (schema = "public") => {
    const created = PostgresSaver.fromConnString(dbUrl, { schema });
    savers.push(created);
    return created;
  };

  beforeAll(async () => {
    const admin = new Pool({ connectionString: TEST_POSTGRES_URL });
    try {
      await admin.query(`CREATE DATABASE ${dbName}`);
    } finally {
      await admin.end();
    }
    saver = newSaver();
    await saver.setup();
    pool = new Pool({ connectionString: dbUrl });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await pool.end();
    await Promise.all(savers.map((s) => s.end()));
    const admin = new Pool({ connectionString: TEST_POSTGRES_URL });
    try {
      // Without FORCE it waits for the connections still closing.
      await admin.query(`DROP DATABASE ${dbName}`);
    } finally {
      await admin.end();
    }
  });

  const rowsOf = async (threadId: string, schema = "public"): Promise<Rows> => {
    const tables = getTablesWithSchema(schema);
    const select = async (sql: string) =>
      (
        await pool.query<Record<string, string>>(sql, [threadId])
      ).rows.map((row) => Object.values(row));
    return {
      checkpoints: (await select(
        `SELECT checkpoint_ns, checkpoint_id FROM ${tables.checkpoints} WHERE thread_id = $1 ORDER BY 1, 2`
      )) as Rows["checkpoints"],
      writes: (await select(
        `SELECT checkpoint_ns, checkpoint_id FROM ${tables.checkpoint_writes} WHERE thread_id = $1 ORDER BY 1, 2, task_id, idx`
      )) as Rows["writes"],
      blobs: (await select(
        `SELECT checkpoint_ns, channel, version FROM ${tables.checkpoint_blobs} WHERE thread_id = $1 ORDER BY 1, 2, 3`
      )) as Rows["blobs"],
    };
  };

  type PutOptions = {
    ns?: string;
    metadata?: Record<string, unknown>;
    v?: number;
    checkpointId?: string;
    target?: PostgresSaver;
    /** Channels whose version moved with nothing stored at it. */
    moved?: string[];
  };

  const put = async (
    threadId: string,
    parent: RunnableConfig | undefined,
    step: number,
    values: Record<string, unknown>,
    versions: ChannelVersions,
    options: PutOptions = {}
  ): Promise<RunnableConfig> => {
    const config: RunnableConfig = {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: options.ns ?? "",
        ...(parent && {
          checkpoint_id: parent.configurable?.checkpoint_id,
        }),
      },
    };
    const checkpoint = emptyCheckpoint();
    checkpoint.v = options.v ?? 4;
    checkpoint.id = options.checkpointId ?? uuid6(step);
    checkpoint.channel_values = values;
    checkpoint.channel_versions = versions;
    const newVersions = Object.fromEntries(
      [...Object.keys(values), ...(options.moved ?? [])].map((key) => [
        key,
        versions[key],
      ])
    );
    return (options.target ?? saver).put(
      config,
      checkpoint,
      {
        source: "loop",
        step,
        parents: {},
        ...options.metadata,
      } as CheckpointMetadata,
      newVersions
    );
  };

  const putWrites = (
    config: RunnableConfig,
    writes: [string, unknown][],
    target: PostgresSaver = saver
  ) => target.putWrites(config, writes, crypto.randomUUID());

  const threeCheckpoints = async (
    threadId: string,
    options: Pick<PutOptions, "ns" | "metadata"> = {}
  ) => {
    let parent: RunnableConfig | undefined;
    const steps: [Record<string, unknown>, ChannelVersions][] = [
      [{ a: [1], s: ["shared"] }, { a: "1", s: "1" }],
      [{ a: [1, 2] }, { a: "2", s: "1" }],
      [{ a: [1, 2, 3] }, { a: "3", s: "1" }],
    ];
    for (const [step, [values, versions]] of steps.entries()) {
      parent = await put(threadId, parent, step, values, versions, options);
      await putWrites(parent, [["a", step]]);
    }
    return parent as RunnableConfig;
  };

  const idOf = (config: RunnableConfig) =>
    config.configurable?.checkpoint_id as string;

  const newThread = () => crypto.randomUUID();

  /**
   * A chain of checkpoints that use the DeltaChannels `a`, `b` and `c`, the last
   * one saved by `updateState`. The first one names them all and the last one
   * only `c`. With `counts`, each names those instead, and a step without them is
   * an `updateState` before `@langchain/langgraph` 1.5.0, which named none.
   */
  const deltaThread = async (
    threadId: string,
    steps: DeltaStep[],
    options: PutOptions & { parent?: RunnableConfig } = {}
  ): Promise<RunnableConfig[]> => {
    const configs: RunnableConfig[] = [];
    const versions: Record<string, number> = {};
    const last = steps.length - 1;
    const counts = steps.some((step) => step.counts !== undefined)
      ? steps.map((step) => step.counts)
      : steps.map((_, i) => (i === 0 ? "abc" : i === last ? "c" : ""));
    const metadataOf = (step: number) => ({
      source: step === last || counts[step] === undefined ? "update" : "loop",
      delta_writes_versioned: true,
      ...(counts[step] && {
        counters_since_delta_snapshot: Object.fromEntries(
          [...counts[step]].map((ch) => [ch, [2, 5]])
        ),
      }),
    });
    for (const [step, { stores = "", writes = "", moves = "" }] of steps.entries()) {
      const moved = [...(steps[step - 1]?.writes ?? ""), ...moves];
      for (const ch of new Set([...moved, ...stores])) {
        versions[ch] = (versions[ch] ?? 0) + 1;
      }
      const config = await put(
        threadId,
        configs.at(-1) ?? options.parent,
        step,
        Object.fromEntries(
          [...stores].map((ch) => [ch, new DeltaSnapshot([`${ch} at ${step}`])])
        ),
        { ...versions },
        {
          moved: moved.filter((ch) => !stores.includes(ch)),
          metadata: metadataOf(step),
          ...options,
        }
      );
      if (writes) {
        await putWrites(
          config,
          [...writes].map((ch) => [ch, `${ch} ${step}`])
        );
      }
      configs.push(config);
    }
    return configs;
  };

  /** The DeltaChannels as a graph reads them: stored there, or rebuilt. */
  const readDelta = async (config: RunnableConfig) => ({
    ...(await saver.getDeltaChannelHistory({ config, channels: ["a", "b", "c"] })),
    ...(await saver.getTuple(config))?.checkpoint.channel_values,
  });

  /** Stores values in the checkpoint itself, as langgraph (Python) does some. */
  const inline = (config: RunnableConfig, values: Record<string, unknown>) =>
    pool.query(
      `UPDATE checkpoints SET checkpoint = jsonb_set(checkpoint, '{channel_values}', $2) WHERE checkpoint_id = $1`,
      [idOf(config), JSON.stringify(values)]
    );

  /** The thread's checkpoint rows, newest first. `xmin` changes with a row. */
  const checkpointRows = async (threadId: string) =>
    (
      await pool.query<{
        xmin: string;
        checkpoint_id: string;
        parent_checkpoint_id: string | null;
        metadata: CheckpointMetadata;
      }>(
        "SELECT xmin::text, * FROM checkpoints WHERE thread_id = $1 ORDER BY checkpoint_id DESC",
        [threadId]
      )
    ).rows;

  /** Checks that these checkpoints are all that is left, linked in this order. */
  const expectChain = async (threadId: string, configs: RunnableConfig[]) => {
    const ids = configs.map(idOf);
    const parents = (await checkpointRows(threadId)).map((row) => [
      row.checkpoint_id,
      row.parent_checkpoint_id,
    ]);
    expect(Object.fromEntries(parents)).toEqual(
      Object.fromEntries(ids.map((id, i) => [id, ids[i + 1] ?? null]))
    );
  };

  /**
   * Runs `action` once the first run of `sql` finishes, on the pool's own
   * queries and on those of the clients it hands out.
   */
  const runOnceAfter = (
    target: PostgresSaver,
    sql: string,
    action: () => Promise<void>
  ) => {
    const targetPool = target["pool"];
    let ran = false;
    const after = async (text: unknown) => {
      if (text !== sql || ran) return;
      ran = true;
      await action();
    };
    const query = targetPool.query.bind(targetPool) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    vi.spyOn(targetPool, "query").mockImplementation((async (
      ...args: unknown[]
    ) => {
      const result = await query(...args);
      await after(args[0]);
      return result;
    }) as never);
    const connect = targetPool.connect.bind(targetPool) as (
      callback?: unknown
    ) => Promise<pg.PoolClient>;
    vi.spyOn(targetPool, "connect").mockImplementation((async (
      callback?: unknown
    ) => {
      // `pool.query` connects with a callback and is hooked above.
      if (callback) return connect(callback);
      const client = await connect();
      return new Proxy(client, {
        get(clientTarget, prop) {
          const value = Reflect.get(clientTarget, prop);
          if (prop !== "query") {
            return typeof value === "function"
              ? value.bind(clientTarget)
              : value;
          }
          return async (...args: unknown[]) => {
            const result = await (value as (...a: unknown[]) => unknown).apply(
              clientTarget,
              args
            );
            await after(args[0]);
            return result;
          };
        },
      });
    }) as never);
  };

  it("keeps each namespace's head with its writes and blobs", async () => {
    const threadId = newThread();
    const otherId = newThread();
    const heads: Record<string, RunnableConfig> = {};
    for (const ns of ["", "sub:1"]) {
      heads[ns] = await threeCheckpoints(threadId, { ns });
    }
    await threeCheckpoints(otherId);
    const before = {
      "": await saver.getTuple(heads[""]),
      "sub:1": await saver.getTuple(heads["sub:1"]),
    };
    const otherBefore = await rowsOf(otherId);

    await saver.prune([threadId]);

    const rows = await rowsOf(threadId);
    expect(rows.checkpoints).toEqual(
      ["", "sub:1"].map((ns) => [ns, idOf(heads[ns])])
    );
    expect(new Set(rows.writes.map(([ns, id]) => `${ns}/${id}`))).toEqual(
      new Set(rows.checkpoints.map(([ns, id]) => `${ns}/${id}`))
    );
    expect(rows.blobs).toEqual(
      ["", "sub:1"].flatMap((ns) => [
        [ns, "a", "3"],
        [ns, "s", "1"],
      ])
    );
    for (const ns of ["", "sub:1"] as const) {
      expect(await saver.getTuple(heads[ns])).toEqual({
        ...before[ns],
        parentConfig: undefined,
      });
    }
    expect(await rowsOf(otherId)).toEqual(otherBefore);
  });

  it("keeps the latest checkpoint by default and with an empty options object", async () => {
    const [first, second] = [newThread(), newThread()];
    const firstHead = await threeCheckpoints(first);
    const secondHead = await threeCheckpoints(second);

    await saver.prune([first]);
    await saver.prune([second], { strategy: "keep_latest" });

    expect((await rowsOf(first)).checkpoints).toEqual([["", idOf(firstHead)]]);
    expect((await rowsOf(second)).checkpoints).toEqual([
      ["", idOf(secondHead)],
    ]);
  });

  it("prunes the schema the saver was given", async () => {
    const schema = "prune_custom_schema";
    const custom = newSaver(schema);
    await custom.setup();
    const threadId = newThread();
    let parent: RunnableConfig | undefined;
    for (let step = 0; step < 3; step += 1) {
      parent = await put(
        threadId,
        parent,
        step,
        { a: [step] },
        { a: String(step + 1) },
        { target: custom }
      );
    }

    await custom.prune([threadId]);

    expect(await rowsOf(threadId, schema)).toEqual({
      checkpoints: [["", idOf(parent as RunnableConfig)]],
      writes: [],
      blobs: [["", "a", "3"]],
    });
  });

  it.each<{
    keeps: string;
    steps: DeltaStep[];
    kept: number[];
    names?: string;
  }>([
    {
      keeps: "the last snapshot and the writes since",
      steps: [
        { stores: "a", writes: "a" },
        { stores: "a", writes: "a" },
        {},
        { writes: "a" },
        {},
        {},
      ],
      kept: [5, 3, 1],
    },
    {
      keeps: "every write without a snapshot",
      steps: [{}, { writes: "a" }, {}, { writes: "a" }, {}],
      kept: [4, 3, 1],
    },
    {
      keeps: "nothing older when the head holds the snapshot",
      steps: [{ writes: "a" }, { stores: "a", writes: "a" }, { stores: "a" }],
      kept: [2],
    },
    {
      keeps: "each channel's own history",
      steps: [
        { writes: "ab" },
        { stores: "b", writes: "b" },
        {},
        { stores: "a", writes: "a" },
        {},
        {},
      ],
      kept: [5, 3, 1],
    },
    {
      keeps: "a snapshot with no write since",
      steps: [{ writes: "a" }, { stores: "a" }, { moves: "a" }, {}],
      kept: [3, 1],
    },
    {
      keeps: "all since the last run when nothing names the channel",
      steps: [
        { counts: "", writes: "a" },
        { counts: "", stores: "a", writes: "a" },
        {},
        { writes: "a" },
        {},
      ],
      kept: [4, 3, 2, 1],
      names: "",
    },
    {
      keeps: "all since the last run when only another channel is named",
      steps: [
        { counts: "b", writes: "ab" },
        { counts: "b", stores: "a", writes: "a" },
        {},
        {},
      ],
      kept: [3, 2, 1, 0],
      names: "b",
    },
  ])("keeps $keeps", async ({ steps, kept, names = "abc" }) => {
    const threadId = newThread();
    const configs = await deltaThread(threadId, steps);
    const head = configs[steps.length - 1];
    const before = await readDelta(head);

    await saver.prune([threadId]);

    await expectChain(threadId, kept.map((i) => configs[i]));
    expect(await readDelta(head)).toEqual(before);
    // The checkpoint that named the channels may be gone, but not their names.
    const rows = await checkpointRows(threadId);
    const counters = rows.map((r) => r.metadata.counters_since_delta_snapshot);
    expect(new Set(counters.flatMap((c) => Object.keys(c ?? {})))).toEqual(
      new Set(names)
    );
    if (names === "abc") expect(counters[0]).toMatchObject({ c: [2, 5] });
    await saver.prune([threadId]);
    expect(await checkpointRows(threadId)).toEqual(rows);
  });

  it.each<[string, (configs: RunnableConfig[]) => string]>([
    ["a parent that was never saved", () => newThread()],
    ["a loop of parent links", (configs) => idOf(configs[2])],
  ])("ends a DeltaChannel's history at %s", async (_name, parentOfFirst) => {
    const threadId = newThread();
    const configs = await deltaThread(threadId, [{}, { writes: "a" }, {}, {}]);
    await pool.query(
      "UPDATE checkpoints SET parent_checkpoint_id = $2 WHERE checkpoint_id = $1",
      [idOf(configs[0]), parentOfFirst(configs)]
    );

    await saver.prune([threadId]);

    await expectChain(threadId, [configs[3], configs[1]]);
  });

  it("keeps only the head's branch of a DeltaChannel thread", async () => {
    const threadId = newThread();
    const trunk = await deltaThread(threadId, [
      { writes: "a" },
      { writes: "a" },
      { writes: "a" },
    ]);
    const branch = await deltaThread(threadId, [{}, { writes: "a" }, {}, {}], {
      parent: trunk[1],
    });

    await saver.prune([threadId]);

    await expectChain(threadId, [branch[3], branch[1], trunk[1], trunk[0]]);
  });

  it("finds a DeltaChannel and its snapshot by langgraph (Python)'s marker", async () => {
    const threadId = newThread();
    const configs = await deltaThread(
      threadId,
      [{}, { stores: "a" }, {}, { writes: "a" }, {}, {}],
      { metadata: {} }
    );
    await inline(configs[1], { a: true });
    const before = await readDelta(configs[5]);

    await saver.prune([threadId]);

    // 2 and 3 have the snapshot's version too, but not its marker.
    await expectChain(threadId, [configs[5], configs[3], configs[1]]);
    expect(await readDelta(configs[5])).toEqual(before);
  });

  it.each([0, "", false, null])(
    "ends a DeltaChannel's history at a value stored inline, unless null (%j)",
    async (value) => {
      const threadId = newThread();
      const configs = await deltaThread(threadId, [{ writes: "a" }, {}, {}, {}]);
      await inline(configs[1], { a: value });

      await saver.prune([threadId]);

      await expectChain(threadId, [configs[3], configs[value === null ? 0 : 1]]);
    }
  );

  it("prunes ordinary and DeltaChannel threads in one batch", async () => {
    const [ordinaryId, deltaId] = [newThread(), newThread()];
    const ordinaryHead = await threeCheckpoints(ordinaryId);
    const configs = await deltaThread(deltaId, [{ writes: "a" }, {}, {}]);

    await saver.prune([ordinaryId, deltaId]);

    await expectChain(ordinaryId, [ordinaryHead]);
    await expectChain(deltaId, [configs[2], configs[0]]);
  });

  it("prunes a thread storing a plain true", async () => {
    const threadId = newThread();
    const first = await put(threadId, undefined, 0, { a: [1] }, { a: "1" });
    const head = await put(threadId, first, 1, {}, { flag: "2", a: "1" });
    // A plain `true` value is inlined with no blob behind it, as langgraph
    // (Python) saves it.
    await pool.query(
      `UPDATE checkpoints SET checkpoint = jsonb_set(checkpoint, '{channel_values}', '{"flag": true}') WHERE thread_id = $1`,
      [threadId]
    );
    const before = await saver.getTuple(head);

    await saver.prune([threadId]);

    await expectChain(threadId, [head]);
    expect(await saver.getTuple(head)).toEqual({
      ...before,
      parentConfig: undefined,
    });
  });

  it.each([false, true])(
    "keeps the parent holding a pre-v4 head's sends (DeltaChannel: %s)",
    async (delta) => {
      const threadId = newThread();
      const metadata = delta
        ? { counters_since_delta_snapshot: { a: [1, 1] } }
        : {};
      const first = await put(threadId, undefined, 0, {}, {}, { v: 1, metadata });
      await putWrites(first, [
        [TASKS, "send-1"],
        ["a", 1],
      ]);
      const second = await put(threadId, first, 1, {}, {}, { v: 1 });
      const head = await put(threadId, second, 2, {}, {}, { v: 1 });
      await putWrites(second, [[TASKS, "send-2"]]);

      await saver.prune([threadId]);

      await expectChain(threadId, delta ? [head, second, first] : [head, second]);
      const loaded = await saver.getTuple(head);
      expect(loaded?.checkpoint.channel_values[TASKS]).toEqual(["send-2"]);
    }
  );

  it("deletes every row of the threads with the delete strategy", async () => {
    const [ordinaryId, deltaId, otherId] = [
      newThread(),
      newThread(),
      newThread(),
    ];
    await threeCheckpoints(ordinaryId);
    await deltaThread(deltaId, [{ writes: "a" }, {}]);
    await threeCheckpoints(otherId);
    const otherBefore = await rowsOf(otherId);

    await saver.prune([ordinaryId, deltaId], { strategy: "delete" });

    expect(await rowsOf(ordinaryId)).toEqual(EMPTY_ROWS);
    expect(await rowsOf(deltaId)).toEqual(EMPTY_ROWS);
    expect(await rowsOf(otherId)).toEqual(otherBefore);
  });

  it("changes nothing for an unknown strategy", async () => {
    const threadId = newThread();
    await threeCheckpoints(threadId);
    const before = await rowsOf(threadId);

    await expect(
      saver.prune([threadId], { strategy: "keep_all" as never })
    ).rejects.toThrow("keep_all");

    expect(await rowsOf(threadId)).toEqual(before);
  });

  it("changes nothing for an empty list", async () => {
    const threadId = newThread();
    await threeCheckpoints(threadId);
    const before = await rowsOf(threadId);

    await saver.prune([]);
    await saver.prune([], { strategy: "delete" });

    expect(await rowsOf(threadId)).toEqual(before);
  });

  it.each(["keep_latest", "delete"] as const)(
    "rejects a single thread id string with %s",
    async (strategy) => {
      const ids = ["ab", "a", "b"].map((id) => `${newThread()}-${id}`);
      for (const id of ids) await threeCheckpoints(id);
      const before = await Promise.all(ids.map((id) => rowsOf(id)));

      await expect(
        saver.prune(ids[0] as unknown as string[], { strategy })
      ).rejects.toThrow(TypeError);

      expect(await Promise.all(ids.map((id) => rowsOf(id)))).toEqual(before);
    }
  );

  it.each([
    ["heads", SQL.HEADS_SQL],
    ["blobs", SQL.REFERENCED_BLOBS_SQL],
  ])(
    "keeps a checkpoint saved while it runs (after the %s read)",
    async (_name, after) => {
      const threadId = newThread();
      const head = await threeCheckpoints(threadId);
      const other = newSaver();
      const saved: RunnableConfig[] = [];
      runOnceAfter(saver, after, async () => {
        saved.push(
          await put(
            threadId,
            head,
            3,
            { a: [1, 2, 3, 4] },
            { a: "4", s: "1" },
            { target: other }
          )
        );
      });

      await saver.prune([threadId]);

      const loaded = await saver.getTuple(saved[0]);
      expect(loaded, "the checkpoint saved during the prune was deleted").toBeDefined();
      expect(loaded?.checkpoint.channel_values).toEqual({
        a: [1, 2, 3, 4],
        s: ["shared"],
      });
      expect(idOf(loaded?.parentConfig as RunnableConfig)).toBe(idOf(head));
    }
  );

  it.each([
    ["heads", SQL.HEADS_SQL],
    ["chain", SQL.CHAIN_SQL],
  ])(
    "keeps the history of a DeltaChannel checkpoint saved while it runs (after the %s read)",
    async (_name, after) => {
      const threadId = newThread();
      const configs = await deltaThread(threadId, [{ writes: "a" }, {}, { writes: "a" }]);
      const other = newSaver();
      const saved: RunnableConfig[] = [];
      runOnceAfter(saver, after, async () => {
        saved.push(await put(threadId, configs[2], 3, {}, { a: "2" }, { target: other }));
      });

      await saver.prune([threadId]);

      await expectChain(threadId, [saved[0], configs[2], configs[0]]);
      const { a } = await saver.getDeltaChannelHistory({
        config: saved[0],
        channels: ["a"],
      });
      expect(a.writes.map(([, , value]) => value)).toEqual(["a 0", "a 2"]);
    }
  );

  it("keeps the history of a thread's first DeltaChannel checkpoint, saved while it runs", async () => {
    const threadId = newThread();
    const head = await threeCheckpoints(threadId);
    const other = newSaver();
    const saved: RunnableConfig[] = [];
    runOnceAfter(saver, SQL.DELTA_CHANNELS_SQL, async () => {
      saved.push(
        await put(
          threadId,
          head,
          3,
          {},
          { a: "4", s: "1" },
          {
            target: other,
            metadata: { counters_since_delta_snapshot: { a: [1, 1] } },
          }
        )
      );
    });

    await saver.prune([threadId]);

    await expectChain(threadId, [saved[0], head]);
    const history = await saver.getDeltaChannelHistory({
      config: saved[0],
      channels: ["a"],
    });
    expect(history.a.seed).toEqual([1, 2, 3]);
    expect(history.a.writes.map(([, , value]) => value)).toEqual([2]);
  });

  it("commits between two pages of a history read without breaking it", async () => {
    const threadId = newThread();
    const configs = await deltaThread(
      threadId,
      Array.from({ length: 1100 }, (_, i) => (i % 500 === 0 ? { writes: "a" } : {}))
    );
    const head = configs[1099];
    const before = await readDelta(head);
    const reader = newSaver();
    runOnceAfter(reader, getDeltaStage1SQL("public", 1, true), () =>
      saver.prune([threadId])
    );

    const history = await reader.getDeltaChannelHistory({
      config: head,
      channels: ["a"],
    });

    expect(history.a).toEqual(before.a);
    await expectChain(threadId, [head, configs[1000], configs[500], configs[0]]);
  });

  it("commits between any two queries of a history read without breaking it", async () => {
    let nth = 0;
    let queries: number;
    do {
      nth += 1;
      queries = 0;
      const threadId = newThread();
      const configs = await deltaThread(threadId, [
        { writes: "a" },
        {},
        { writes: "a" },
        {},
        {},
      ]);
      // The oldest parent is missing, so the first page can't end the walk.
      await pool.query(
        "UPDATE checkpoints SET parent_checkpoint_id = $2 WHERE checkpoint_id = $1",
        [idOf(configs[0]), newThread()]
      );
      const reader = newSaver();
      const query = reader["pool"].query.bind(reader["pool"]) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      vi.spyOn(reader["pool"], "query").mockImplementation((async (
        ...args: unknown[]
      ) => {
        const result = await query(...args);
        queries += 1;
        if (queries === nth) await saver.prune([threadId]);
        return result;
      }) as never);

      const { a } = await reader.getDeltaChannelHistory({
        config: configs[4],
        channels: ["a"],
      });

      expect(a.writes.map(([, , value]) => value)).toEqual(["a 0", "a 2"]);
      if (queries >= nth) {
        await expectChain(threadId, [configs[4], configs[2], configs[0]]);
      }
    } while (queries >= nth);
    // A page, then every checkpoint, then the writes.
    expect(queries).toBe(3);
  });

  it("deletes a subgraph call with the checkpoint it started from", async () => {
    const threadId = newThread();
    // `older` stays as the head's DeltaChannel history, its call doesn't.
    const [older, head] = await deltaThread(threadId, [{ writes: "a" }, {}]);
    const startedFrom: Record<string, string> = {
      "finished:1": idOf(older),
      "interrupted:2": idOf(head),
      "running:3": uuid6(2),
      checkpointer_true: idOf(older),
    };
    for (const [ns, root] of Object.entries(startedFrom)) {
      await threeCheckpoints(threadId, { ns, metadata: { parents: { "": root } } });
    }

    await saver.prune([threadId]);

    const rows = await rowsOf(threadId);
    const left = new Set(["", "interrupted:2", "running:3", "checkpointer_true"]);
    for (const list of [rows.checkpoints, rows.writes, rows.blobs]) {
      expect(new Set(list.map(([ns]) => ns))).toEqual(left);
    }
    // Two in the root, and only the latest of each subgraph.
    expect(rows.checkpoints).toHaveLength(5);
  });

  it("keeps a checkpoint saved meanwhile, whatever its id", async () => {
    const threadId = newThread();
    const head = await threeCheckpoints(threadId);
    const lowerId = `0${idOf(head).slice(1)}`;
    const other = newSaver();
    const saved: RunnableConfig[] = [];
    runOnceAfter(saver, SQL.HEADS_SQL, async () => {
      const child = await put(
        threadId,
        head,
        3,
        { a: [1, 2, 3, 4] },
        { a: "4", s: "1" },
        { target: other, checkpointId: lowerId }
      );
      await putWrites(child, [["a", 4]], other);
      saved.push(child);
    });

    await saver.prune([threadId]);

    const loaded = await saver.getTuple(saved[0]);
    expect(loaded, "the checkpoint saved during the prune was deleted").toBeDefined();
    expect(loaded?.checkpoint.channel_values).toEqual({
      a: [1, 2, 3, 4],
      s: ["shared"],
    });
    expect(loaded?.pendingWrites?.map(([, , value]) => value)).toEqual([4]);
  });

  it("keeps writes saved before their checkpoint", async () => {
    const threadId = newThread();
    const head = await threeCheckpoints(threadId);
    const nextId = uuid6(3);
    const nextConfig: RunnableConfig = {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: "",
        checkpoint_id: nextId,
      },
    };
    await putWrites(nextConfig, [["a", 4]]);

    await saver.prune([threadId]);
    await put(threadId, head, 3, {}, { a: "3", s: "1" }, { checkpointId: nextId });

    const loaded = await saver.getTuple(nextConfig);
    expect(loaded?.pendingWrites?.map(([, , value]) => value)).toEqual([4]);
  });
});
