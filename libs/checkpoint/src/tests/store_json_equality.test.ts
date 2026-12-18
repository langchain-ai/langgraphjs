import { describe, expect, it } from "vitest";
import { InMemoryStore } from "../store/memory.js";

describe("InMemoryStore JSON equality operators", () => {
  describe.each([
    {
      label: "object",
      value: { color: "red", dimensions: { width: 2, height: 3 } },
      operand: { dimensions: { height: 3, width: 2 }, color: "red" },
      different: { color: "red", dimensions: { width: 2, height: 4 } },
    },
    {
      label: "array",
      value: ["red", { width: 2 }],
      operand: ["red", { width: 2 }],
      different: [{ width: 2 }, "red"],
    },
  ])("$label operands", ({ value, operand, different }) => {
    it.each(["$eq", "$ne", "$in", "$nin"])(
      "compares %s by value",
      async (operator) => {
        const store = new InMemoryStore();
        await store.put(["docs"], "matching", { attribute: value });
        await store.put(["docs"], "different", { attribute: different });
        await store.put(["docs"], "null", { attribute: null });
        const keys = async (filter: Record<string, unknown>) =>
          (await store.search(["docs"], { filter }))
            .map((item) => item.key)
            .sort();
        const filterOperand =
          operator === "$in" || operator === "$nin" ? [operand] : operand;
        const expected =
          operator === "$eq" || operator === "$in"
            ? ["matching"]
            : ["different", "null"];
        expect(
          await keys({ attribute: { [operator]: filterOperand } })
        ).toEqual(expected);
      }
    );
  });

  it("requires complete equality rather than a partial object match", async () => {
    const store = new InMemoryStore();
    await store.put(["docs"], "exact", { attribute: { color: "red" } });
    await store.put(["docs"], "extra", {
      attribute: { color: "red", width: 2 },
    });
    expect(
      (
        await store.search(["docs"], {
          filter: { attribute: { $eq: { color: "red" } } },
        })
      ).map((item) => item.key)
    ).toEqual(["exact"]);
  });

  it("keeps scalar types distinct and honors empty membership operands", async () => {
    const store = new InMemoryStore();
    await store.put(["docs"], "number", { attribute: 1 });
    await store.put(["docs"], "string", { attribute: "1" });
    expect(
      (await store.search(["docs"], { filter: { attribute: { $eq: 1 } } })).map(
        (item) => item.key
      )
    ).toEqual(["number"]);
    expect(
      await store.search(["docs"], { filter: { attribute: { $in: [] } } })
    ).toEqual([]);
    expect(
      await store.search(["docs"], { filter: { attribute: { $nin: [] } } })
    ).toHaveLength(2);
  });

  it("preserves SameValueZero membership for primitive operands", async () => {
    const store = new InMemoryStore();
    await store.put(["docs"], "nan", { attribute: NaN });
    await store.put(["docs"], "number", { attribute: 1 });
    expect(
      (
        await store.search(["docs"], { filter: { attribute: { $in: [NaN] } } })
      ).map((item) => item.key)
    ).toEqual(["nan"]);
    expect(
      (
        await store.search(["docs"], { filter: { attribute: { $nin: [NaN] } } })
      ).map((item) => item.key)
    ).toEqual(["number"]);
    expect(
      await store.search(["docs"], { filter: { attribute: { $eq: NaN } } })
    ).toEqual([]);
  });
});
