import { describe, it, expect } from "vitest";
import { RedisSaver } from "../index.js";
import { ShallowRedisSaver } from "../shallow.js";

type Doc = { thread_id: string; checkpoint_ns: string; checkpoint_id: string };

/**
 * A stand-in client: KEYS follows Redis glob rules (`*` also matches `:`),
 * `json.get` returns the fields the saver asks for, and sorted sets have no
 * document. Records what `del` was given.
 */
function fakeClient(docs: Record<string, Doc>, zsets: string[] = []) {
  const deleted: string[] = [];
  const all = [...Object.keys(docs), ...zsets];
  const client = {
    keys: async (pattern: string) => {
      const re = new RegExp(
        `^${pattern
          .replace(/[.+^${}()|\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".")}$`
      );
      return all.filter((key) => re.test(key));
    },
    json: {
      get: async (key: string, options?: { path?: string }) => {
        const doc = docs[key];
        if (!doc) return null;
        expect(options?.path).toBe(
          "$['thread_id','checkpoint_ns','checkpoint_id']"
        );
        return [doc.thread_id, doc.checkpoint_ns, doc.checkpoint_id];
      },
    },
    del: async (keys: string[]) => {
      deleted.push(...keys);
      return keys.length;
    },
  } as any;
  return { client, deleted };
}

/** The keys put() and putWrites() write for one checkpoint of a thread. */
function threadKeys(threadId: string, ns = "", shallow = false) {
  const docNs = shallow || ns !== "" ? ns : "__empty__";
  const doc = { thread_id: threadId, checkpoint_ns: docNs, checkpoint_id: "cp-1" };
  const writeDoc = { ...doc, checkpoint_ns: ns };
  const docs: Record<string, Doc> = {
    [`checkpoint:${threadId}:${ns}:${shallow ? "shallow" : "cp-1"}`]: doc,
    [`checkpoint_write:${threadId}:${ns}:cp-1:task-1:0`]: writeDoc,
  };
  if (!shallow) {
    docs[`checkpoint_blob:${threadId}:${ns}:messages:1`] = doc;
  }
  return { docs, zsets: [`write_keys_zset:${threadId}:${ns}:cp-1`] };
}

function twoThreads(shallow: boolean) {
  const parent = threadKeys("slack:C123", "", shallow);
  const child = threadKeys("slack:C123:T456", "", shallow);
  const sub = threadKeys("slack:C123", "inner:task-1", shallow);
  return {
    docs: { ...parent.docs, ...child.docs, ...sub.docs },
    zsets: [...parent.zsets, ...child.zsets, ...sub.zsets],
    parent: [
      ...Object.keys(parent.docs),
      ...parent.zsets,
      ...Object.keys(sub.docs),
      ...sub.zsets,
    ],
    child: [...Object.keys(child.docs), ...child.zsets],
  };
}

describe("RedisSaver.deleteThread", () => {
  it("deletes checkpoints, writes, zset, and blob keys of the thread", async () => {
    const { docs, zsets } = threadKeys("thread-1");
    const { client, deleted } = fakeClient(docs, zsets);

    await new RedisSaver(client).deleteThread("thread-1");

    expect(deleted.sort()).toEqual([...Object.keys(docs), ...zsets].sort());
    expect(deleted).toHaveLength(4);
  });

  it("handles empty key sets gracefully", async () => {
    const { client, deleted } = fakeClient({});

    await new RedisSaver(client).deleteThread("nonexistent-thread");

    expect(deleted).toHaveLength(0);
  });
});

describe.each([
  ["RedisSaver", false, (client: any) => new RedisSaver(client)],
  ["ShallowRedisSaver", true, (client: any) => new ShallowRedisSaver(client)],
])(
  "%s.deleteThread with thread ids that share a prefix",
  (_name, shallow, makeSaver) => {
    it("deleting slack:C123 leaves slack:C123:T456 untouched", async () => {
      const t = twoThreads(shallow);
      const { client, deleted } = fakeClient(t.docs, t.zsets);

      await makeSaver(client).deleteThread("slack:C123");

      expect(deleted.sort()).toEqual(t.parent.sort());
    });

    it("deleting slack:C123:T456 leaves slack:C123 untouched", async () => {
      const t = twoThreads(shallow);
      const { client, deleted } = fakeClient(t.docs, t.zsets);

      await makeSaver(client).deleteThread("slack:C123:T456");

      expect(deleted.sort()).toEqual(t.child.sort());
    });

    it("still deletes a write-key set of the thread that has no documents left", async () => {
      const t = twoThreads(shallow);
      const stray = "write_keys_zset:slack:C123::cp-old";
      const { client, deleted } = fakeClient(t.docs, [...t.zsets, stray]);

      await makeSaver(client).deleteThread("slack:C123");

      expect(deleted.sort()).toEqual([...t.parent, stray].sort());
    });
  }
);
