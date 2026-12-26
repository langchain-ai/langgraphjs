import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { emptyCheckpoint, uuid6 } from "@langchain/langgraph-checkpoint";
import { RedisSaver } from "../index.js";
import { ShallowRedisSaver } from "../shallow.js";
import { createRedisContainer } from "./redis-container.js";

type Client = Awaited<ReturnType<typeof createRedisContainer>>["client"];

// A Slack channel and one of its threads: the second id starts with the
// first one followed by ":", which `*` in a KEYS pattern also matches.
const PARENT = "slack:C123";
const CHILD = "slack:C123:T456";

/** Two checkpoints with pending writes on the root namespace, one on a subgraph's. */
async function fillThread(saver: RedisSaver | ShallowRedisSaver, threadId: string) {
  let step = 0;
  for (const ns of ["", "inner:task-1"]) {
    let config = { configurable: { thread_id: threadId, checkpoint_ns: ns } };
    for (let i = 0; i < 2; i += 1) {
      step += 1;
      config = (await saver.put(
        config,
        {
          ...emptyCheckpoint(),
          id: uuid6(step),
          channel_values: { messages: `${threadId} ${ns} ${i}` },
          channel_versions: { messages: step },
        },
        { source: "loop", step, parents: {} },
        { messages: step }
      )) as typeof config;
      await saver.putWrites(config, [["messages", `write ${i}`]], `task-${i}`);
    }
  }
}

/** Every key whose JSON document, or (for sorted sets) whose members, belong to `threadId`. */
async function keysOf(client: Client, threadId: string): Promise<string[]> {
  const owned: string[] = [];
  for (const key of await client.keys("*")) {
    const type = await client.type(key);
    if (type === "zset") {
      const [member] = await client.zRange(key, 0, 0);
      const doc = member ? ((await client.json.get(member)) as any) : null;
      if (doc?.thread_id === threadId) owned.push(key);
    } else if (type === "ReJSON-RL") {
      if (((await client.json.get(key)) as any)?.thread_id === threadId) {
        owned.push(key);
      }
    }
  }
  return owned.sort();
}

describe.each([
  ["RedisSaver", (client: Client) => new RedisSaver(client)],
  ["ShallowRedisSaver", (client: Client) => new ShallowRedisSaver(client)],
])("%s.deleteThread with thread ids that share a prefix", (_name, makeSaver) => {
  let container: Awaited<ReturnType<typeof createRedisContainer>>;

  beforeAll(async () => {
    container = await createRedisContainer();
  }, 120_000);

  afterAll(async () => {
    await container?.cleanup();
  });

  beforeEach(async () => {
    await container.client.flushAll();
    const saver = makeSaver(container.client);
    await fillThread(saver, PARENT);
    await fillThread(saver, CHILD);
  });

  it.each([
    [PARENT, CHILD],
    [CHILD, PARENT],
  ])("deleting %s leaves %s untouched", async (deleted, kept) => {
    const { client } = container;
    const saver = makeSaver(client);
    const keptBefore = await keysOf(client, kept);
    expect(await keysOf(client, deleted)).not.toHaveLength(0);
    expect(keptBefore).not.toHaveLength(0);

    await saver.deleteThread(deleted);

    expect(await keysOf(client, deleted)).toEqual([]);
    expect(await keysOf(client, kept)).toEqual(keptBefore);
    // Nothing else is left behind: only the kept thread's keys remain.
    expect((await client.keys("*")).sort()).toEqual(keptBefore);
    // And the kept thread still loads.
    const tuple = await saver.getTuple({
      configurable: { thread_id: kept, checkpoint_ns: "" },
    });
    expect(tuple?.checkpoint.channel_values.messages).toBe(`${kept}  1`);
  });
});
