import { describe, it, expect } from "vitest";
import { QueryBuilder } from "./query-builder.js";

describe("QueryBuilder.buildFilterConditions", () => {
  it.each([[[]], ["alice"]])("matches nothing for $in: %j", (value) => {
    expect(
      QueryBuilder.buildFilterConditions({ owner: { $in: value } }, [], 1)
    ).toEqual({ conditions: ["FALSE"], newParamIndex: 1 });
  });
});
