import { describe, it, expect, vi } from "vitest";
import type pg from "pg";
import { CrudOperations } from "./crud-operations.js";
import type { DatabaseCore } from "./database-core.js";
import { SearchOperations } from "./search-operations.js";
import type { VectorOperations } from "./vector-operations.js";
import { namespaceListingCondition, validateNamespace } from "./utils.js";

describe("validateNamespace", () => {
  it("accepts a simple, well-formed namespace", () => {
    expect(() => validateNamespace(["tenants", "acme", "users"])).not.toThrow();
  });

  it("rejects empty namespace arrays", () => {
    expect(() => validateNamespace([])).toThrow(/cannot be empty/);
  });

  it("rejects empty string labels", () => {
    expect(() => validateNamespace(["tenants", ""])).toThrow(
      /cannot be empty strings/
    );
  });

  it("rejects labels containing the namespace separator", () => {
    expect(() => validateNamespace(["tenant:a"])).toThrow(
      /cannot contain colons/
    );
  });

  it("rejects labels containing NUL bytes", () => {
    expect(() => validateNamespace(["a\x00b"])).toThrow(/NUL bytes/);
  });

  it("rejects labels containing periods", () => {
    expect(() => validateNamespace(["a.b"])).toThrow(/cannot contain periods/);
  });

  it("rejects the reserved 'langgraph' root label", () => {
    expect(() => validateNamespace(["langgraph", "users"])).toThrow(
      /Root label.*cannot be "langgraph"/
    );
  });

  it("validates suffix labels without applying the reserved-root rule", () => {
    expect(() =>
      validateNamespace(["langgraph"], { isRoot: false })
    ).not.toThrow();

    for (const label of ["tenant:a", "a\x00b", "", "a.b"]) {
      expect(() => validateNamespace([label], { isRoot: false })).toThrow();
    }
  });

  it.each([
    "%",
    "_",
    "\\",
    "user_2xhFjEI5X2q",
    "acme%",
    "acme\\users",
    "tenant-1",
    "プロジェクト",
  ])("accepts label %j", (label) => {
    expect(() => validateNamespace([label, "memories"])).not.toThrow();
  });
});

it.each(["a:b", "a\x00b"])(
  "rejects namespace label %j before CRUD queries",
  async (label) => {
    const query = vi.fn();
    const client = { query } as unknown as pg.PoolClient;
    const crud = new CrudOperations({} as DatabaseCore, {} as VectorOperations);
    const operation = { namespace: [label], key: "k" };

    await expect(crud.executeGet(client, operation)).rejects.toThrow();
    await expect(
      crud.executePut(client, { ...operation, value: { v: 1 } })
    ).rejects.toThrow();
    await expect(
      crud.executePut(client, { ...operation, value: null })
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  }
);

it("escapes LIKE patterns independently of namespace validation", () => {
  for (const matchType of ["prefix", "suffix"] as const) {
    const params: unknown[] = [];
    namespaceListingCondition(["a!%_\\b"], matchType, params);
    expect(params).toEqual([
      "a!%_\\b",
      matchType === "prefix" ? "a!\\%\\_\\\\b:%" : "%:a!\\%\\_\\\\b",
    ]);
  }
});

it("keeps LIKE and regex characters literal next to a listing wildcard", () => {
  const params: unknown[] = [];
  namespaceListingCondition(["a%_\\", "*"], "prefix", params);
  expect(params).toEqual(["^a%_\\\\:[^:]+(:|\\Z)"]);
});

it("escapes the namespace pattern in every search query", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const client = { query } as unknown as pg.PoolClient;
  const core = {
    schema: "public",
    indexConfig: { dims: 1 },
    withClient: (run: (client: pg.PoolClient) => unknown) => run(client),
  } as unknown as DatabaseCore;
  const vectors = {
    generateQueryEmbedding: async () => [1],
  } as unknown as VectorOperations;
  const search = new SearchOperations(core, vectors);
  const namespace = ["a%_\\"];

  await search.executeSearch(client, { namespacePrefix: namespace });
  await search.executeSearch(client, {
    namespacePrefix: namespace,
    query: "q",
  });
  await search.textSearch(namespace);
  await search.vectorSearch(namespace, "q");
  await search.hybridSearch(namespace, "q");

  expect(query).toHaveBeenCalledTimes(5);
  for (const [, params] of query.mock.calls) {
    expect(params.slice(0, 2)).toEqual(["a%_\\", "a\\%\\_\\\\:%"]);
  }
});
