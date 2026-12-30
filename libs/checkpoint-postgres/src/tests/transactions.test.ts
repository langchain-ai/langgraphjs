import { describe, expect, it, vi } from "vitest";
import { emptyCheckpoint, INTERRUPT } from "@langchain/langgraph-checkpoint";
import type pg from "pg";
import { PostgresSaver } from "../index.js";
import { MAX_BATCH_ROWS } from "../sql.js";

const config = {
  configurable: { thread_id: "1", checkpoint_ns: "", checkpoint_id: "1" },
};

// One channel more than `put` saves in a single statement.
const channels = Object.fromEntries(
  Array.from({ length: MAX_BATCH_ROWS + 1 }, (_, i) => [`channel${i}`, 1])
);

describe.each<[string, (saver: PostgresSaver) => Promise<unknown>]>([
  [
    "put",
    (saver) =>
      saver.put(
        config,
        {
          ...emptyCheckpoint(),
          channel_values: channels,
          channel_versions: channels,
        },
        { source: "loop", step: 1, parents: {} },
        channels
      ),
  ],
  ["putWrites", (saver) => saver.putWrites(config, [[INTERRUPT, 1]], "task")],
  ["deleteThread", (saver) => saver.deleteThread("1")],
  ["prune (delete)", (saver) => saver.prune(["1"], { strategy: "delete" })],
  ["prune (keep_latest)", (saver) => saver.prune(["1"])],
])("PostgresSaver.%s, when its transaction fails", (_name, run) => {
  const statementError = new Error("statement failed");

  function createSaver(rollback: () => Promise<void>) {
    const release = vi.fn();
    const query = async (sql: string) => {
      if (sql === "ROLLBACK") return rollback();
      if (!sql.startsWith("BEGIN")) throw statementError;
    };
    const pool = {
      connect: async () => ({ query, release }),
      query: async () => ({ rows: [] }),
    };
    return { saver: new PostgresSaver(pool as unknown as pg.Pool), release };
  }

  it("returns the connection to the pool after a rollback", async () => {
    const { saver, release } = createSaver(async () => {});
    await expect(run(saver)).rejects.toBe(statementError);
    expect(release).toHaveBeenCalledOnce();
    expect(release.mock.calls[0][0]).toBeUndefined();
  });

  it("closes the connection if the rollback fails too", async () => {
    const rollbackError = new Error("Query read timeout");
    const { saver, release } = createSaver(() => Promise.reject(rollbackError));
    const error = await run(saver).catch((e) => e);
    // `release` closes the connection when it is given an error.
    expect(release.mock.calls).toEqual([[rollbackError]]);
    expect(error).toBe(statementError);
  });
});
