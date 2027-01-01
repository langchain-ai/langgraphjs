import { describe, expect, it, vi } from "vitest";
import { RedisStore } from "../store.js";

describe("RedisStore.batch", () => {
  it("honors each put's indexing options in a mixed batch", async () => {
    const client = {
      ft: { search: async () => ({ total: 0, documents: [] }) },
      json: { set: vi.fn() },
    };
    const embedDocuments = vi.fn(async (texts: string[]) =>
      texts.map(() => [1, 0])
    );
    const store = new RedisStore(client as never, {
      index: { dims: 2, fields: ["text"], embed: { embedDocuments } },
    });
    const namespace = ["docs"];

    await store.batch([
      { namespace, key: "a", value: { text: "skip" }, index: false },
      {
        namespace,
        key: "b",
        value: { text: "body", title: "headline" },
        index: ["title"],
      },
      { namespace, key: "c", value: { text: "default" } },
    ]);

    expect(embedDocuments.mock.calls.flatMap(([texts]) => texts)).toEqual([
      "headline",
      "default",
    ]);
    expect(client.json.set).toHaveBeenCalledWith(
      expect.stringMatching(/^store:/),
      "$",
      expect.objectContaining({ key: "a", value: { text: "skip" } })
    );
  });
});
