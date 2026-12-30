import { describe, expect, it, vi } from "vitest";
import { RedisStore } from "../store.js";

const MISSING_INDEX = [
  "store: no such index", // RediSearch 2.8
  "No such index store", // Redis 8.0
  "SEARCH_INDEX_NOT_FOUND Index not found: store", // Redis 8.12
];

/** A store whose Redis holds one item, with its vector. */
function makeStore() {
  const item = {
    prefix: "users.alice",
    key: "profile",
    value: { phone: "old" },
    created_at: 1,
    updated_at: 1,
  };
  const docs = new Map<string, any>([
    ["store:1", item],
    ["store_vectors:1", { ...item, field_name: "phone", embedding: [1, 0] }],
  ]);
  const ids = () => [...docs.keys()].filter((id) => id.startsWith("store:"));
  const client = {
    ft: {
      search: vi.fn(async (_index: string, _query: string): Promise<any> => {
        const [id] = ids();
        const documents = id ? [{ id, value: docs.get(id) }] : [];
        return { total: ids().length, documents };
      }),
      info: vi.fn(async () => ({})),
    },
    json: {
      get: vi.fn(async (id: string) => docs.get(id) ?? null),
      set: vi.fn(async (id: string, _path: string, doc: unknown) => {
        docs.set(id, doc);
        return "OK";
      }),
    },
    del: vi.fn(async (id: string) => Number(docs.delete(id))),
    expire: vi.fn(async (id: string) => Number(docs.has(id))),
  };
  const store = new RedisStore(client as any, {
    index: { dims: 2 },
    ttl: { defaultTTL: 1 },
  });
  return { client, docs, store };
}

describe("RedisStore when Redis answers a write with an error", () => {
  it.each([
    "Socket closed unexpectedly",
    "SEARCH_TIMEOUT Timeout limit was reached",
    "SEARCH_SYNTAX Syntax error at offset 20 near user",
  ])("throws if the stored item can't be looked up: %s", async (message) => {
    const { client, docs, store } = makeStore();
    const before = [...docs];
    client.ft.search.mockRejectedValue(new Error(message));

    await expect(store.delete(["users", "alice"], "profile")).rejects.toThrow(
      message
    );
    await expect(
      store.put(["users", "alice"], "profile", { phone: "new" })
    ).rejects.toThrow(message);
    expect([...docs]).toEqual(before);
  });

  it.each(MISSING_INDEX)(
    "takes a missing index for nothing stored yet: %s",
    async (message) => {
      const { client, docs, store } = makeStore();
      docs.clear();
      client.ft.search.mockRejectedValue(new Error(message));

      await store.delete(["users", "alice"], "profile");
      await store.put(["users", "alice"], "profile", { phone: "new" });
      expect([...docs.values()].map((doc) => doc.value)).toEqual([
        { phone: "new" },
      ]);
    }
  );

  it("throws if the stored item can't be deleted", async () => {
    const { client, docs, store } = makeStore();
    const message = "READONLY You can't write against a read only replica.";
    client.del.mockRejectedValue(new Error(message));

    await expect(store.delete(["users", "alice"], "profile")).rejects.toThrow(
      message
    );
    expect(docs.has("store:1")).toBe(true);
  });

  it("deletes both the item and its vector when a delete is retried", async () => {
    const { client, docs, store } = makeStore();
    client.del.mockImplementation(async (id: string) => {
      if (id.startsWith("store_vectors:")) {
        throw new Error("Socket closed unexpectedly");
      }
      return Number(docs.delete(id));
    });
    await expect(store.delete(["users", "alice"], "profile")).rejects.toThrow(
      "Socket closed unexpectedly"
    );

    client.del.mockImplementation(async (id: string) =>
      Number(docs.delete(id))
    );
    await store.delete(["users", "alice"], "profile");
    expect([...docs.keys()]).toEqual([]);
  });

  it("throws if the TTL of the item's vector can't be refreshed", async () => {
    const { client, store } = makeStore();
    client.expire.mockImplementation(async (id: string) => {
      if (id.startsWith("store_vectors:")) {
        throw new Error("Socket closed unexpectedly");
      }
      return 1;
    });
    await expect(
      store.get(["users", "alice"], "profile", { refreshTTL: true })
    ).rejects.toThrow("Socket closed unexpectedly");
  });
});

it("RedisStore.delete removes all the copies of an item", async () => {
  const { docs, store } = makeStore();
  for (let i = 2; i <= 250; i++) docs.set(`store:${i}`, docs.get("store:1"));
  await store.delete(["users", "alice"], "profile");
  expect([...docs.keys()]).toEqual([]);
});

describe("RedisStore lookup query", () => {
  it.each([
    [["users", "alice-1"], "(@prefix:(users alice 1)) (@key:{k})"],
    [["users", "user:123"], "(@prefix:(users user 123)) (@key:{k})"],
    // No word to look for: "*" is only valid as a whole query
    [["-"], "(@key:{k})"],
  ])("holds only the words of %j", async (namespace, query) => {
    const { client, store } = makeStore();
    await store.put(namespace, "k", null);
    expect(client.ft.search.mock.calls[0].slice(0, 2)).toEqual([
      "store",
      query,
    ]);
  });
});

describe("RedisStore.getStatistics", () => {
  function failVectorCount(message: string) {
    const { client, store } = makeStore();
    client.ft.search.mockImplementation(async (index: string) => {
      if (index === "store_vectors") throw new Error(message);
      return { total: 0, documents: [] };
    });
    return store.getStatistics();
  }

  it.each(MISSING_INDEX)(
    "counts no vectors without an index: %s",
    async (message) => {
      const stats = await failVectorCount(message);
      expect(stats.vectorDocuments).toBe(0);
    }
  );

  it("throws if the vectors can't be counted", async () => {
    await expect(
      failVectorCount("SEARCH_TIMEOUT Timeout limit was reached")
    ).rejects.toThrow("SEARCH_TIMEOUT");
  });
});
