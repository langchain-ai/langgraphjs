import { describe, expect, it } from "vitest";
import { InMemoryStore } from "../store/memory.js";

describe("InMemoryStore namespace deletion", () => {
  it("does not create a namespace when deleting a nonexistent item", async () => {
    const store = new InMemoryStore();
    await store.delete(["missing"], "item");
    expect(await store.listNamespaces()).toEqual([]);
  });

  it("removes a namespace only after its last item is deleted", async () => {
    const store = new InMemoryStore();
    await store.put(["docs"], "one", { n: 1 });
    await store.put(["docs"], "two", { n: 2 });
    await store.delete(["docs"], "one");
    expect(await store.listNamespaces()).toEqual([["docs"]]);
    await store.delete(["docs"], "two");
    expect(await store.listNamespaces()).toEqual([]);
    await store.put(["docs"], "new", { n: 3 });
    expect(await store.listNamespaces()).toEqual([["docs"]]);
  });

  it("retains descendants and applies pagination only to populated namespaces", async () => {
    const store = new InMemoryStore();
    for (const ns of [["docs"], ["docs", "a"], ["docs", "b"]]) {
      await store.put(ns, "item", { n: 1 });
    }
    await store.delete(["docs"], "item");
    expect(await store.listNamespaces({ prefix: ["docs"], limit: 1 })).toEqual([
      ["docs", "a"],
    ]);
    expect(
      await store.listNamespaces({ prefix: ["docs"], offset: 1, limit: 1 })
    ).toEqual([["docs", "b"]]);
    expect(await store.listNamespaces({ maxDepth: 1 })).toEqual([["docs"]]);
  });

  it("omits emptied namespaces after batch deletions", async () => {
    const store = new InMemoryStore();
    await store.put(["a"], "item", { n: 1 });
    await store.put(["b"], "item", { n: 2 });
    await store.batch([
      { namespace: ["a"], key: "item", value: null },
      { namespace: ["absent"], key: "item", value: null },
    ]);
    expect(await store.listNamespaces()).toEqual([["b"]]);
  });
});
